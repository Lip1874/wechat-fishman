// ============================================================
// aiAnalysisService —— AI 钓鱼顾问服务
// ------------------------------------------------------------
// 【需要用户手动创建的云数据库集合】
//   1) ai_usage_log: { _openid, action, inputData, result, tokens, cost, createTime }
//
// 【云函数环境变量】
//   LLM_API_KEY   = LLM 平台 API Key（必填）
//   LLM_API_URL   = LLM API Base URL（可选，默认 https://api.deepseek.com/v1/chat/completions）
//   LLM_MODEL     = 模型名（可选，默认 deepseek-chat）
//   LLM_FALLBACK_MODEL = 备用模型名（可选，默认 glm-4-flash，仅智谱域名下生效）
//   LLM_REASONING_EFFORT = 智谱思考强度 low|high|max（可选，默认 low；智谱 GLM-4.5+ 必填项替代 thinking）
//   LLM_TIMEOUT   = 请求超时 ms（可选，默认 20000）
// ============================================================
const https = require('https')
const zlib = require('zlib')
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

const COLL_USAGE = 'ai_usage_log'

const LLM_API_KEY = (process.env.LLM_API_KEY || '').trim()
const LLM_API_URL = (process.env.LLM_API_URL || 'https://api.deepseek.com/v1/chat/completions').trim()
const LLM_MODEL = (process.env.LLM_MODEL || 'deepseek-chat').trim()
const LLM_FALLBACK_MODEL = (process.env.LLM_FALLBACK_MODEL || 'glm-4-flash').trim()
const LLM_REASONING_EFFORT = (process.env.LLM_REASONING_EFFORT || 'low').trim()
// glm-5.3-flash 输出约 30 tokens/s，一篇 300 字建议需 11s，超时需留够余量
const LLM_TIMEOUT = parseInt(process.env.LLM_TIMEOUT, 10) || 20000

// 统一成功/失败响应
function ok(data = {}) { return { code: 0, ...data } }
function fail(msg, code = -1) { return { code, msg: msg || '服务异常，请稍后重试' } }

// 数字边界裁剪
function clampFloat(raw, min, max, fallback) {
  const n = parseFloat(raw)
  if (isNaN(n)) return fallback
  return Math.min(Math.max(n, min), max)
}

// 安全字符串截断
function safeString(raw, maxLen = 100) {
  if (raw === undefined || raw === null) return ''
  return String(raw).trim().slice(0, maxLen)
}

// 校验坐标对象（兼容 lat/lng 和 latitude/longitude 两种命名）
function validateLocation(loc) {
  if (!loc || typeof loc !== 'object') return null
  const lat = clampFloat(loc.lat != null ? loc.lat : loc.latitude, -90, 90, NaN)
  const lng = clampFloat(loc.lng != null ? loc.lng : loc.longitude, -180, 180, NaN)
  if (isNaN(lat) || isNaN(lng)) return null
  return { lat, lng }
}

// 正则转义，防注入
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ============ LLM 调用 ============

// 发起 HTTPS 请求（Node 内置 https + gzip）
function requestJson(url, options = {}, postBody = null) {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const headers = Object.assign({
      'Accept': 'application/json',
      'Accept-Encoding': 'gzip',
      'User-Agent': 'wechat-fishman-ai-service'
    }, options.headers || {})
    if (postBody) {
      headers['Content-Type'] = 'application/json'
      headers['Content-Length'] = Buffer.byteLength(postBody)
    }
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: postBody ? 'POST' : 'GET',
      headers
    }, res => {
      let stream = res
      const enc = (res.headers['content-encoding'] || '').toLowerCase()
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip())
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate())
      const chunks = []
      stream.on('data', c => chunks.push(c))
      stream.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        if (res.statusCode !== 200) {
          let parsed = null
          try { parsed = JSON.parse(body) } catch (e) { /* ignore */ }
          // 智谱错误体：{"error":{"code":"1210","message":"..."}}，带上 code 便于日志定位与限流重试判断
          let extra = ''
          const e = parsed && parsed.error
          if (e && typeof e === 'object') {
            extra = (e.code ? '[' + e.code + '] ' : '') + String(e.message || '')
          } else if (parsed && parsed.message) {
            extra = String(parsed.message)
          }
          reject(new Error(`LLM HTTP ${res.statusCode}${extra ? '：' + extra.slice(0, 300) : ''}`))
          return
        }
        try { resolve(JSON.parse(body)) }
        catch (e) { reject(new Error('LLM 响应解析失败')) }
      })
      stream.on('error', reject)
    })
    req.setTimeout(options.timeout || LLM_TIMEOUT, () => req.destroy(new Error('LLM 请求超时')))
    req.on('error', reject)
    if (postBody) req.write(postBody)
    req.end()
  })
}

// 是否智谱（GLM）接口：模块内其它厂商配置不受影响
function isZhipuUrl(url) {
  try {
    return /bigmodel\.cn$/i.test(new URL(url).hostname)
  } catch (e) {
    return false
  }
}

// 是否值得用备用模型重试一次：429 限流（智谱 1305/1302）、超时、空内容
function isRetryableLLMError(err) {
  const msg = String((err && err.message) || '')
  return /LLM 请求超时|LLM 返回内容为空|LLM HTTP 429|1305|1302/.test(msg)
}

// 单次调用（指定模型）
async function callLLMOnce(messages, opts, model, zhipu) {
  const payload = {
    model,
    messages,
    temperature: opts.temperature != null ? opts.temperature : 0.7,
    max_tokens: opts.maxTokens || 800,
    response_format: opts.responseFormat || undefined
  }
  // 智谱 GLM-4.5+ 默认开启思考，reasoning_tokens 会吃满 max_tokens 导致 content 为空。
  // 注意：不能传 thinking:{type:'disabled'}——GLM-5.x 为「始终思考」模型，会直接返回
  // 400/1210「该模型始终思考，不支持关闭思考」；只能用 reasoning_effort 控制强度。
  if (zhipu) payload.reasoning_effort = LLM_REASONING_EFFORT

  const res = await requestJson(LLM_API_URL, {
    headers: { Authorization: `Bearer ${LLM_API_KEY}` },
    timeout: opts.timeout
  }, JSON.stringify(payload))
  const content = (res && res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content) || ''
  if (!content) throw new Error('LLM 返回内容为空')
  return { content: String(content), usage: (res && res.usage) || null, model_used: model }
}

// 调用 LLM chat completion（智谱下主模型失败时自动回退备用模型一次）
async function callLLM(messages, opts = {}) {
  if (!LLM_API_KEY) {
    throw new Error('未配置 LLM_API_KEY 环境变量')
  }
  const zhipu = isZhipuUrl(LLM_API_URL)
  const canFallback = zhipu && LLM_FALLBACK_MODEL && LLM_FALLBACK_MODEL !== LLM_MODEL
  // 首次尝试不再压短超时：长建议类请求约需 11-13s，压到 8s 必然失败。
  // 回退尝试使用更短超时，保证云函数总时长（60s）不会被两次慢请求耗尽。
  const firstOpts = Object.assign({}, opts, { timeout: Math.min(opts.timeout || LLM_TIMEOUT, LLM_TIMEOUT) })
  const retryOpts = Object.assign({}, opts, { timeout: Math.min(LLM_TIMEOUT, 10000) })

  try {
    return await callLLMOnce(messages, firstOpts, LLM_MODEL, zhipu)
  } catch (err) {
    if (!canFallback || !isRetryableLLMError(err)) throw err
    console.warn('[aiAnalysisService] 主模型 ' + LLM_MODEL + ' 失败，回退到 ' + LLM_FALLBACK_MODEL + '：' + (err.message || err))
    const retried = await callLLMOnce(messages, retryOpts, LLM_FALLBACK_MODEL, zhipu)
    retried.fallback = true
    return retried
  }
}

// 尝试从 AI 返回中解析 JSON，失败返回 null
function tryParseJSON(text) {
  if (!text) return null
  const t = String(text).trim()
  try { return JSON.parse(t) } catch (e) { /* ignore */ }
  // 试图从 ```json ... ``` 或 {...} 中提取
  const m = t.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (m) { try { return JSON.parse(m[1].trim()) } catch (e) { /* ignore */ } }
  const m2 = t.match(/\{[\s\S]*\}/)
  if (m2) { try { return JSON.parse(m2[0]) } catch (e) { /* ignore */ } }
  return null
}

// 写入 usage 日志（静默失败，不阻塞主流程）
async function logUsage(openid, action, inputData, result, usage, cost) {
  try {
    await db.collection(COLL_USAGE).add({
      data: {
        _openid: openid,
        action,
        inputData: typeof inputData === 'string' ? inputData.slice(0, 1000) : inputData,
        result: typeof result === 'string' ? result.slice(0, 2000) : result,
        tokens: usage || null,
        cost: cost || 0,
        createTime: db.serverDate()
      }
    })
  } catch (err) {
    console.error('[aiAnalysisService] logUsage error', err)
  }
}

// 内部调用 userService.consumeAiQuota（静默失败）
async function consumeQuota(openid, count = 1) {
  try {
    const res = await cloud.callFunction({
      name: 'userService',
      data: { action: 'consumeAiQuota', _openid: openid, count }
    })
    return res && res.result
  } catch (err) {
    console.error('[aiAnalysisService] consumeQuota error', err)
    return null
  }
}

// 内部调用 userService.getAiQuota
async function getQuota(openid) {
  try {
    const res = await cloud.callFunction({
      name: 'userService',
      data: { action: 'getAiQuota', _openid: openid }
    })
    return res && res.result
  } catch (err) {
    console.error('[aiAnalysisService] getQuota error', err)
    return null
  }
}

// 内部调用 getWeather 云函数
async function fetchWeather(lat, lng) {
  try {
    const res = await cloud.callFunction({
      name: 'getWeather',
      data: { lat, lon: lng, type: 'now' }
    })
    const r = res && res.result
    if (r && r.code === 0) return r.weather
    return null
  } catch (err) {
    console.error('[aiAnalysisService] getWeather error', err)
    return null
  }
}

// ============ Entry ============

exports.main = async (event) => {
  const OPENID = cloud.getWXContext().OPENID
  const action = event.action
  // 兼容两种入参形态：{ action, ...字段 } 与 { action, data: { ...字段 } }
  // 小程序端部分页面走 { action, data }，不解包会导致 location/pointId 取不到
  const params = event.data && typeof event.data === 'object'
    ? Object.assign({}, event, event.data)
    : event
  try {
    switch (action) {
      case 'quickAdvice':    return await quickAdvice(params, OPENID)
      case 'getFishAdvice':  return await getFishAdvice(params, OPENID)
      case 'getPointAnalysis': return await getPointAnalysis(params, OPENID)
      default: return fail('未知 action: ' + action)
    }
  } catch (err) {
    console.error('[aiAnalysisService]', action, err)
    return fail('AI服务暂不可用：' + (err.message || '未知错误'))
  }
}

// ============ Action 1: quickAdvice ============
// 快速一句话建议（用于首页卡片，低成本）
async function quickAdvice(event, openid) {
  const loc = validateLocation(event.location)
  if (!loc) return fail('缺少有效坐标')

  // 配额前置校验
  const quota = await getQuota(openid)
  if (quota && quota.code === 0 && quota.data && quota.data.remaining <= 0) {
    return fail('今日 AI 配额已用完')
  }

  const weather = await fetchWeather(loc.lat, loc.lng)
  if (!weather) return fail('天气服务暂不可用')

  const weatherText = buildWeatherText(weather)
  const prompt = `你是一位专业的钓鱼顾问。当前天气：${weatherText}。请给出一句话钓鱼建议（不超过50字），并配一个合适的emoji。请严格返回JSON格式：{"oneLiner":"...","emoji":"..."}`

  const messages = [
    { role: 'system', content: '你是专业钓鱼顾问，回答简洁准确。只返回JSON。' },
    { role: 'user', content: prompt }
  ]

  // max_tokens 需给推理 token 留余量（始终思考模型会先消耗 reasoning 预算）
  const { content, usage, model_used } = await callLLM(messages, { temperature: 0.5, maxTokens: 400 })
  const parsed = tryParseJSON(content)
  let oneLiner = '', emoji = ''
  if (parsed) {
    oneLiner = safeString(parsed.oneLiner || '', 50)
    emoji = safeString(parsed.emoji || '', 4)
  }
  if (!oneLiner) {
    // 兜底：直接取文本前 50 字
    oneLiner = safeString(content, 50)
    emoji = '🎣'
  }

  // 消费配额 + 记录 usage
  await Promise.all([
    consumeQuota(openid, 1),
    logUsage(openid, 'quickAdvice', { location: loc, weather: weatherText }, { oneLiner, emoji, model_used }, usage, 0)
  ])

  return ok({ oneLiner, emoji, model_used: model_used })
}

// ============ Action 2: getFishAdvice ============
// 今日完整钓鱼建议
async function getFishAdvice(event, openid) {
  const loc = validateLocation(event.location)
  if (!loc) return fail('缺少有效坐标')
  const dateStr = safeString(event.date || todayStr(), 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return fail('日期格式不合法')

  // 配额前置校验
  const quota = await getQuota(openid)
  if (quota && quota.code === 0 && quota.data && quota.data.remaining <= 0) {
    return fail('今日 AI 配额已用完')
  }

  // 并行：天气 + 附近钓点 + 鱼护汇总
  const [weather, nearbyPointsRes, fishSummaryRes] = await Promise.all([
    fetchWeather(loc.lat, loc.lng),
    nearbyPoints(loc.lat, loc.lng, openid),
    fishSummary(openid)
  ])

  const weatherText = buildWeatherText(weather)
  const pointsSummary = buildPointsSummary(nearbyPointsRes)
  const fishStats = buildFishStats(fishSummaryRes)

  const systemPrompt = '你是专业钓鱼顾问。请根据天气、附近钓点、用户历史渔获给出今日钓鱼建议。'
  const userPrompt = `当前日期：${dateStr}。天气：${weatherText}。附近钓点：${pointsSummary}。用户历史渔获统计：${fishStats}。请给出今日钓鱼建议。请严格返回JSON格式：
{
  "advice": "300字以内完整建议",
  "targetFish": ["推荐鱼种"],
  "suggestedPointIds": ["推荐钓点ID（从给定列表中选）"],
  "baitSuggestion": "推荐饵料",
  "warnings": ["注意事项"],
  "confidence": 0-100
}`

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ]
  const { content, usage, model_used } = await callLLM(messages, { temperature: 0.7, maxTokens: 1200 })
  const parsed = tryParseJSON(content)

  let result
  if (parsed) {
    const suggestedIds = Array.isArray(parsed.suggestedPointIds)
      ? parsed.suggestedPointIds.map(s => safeString(s, 64)).filter(id => nearbyPointsRes.some(p => p._id === id)).slice(0, 3)
      : []
    // 把纯 ID 转为带 name/坐标的对象数组（前端直接消费）
    const recommendedPoints = suggestedIds.map(id => {
      const p = nearbyPointsRes.find(x => x._id === id)
      return p ? { _id: p._id, name: p.name, feeType: p.feeType || '', latitude: p.latitude, longitude: p.longitude } : { _id: id, name: '未知钓点' }
    })
    result = {
      advice: safeString(parsed.advice || content, 300),
      targetFish: Array.isArray(parsed.targetFish) ? parsed.targetFish.map(s => safeString(s, 20)).filter(Boolean).slice(0, 8) : [],
      suggestedPointIds: suggestedIds,
      recommendedPoints,
      baitSuggestion: safeString(parsed.baitSuggestion || '', 100),
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(s => safeString(s, 100)).filter(Boolean).slice(0, 5) : [],
      confidence: clampFloat(parsed.confidence, 0, 100, 60)
    }
  } else {
    result = {
      advice: safeString(content, 300),
      targetFish: [],
      suggestedPointIds: [],
      recommendedPoints: [],
      baitSuggestion: '',
      warnings: [],
      confidence: 50
    }
  }

  result.model_used = model_used

  await Promise.all([
    consumeQuota(openid, 2),
    logUsage(openid, 'getFishAdvice', { location: loc, date: dateStr }, result, usage, 0)
  ])

  return ok(result)
}

// ============ Action 3: getPointAnalysis ============
// 钓点深度分析
async function getPointAnalysis(event, openid) {
  const pointId = safeString(event.pointId, 64)
  if (!pointId) return fail('缺少钓点ID')

  // 配额前置校验
  const quota = await getQuota(openid)
  if (quota && quota.code === 0 && quota.data && quota.data.remaining <= 0) {
    return fail('今日 AI 配额已用完')
  }

  // 查询钓点详情（仅自己的私有或团队钓点）
  const point = await loadPoint(pointId, openid)
  if (!point) return fail('钓点不存在或无权限访问')

  // 查询该钓点的鱼获记录（不限本人——聚合近期公共记录做鱼情分析）
  const records = await loadPointRecords(pointId)

  // 取当前天气作为区域天气历史的近似
  let weather = null
  if (point.latitude && point.longitude) {
    weather = await fetchWeather(point.latitude, point.longitude)
  }

  const pointSummary = `钓点名称：${point.name || ''}。水域类型：${point.waterType || '未知'}。收费：${point.feeType || '未知'}。水深：${point.depth || '未知'}米。鱼种标签：${(point.fish || []).join('/') || '未知'}。备注：${point.remark || ''}`
  const recordsSummary = buildRecordsSummary(records)
  const weatherText = buildWeatherText(weather)

  const systemPrompt = '你是专业钓鱼顾问。请根据钓点信息、近期该钓点的上鱼记录、当前天气，深度分析该钓点。'
  const userPrompt = `钓点信息：${pointSummary}。近期鱼获记录：${recordsSummary}。当前天气：${weatherText}。请严格返回JSON：
{
  "analysis": "300字以内深度分析",
  "bestSeason": "最佳季节，如 春夏之交",
  "bestTimeOfDay": "最佳时段，如 早4-8点",
  "fishProbability": {"鱼名": 百分比},
  "recentTrend": "近期趋势，如 升温鱼口好/降温鱼口弱"
}`

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ]
  const { content, usage, model_used } = await callLLM(messages, { temperature: 0.6, maxTokens: 1200 })
  const parsed = tryParseJSON(content)

  let result
  if (parsed) {
    const fp = parsed.fishProbability && typeof parsed.fishProbability === 'object'
      ? parsed.fishProbability : {}
    // 过滤 + clamp 百分比
    const cleanFP = {}
    Object.keys(fp).forEach(k => {
      const p = clampFloat(fp[k], 0, 100, NaN)
      if (!isNaN(p)) cleanFP[safeString(k, 20)] = Math.round(p)
    })
    result = {
      analysis: safeString(parsed.analysis || content, 300),
      bestSeason: safeString(parsed.bestSeason || '', 30),
      bestTimeOfDay: safeString(parsed.bestTimeOfDay || '', 30),
      fishProbability: cleanFP,
      recentTrend: safeString(parsed.recentTrend || '', 50)
    }
  } else {
    result = {
      analysis: safeString(content, 300),
      bestSeason: '',
      bestTimeOfDay: '',
      fishProbability: {},
      recentTrend: ''
    }
  }

  result.model_used = model_used

  await Promise.all([
    consumeQuota(openid, 2),
    logUsage(openid, 'getPointAnalysis', { pointId, pointName: point.name, model_used }, result, usage, 0)
  ])

  return ok(result)
}

// ============ 辅助函数 ============

function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// 构造天气描述文本
function buildWeatherText(w) {
  if (!w) return '未知'
  const parts = []
  if (w.place) parts.push(w.place)
  if (w.text) parts.push(w.text)
  if (w.temp) parts.push(`${w.temp}℃`)
  if (w.feelsLike) parts.push(`体感${w.feelsLike}℃`)
  if (w.windDir && w.windScale) parts.push(`${w.windDir}${w.windScale}`)
  if (w.humidity) parts.push(`湿度${w.humidity}`)
  if (w.fishing && w.fishing.text) parts.push(`钓鱼指数：${w.fishing.text}`)
  if (w.warning && w.warning.length) parts.push(`预警：${w.warning.map(x => x.headline || x.description || '').join('；')}`)
  return parts.join('，') || '未知'
}

// 查询附近钓点（私有 + 我加入的团队钓点，按距离排序取前 10）
async function nearbyPoints(lat, lng, openid) {
  try {
    // 我创建的私有钓点
    const [privateRes, teamRes] = await Promise.all([
      db.collection('dianpoints').where({ _openid: openid, teamId: '' }).limit(50).get(),
      db.collection('dianpoints').where({ teamId: _.neq('') }).limit(200).get()
    ])
    // 团队钓点需二次校验：我是该团队成员
    const teamIds = teamRes.data.map(p => p.teamId).filter(Boolean)
    let memberMap = {}
    if (teamIds.length) {
      const teams = await db.collection('team').where({ _id: _.in(teamIds) }).limit(200).get()
      teams.data.forEach(t => {
        if ((t.memberOpenids || []).indexOf(openid) > -1) memberMap[t._id] = true
      })
    }
    const all = privateRes.data.concat(teamRes.data.filter(p => memberMap[p.teamId]))
    // 按经纬度距离近似（欧几里得 + 纬度加权）排序
    const sorted = all
      .filter(p => p.latitude && p.longitude)
      .map(p => ({ ...p, _dist: geoApprox(lat, lng, p.latitude, p.longitude) }))
      .sort((a, b) => a._dist - b._dist)
      .slice(0, 10)
    return sorted.map(p => ({ _id: p._id, name: p.name, fish: p.fish || [], feeType: p.feeType || '', waterType: p.waterType || '', latitude: p.latitude, longitude: p.longitude }))
  } catch (err) {
    console.error('[aiAnalysisService] nearbyPoints error', err)
    return []
  }
}

function geoApprox(lat1, lng1, lat2, lng2) {
  const dx = (lng1 - lng2) * Math.cos((lat1 + lat2) * Math.PI / 360)
  const dy = lat1 - lat2
  return dx * dx + dy * dy
}

function buildPointsSummary(points) {
  if (!points || !points.length) return '（附近无钓点数据）'
  return points.map((p, i) => `${i + 1}. ${p.name}（${p.feeType || ''} ${(p.fish || []).join('/') || ''}）[${p._id}]`).join('；')
}

async function fishSummary(openid) {
  try {
    const res = await cloud.callFunction({
      name: 'fishLogService',
      data: { action: 'summary' }
    })
    return res && res.result
  } catch (err) {
    console.error('[aiAnalysisService] fishSummary error', err)
    return null
  }
}

function buildFishStats(summary) {
  if (!summary || summary.code !== 0) return '（无历史渔获）'
  const d = summary.data || summary
  const parts = []
  if (d.totalCount) parts.push(`累计${d.totalCount}条`)
  if (d.attendanceCount) parts.push(`出勤${d.attendanceCount}天`)
  if (d.releaseRate != null) parts.push(`放流率${d.releaseRate}%`)
  return parts.join('，') || '（无历史渔获）'
}

// 加载钓点详情（权限校验：私有本人 / 团队成员）
async function loadPoint(pointId, openid) {
  try {
    const res = await db.collection('dianpoints').doc(pointId).get()
    const p = res.data
    if (!p) return null
    if (!p.teamId) {
      // 私有钓点
      return p._openid === openid ? p : null
    } else {
      // 团队钓点：校验成员身份
      const team = await db.collection('team').doc(p.teamId).get().then(r => r.data).catch(() => null)
      if (team && (team.memberOpenids || []).indexOf(openid) > -1) return p
      return null
    }
  } catch (err) {
    return null
  }
}

// 加载该钓点的鱼获记录（不限 openid，最近 60 天取前 50 条）
async function loadPointRecords(pointId) {
  try {
    const since = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000)
    const res = await db.collection('fish_records')
      .where({ pointId, caughtAt: _.gte(since) })
      .orderBy('caughtAt', 'desc')
      .limit(50)
      .get()
    return res.data || []
  } catch (err) {
    console.error('[aiAnalysisService] loadPointRecords error', err)
    return []
  }
}

function buildRecordsSummary(records) {
  if (!records || !records.length) return '（近60天无鱼获记录）'
  const map = {}
  let total = 0
  records.forEach(r => {
    const name = safeString(r.fishName || '未知鱼种', 20)
    const c = Number(r.count) || 1
    map[name] = (map[name] || 0) + c
    total += c
  })
  const top = Object.keys(map).sort((a, b) => map[b] - map[a]).slice(0, 5)
  const parts = top.map(n => `${n}×${map[n]}`).join('，')
  return `近60天共${records.length}条记录，合计${total}条鱼。主要鱼种：${parts}`
}
