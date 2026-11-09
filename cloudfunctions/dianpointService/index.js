const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

// ---- 云存储图片链接转换 ----
// 钓点图片入库的是 cloud:// fileID，云存储默认「仅创建者可读」，
// 队友/其他成员直接渲染 fileID 会加载失败（看不到图片）。
// 云函数持有管理员权限，这里统一换取临时 HTTPS 链接返回给前端。
const TEMP_URL_TTL = 90 * 60 * 1000 // 临时链接默认 2 小时，缓存 90 分钟留安全余量
const tempUrlCache = new Map()

async function resolveTempUrls(fileIds) {
  const map = new Map()
  const need = []
  const now = Date.now()
  ;(fileIds || []).forEach(id => {
    if (typeof id !== 'string' || id.indexOf('cloud://') !== 0) return
    const hit = tempUrlCache.get(id)
    if (hit && hit.expireAt > now) {
      map.set(id, hit.url)
      return
    }
    if (need.indexOf(id) < 0) need.push(id)
  })
  // getTempFileURL 单次最多 50 个 fileID，分批请求
  for (let i = 0; i < need.length; i += 50) {
    const batch = need.slice(i, i + 50)
    try {
      const res = await cloud.getTempFileURL({ fileList: batch })
      ;(res.fileList || []).forEach(item => {
        if (item && item.tempFileURL) {
          tempUrlCache.set(item.fileID, { url: item.tempFileURL, expireAt: now + TEMP_URL_TTL })
          map.set(item.fileID, item.tempFileURL)
        }
      })
    } catch (err) {
      console.warn('getTempFileURL error', err)
    }
  }
  return map
}

// 把钓点数组里的 images 换成可直接渲染的临时链接；firstOnly=true 时只转首图（列表封面用）
async function withImageUrls(points, firstOnly) {
  const arr = Array.isArray(points) ? points : []
  if (!arr.length) return arr
  const picked = []
  arr.forEach(p => {
    const imgs = Array.isArray(p.images) ? p.images : []
    ;(firstOnly ? imgs.slice(0, 1) : imgs).forEach(f => picked.push(f))
  })
  if (!picked.length) return arr
  const map = await resolveTempUrls(picked)
  return arr.map(p => {
    const imgs = Array.isArray(p.images) ? p.images : []
    if (!imgs.length) return p
    return {
      ...p,
      images: imgs.map((f, idx) => (firstOnly && idx > 0 ? f : (map.get(f) || f)))
    }
  })
}

// ---- 列表查询（分页/筛选/搜索）相关常量与工具 ----
const PAGE_SIZE_MAX = 100
const STATUS_FILTER_OPTIONS = ['全部', '正常', '作废']
// 距离排序一次最多读取的候选数：现有 latitude/longitude 为普通数字字段且未建地理索引，
// 无法用 $geoNear，只能内存排序；单次 get 上限 1000 条，循环取完并设上限兜底。
const DISTANCE_CANDIDATE_MAX = 2000

// 转义正则特殊字符，防止用户输入的关键词破坏正则匹配（如 ".", "*", "(" 等）
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 构建钓点状态查询条件：'正常' 时兼容历史无 status 字段的数据（视为正常）
function buildStatusConds(status) {
  if (status === '正常') {
    return _.or([{ status: _.exists(false) }, { status: _.neq('作废') }])
  }
  if (status === '作废') return { status: '作废' }
  return null
}

// ---- 本次需求新增字段的合法取值枚举（用于云函数参数校验）----
const STATUS_OPTIONS = ['正常', '作废']
const WATER_LEVEL_OPTIONS = ['平水', '涨水', '落水']
const WIND_WAVE_OPTIONS = ['无风浪', '微风浪', '中风浪', '大风浪']
// 选点回填的地点名/详细地址：超长时入库前截断（不拒绝保存，避免用户因选点地址过长而卡住）
const PLACE_NAME_MAX = 60
const ADDRESS_MAX = 120

// 清洗位置文案：非字符串按空处理，去首尾空格后按上限截断
function cleanPlaceText(value, max) {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, max)
}
// 可见范围：private=仅本人 / team=团队内 / public=公开到「发现」
// 历史数据没有 visibility 字段：teamId 非空视为 team，否则视为 private，保证旧查询行为不变
const VISIBILITY_OPTIONS = ['private', 'team', 'public']

function normalizeVisibility(doc) {
  if (!doc) return 'private'
  if (VISIBILITY_OPTIONS.indexOf(doc.visibility) > -1) return doc.visibility
  return doc.teamId ? 'team' : 'private'
}

// 放流条数：releasedCount 为准（支持部分放流）；缺省回退 isReleased 全放/全不放
function releasedCountOf(r) {
  const total = (r.count && r.count > 0) ? r.count : 0
  if (typeof r.releasedCount === 'number' && !isNaN(r.releasedCount)) {
    return Math.max(0, Math.min(total, Math.round(r.releasedCount)))
  }
  return r.isReleased ? total : 0
}

// 计算两点间球面距离（km），公开池「附近」排序用
function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371
  const rad = d => d * Math.PI / 180
  const dLat = rad(lat2 - lat1)
  const dLng = rad(lng2 - lng1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// 创建时间戳（兼容 Date / ISO 字符串 / serverDate），缺失按 0 处理
function createTimeTs(doc) {
  if (!doc || !doc.createTime) return 0
  const t = new Date(doc.createTime).getTime()
  return isFinite(t) ? t : 0
}

// 创建时间倒序（距离相同或缺少坐标时保持「最近更新优先」）
function compareCreateTimeDesc(a, b) {
  return createTimeTs(b) - createTimeTs(a)
}

// 分页取全量候选：单次 get 上限 1000 条，循环取到 max 条或数据取尽为止
async function fetchAllCandidates(query, max) {
  const out = []
  const ordered = query.orderBy('createTime', 'desc')
  while (out.length < max) {
    const size = Math.min(1000, max - out.length)
    const res = await ordered.skip(out.length).limit(size).get()
    const data = res.data || []
    out.push(...data)
    if (data.length < size) break
  }
  return out
}

// 天气快照白名单：新增钓点时随记录保存，只存关键字段，避免把 getWeather 整包数据写入
const WEATHER_KEYS = ['place', 'icon', 'text', 'temp', 'feelsLike', 'windDir', 'windScale', 'windSpeed', 'humidity', 'pressure', 'vis', 'updateTime']

// 清洗前端传入的天气快照：仅保留白名单字段，非法输入返回 null（新增时自动记录天气，失败不阻塞保存）
function cleanWeather(raw) {
  if (!raw || typeof raw !== 'object') return null
  const out = {}
  WEATHER_KEYS.forEach(k => {
    const v = raw[k]
    if (v !== undefined && v !== null && v !== '') out[k] = String(v).slice(0, 50)
  })
  const fishing = raw.fishing
  if (fishing && typeof fishing === 'object') {
    out.fishing = {}
    if (fishing.category) out.fishing.category = String(fishing.category).slice(0, 20)
    if (fishing.text) out.fishing.text = String(fishing.text).slice(0, 100)
  }
  return Object.keys(out).length ? out : null
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action
  try {
    switch (action) {
      case 'list': return await list(OPENID, event)
      case 'groupCounts': return await groupCounts(OPENID, event)
      case 'get': return await get(OPENID, event)
      case 'save': return await save(OPENID, event)
      case 'remove': return await remove(OPENID, event)
      case 'removeMany': return await removeMany(OPENID, event)
      case 'updateStatus': return await updateStatus(OPENID, event)
      case 'catchStats': return await catchStats(OPENID, event)
      case 'moveToTeam': return await moveToTeam(OPENID, event)
      case 'migratePrivate': return await migratePrivate(OPENID)
      case 'repairOpenid': return await repairOpenid(OPENID)
      default: return { code: -1, msg: '未知操作' }
    }
  } catch (err) {
    console.error(`dianpointService.${action} error`, err)
    return { code: -1, msg: err.errMsg || err.message || '服务异常，请稍后重试' }
  }
}

async function findTeam(teamId) {
  try {
    const res = await db.collection('team').doc(teamId).get()
    return res.data
  } catch (err) {
    return null
  }
}

function isMember(team, openid) {
  return team && (team.memberOpenids || []).indexOf(openid) > -1
}

// 查询用户昵称（user_profile 集合），未设置昵称返回空串
async function getNickName(openid) {
  if (!openid) return ''
  try {
    const res = await db.collection('user_profile').where({ _openid: openid }).limit(1).get()
    if (res.data && res.data.length && res.data[0].nickName) {
      return String(res.data[0].nickName).slice(0, 50)
    }
  } catch (err) {
    console.error('getNickName error', err)
  }
  return ''
}

// 给缺少 creatorName 的钓点记录批量补全录入人昵称（按 createOpenid 一次查询）
async function attachCreatorNames(points) {
  const missing = points.filter(p => !p.creatorName && p.createOpenid)
  if (!missing.length) return
  const openids = [...new Set(missing.map(p => p.createOpenid))]
  const nickMap = {}
  try {
    const res = await db.collection('user_profile').where({ _openid: _.in(openids) }).limit(1000).get()
    res.data.forEach(u => {
      if (u.nickName) nickMap[u._openid] = String(u.nickName).slice(0, 50)
    })
  } catch (err) {
    console.error('attachCreatorNames error', err)
  }
  points.forEach(p => {
    if (!p.creatorName && nickMap[p.createOpenid]) p.creatorName = nickMap[p.createOpenid]
  })
}

// 标记最近 7 天内有鱼获记录的钓点（供列表"近期上鱼"标识），失败静默降级
async function markRecentCatch(points) {
  try {
    const pointIds = points.map(p => p._id).filter(Boolean)
    if (!pointIds.length) return
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    const recentCatchSet = new Set()
    const fres = await db.collection('fish_records')
      .where({ pointId: _.in(pointIds), caughtAt: _.gte(since) })
      .field({ pointId: true })
      .limit(1000)
      .get()
    fres.data.forEach(r => { if (r.pointId) recentCatchSet.add(r.pointId) })
    points.forEach(p => { p.recentCatch = recentCatchSet.has(p._id) })
  } catch (err) {
    console.error('query recentCatch error', err)
  }
}

// 列表查询：私有 -> 本人创建且无团队归属；团队 -> 成员身份校验通过后查询团队钓点
// 支持组合筛选（收费/河道类型/鱼种/状态）、关键词搜索（名称/备注）、分页（page/pageSize）
// 筛选与分页全部在云函数端执行，前端不再一次性拉取全量数据
// 参数：mode/teamId（数据范围）、page/pageSize（分页）、keyword（搜索词）、
//      fee/waterType/fish（筛选值）、status（全部/正常/作废）、hideInvalid（旧版兼容）、all（地图页一次取前100条）
async function list(openid, event) {
  const mode = event.mode || 'private'
  let baseWhere
  let teamNameMap = null
  if (mode === 'team') {
    const teamId = event.teamId
    if (!teamId) return { code: 1, msg: '缺少团队ID' }
    const team = await findTeam(teamId)
    if (!team) return { code: 2, msg: '团队不存在或已解散' }
    if (!isMember(team, openid)) return { code: 3, msg: '无权限访问该团队' }
    baseWhere = { teamId }
    teamNameMap = { [teamId]: team.teamName }
  } else if (mode === 'teamAll' || mode === 'neverEmpty') {
    // 永不空军分组：聚合我加入的全部团队的钓点（团队钓点自动同步到首页该分组）
    // mode='teamAll' 为地图页/历史契约；mode='neverEmpty' 为首页统一入口（语义等价，均按 teamIds 聚合）
    const teamIds = (Array.isArray(event.teamIds) ? event.teamIds : []).filter(Boolean)
    if (!teamIds.length) return { code: 1, msg: '缺少团队参数' }
    teamNameMap = {}
    for (const tid of teamIds) {
      const team = await findTeam(tid)
      if (!team) return { code: 2, msg: '团队不存在或已解散' }
      if (!isMember(team, openid)) return { code: 3, msg: '无权限访问该团队' }
      teamNameMap[tid] = team.teamName
    }
    baseWhere = { teamId: _.in(teamIds) }
  } else if (mode === 'public') {
    // 公开钓点池：只读，所有用户均可查看；旧数据无 visibility 字段，不会进入该池
    baseWhere = { visibility: 'public' }
  } else {
    baseWhere = { _openid: openid, teamId: '' }
  }

  // 1. 组装筛选条件（各条件之间为 AND 关系）
  const conds = [baseWhere]

  // 收费类型
  const fee = (event.fee || '').trim()
  if (fee && fee !== '全部') conds.push({ feeType: fee })

  // 河道类型
  const waterType = (event.waterType || '').trim()
  if (waterType) conds.push({ waterType })

  // 鱼种：fish 为数组字段，等值查询即"数组包含该值"
  const fish = (event.fish || '').trim()
  if (fish) conds.push({ fish })

  // 钓点状态：全部 / 正常 / 作废（兼容旧版 hideInvalid 开关参数）
  let status = event.status
  if (STATUS_FILTER_OPTIONS.indexOf(status) < 0) {
    status = event.hideInvalid === false ? '全部' : '正常'
  }
  const statusConds = buildStatusConds(status)
  if (statusConds) conds.push(statusConds)

  // 关键词：钓点名称 / 备注 模糊匹配（大小写不敏感，特殊字符已转义）
  const keyword = (event.keyword || '').trim().slice(0, 30)
  if (keyword) {
    const reg = db.RegExp({ regexp: escapeRegExp(keyword), options: 'i' })
    conds.push(_.or([{ name: reg }, { remark: reg }]))
  }

  const where = conds.length === 1 ? conds[0] : _.and(conds)
  const query = db.collection('dianpoints').where(where)

  // 分页参数（三个分组统一）
  const pageSize = Math.min(Math.max(parseInt(event.pageSize) || 10, 1), PAGE_SIZE_MAX)
  const page = Math.max(parseInt(event.page) || 1, 1)

  // 距离排序：私有 / 永不空军 / 发现三个分组都生效。
  // 前端传了有效经纬度 -> 取全量候选后按球面距离升序，再对有序数组分页，
  // 保证整份列表（含翻页）始终近到远；未传经纬度 -> 保持原有 createTime 倒序。
  const lat = parseFloat(event.latitude)
  const lng = parseFloat(event.longitude)
  const hasLocation = isFinite(lat) && isFinite(lng)
  // 公开池保留原有「附近」半径过滤（默认 30km）；私有 / 永不空军不裁剪
  const radiusKm = (mode === 'public' && event.nearby)
    ? Math.min(Math.max(parseFloat(event.radiusKm) || 30, 1), 100)
    : null

  // 匹配总数（供前端"共 X 个"与空状态判断）
  const totalRes = await query.count()
  const dbTotal = totalRes.total || 0

  // 被"正常"状态隐藏的作废钓点数（默认过滤下用于首页"已隐藏 X 个"提示）
  // 公开池维持原有行为：不展示隐藏计数
  let hiddenInvalidCount = 0
  if (status === '正常' && mode !== 'public') {
    const noStatusConds = conds.filter(c => c !== statusConds)
    const noStatusWhere = noStatusConds.length === 1 ? noStatusConds[0] : _.and(noStatusConds)
    const allRes = await db.collection('dianpoints').where(noStatusWhere).count()
    hiddenInvalidCount = Math.max(0, (allRes.total || 0) - dbTotal)
  }

  let res
  let total = dbTotal
  let distanceSorted = false
  if (hasLocation) {
    // 现有 latitude/longitude 是普通数字字段、未建 2dsphere 地理索引，且不是 GeoJSON 结构，
    // 无法使用 $geoNear，因此由云函数取全量候选做内存排序。
    // 排序与页面展示共用同一个 distanceKm 值（保留 2 位，前端格式化到 1 位）。
    const candidates = await fetchAllCandidates(query, DISTANCE_CANDIDATE_MAX)
    const withDist = []
    const withoutGeo = []
    candidates.forEach(p => {
      const plat = Number(p.latitude)
      const plng = Number(p.longitude)
      if (!isFinite(plat) || !isFinite(plng)) {
        // 公开池「附近」需要按半径过滤，无坐标无法判定是否在范围内，保持原有剔除行为；
        // 私有 / 永不空军不裁剪，缺坐标的历史数据追加到末尾，避免数据消失
        if (radiusKm == null) withoutGeo.push(p)
        return
      }
      const d = distanceKm(lat, lng, plat, plng)
      if (radiusKm != null && d > radiusKm) return
      p.distanceKm = Math.round(d * 100) / 100
      p._sortDistance = d
      withDist.push(p)
    })
    // 距离升序；距离相同按最近更新倒序；再按 _id 保证跨页稳定
    withDist.sort((a, b) => (a._sortDistance - b._sortDistance) ||
      compareCreateTimeDesc(a, b) ||
      String(a._id).localeCompare(String(b._id)))
    withDist.forEach(p => { delete p._sortDistance })
    // 缺少坐标的历史数据不丢弃，按创建时间倒序追加到末尾
    withoutGeo.sort(compareCreateTimeDesc)
    const ordered = withDist.concat(withoutGeo)
    total = ordered.length
    distanceSorted = true
    res = {
      data: event.all ? ordered.slice(0, PAGE_SIZE_MAX) : ordered.slice((page - 1) * pageSize, page * pageSize)
    }
  } else {
    // 未定位回退：保持原有按创建时间倒序（最近更新优先）
    res = event.all
      ? await query.orderBy('createTime', 'desc').limit(PAGE_SIZE_MAX).get()
      : await query
          .orderBy('createTime', 'desc')
          .skip((page - 1) * pageSize)
          .limit(pageSize)
          .get()
  }

  // 团队模式/团队聚合模式补充团队名（永不空军分组用于展示钓点来源）
  if (teamNameMap) {
    res.data.forEach(p => { p.teamName = teamNameMap[p.teamId] || '' })
  }
  // 补全录入人昵称（历史数据可能未记录 creatorName）；公开池补全后再脱敏
  await attachCreatorNames(res.data)
  if (mode === 'public') {
    res.data.forEach(p => { delete p._openid; delete p.createOpenid })
  }

  // 近期有人上鱼：最近 7 天内该钓点存在鱼获记录（fish_records.pointId 关联），
  // 标记 recentCatch 供列表展示"近期上鱼"标识。云函数端查询无权限限制，失败静默降级。
  try {
    const pointIds = res.data.map(p => p._id).filter(Boolean)
    if (pointIds.length) {
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
      const recentCatchSet = new Set()
      const fres = await db.collection('fish_records')
        .where({ pointId: _.in(pointIds), caughtAt: _.gte(since) })
        .field({ pointId: true })
        .limit(1000)
        .get()
      fres.data.forEach(r => { if (r.pointId) recentCatchSet.add(r.pointId) })
      res.data.forEach(p => { p.recentCatch = recentCatchSet.has(p._id) })
    }
  } catch (err) {
    console.error('query recentCatch error', err)
  }
  // 列表只用首图做封面，其余保持 fileID，避免一次转换过多文件拖慢响应
  const listData = await withImageUrls(res.data, true)
  return {
    code: 0,
    list: listData,
    total,
    page,
    pageSize,
    hasMore: event.all ? false : page * pageSize < total,
    hiddenInvalidCount,
    distanceSorted
  }
}

// 分组钓点总数：私有钓点 / 永不空军（我加入的全部团队聚合）
// 供首页"钓点地图"分组栏展示总数角标；status 缺省为"正常"（与列表默认一致）
async function groupCounts(openid, event) {
  let status = event.status
  if (STATUS_FILTER_OPTIONS.indexOf(status) < 0) status = '正常'
  const statusConds = buildStatusConds(status)

  // 私有：本人创建且无团队归属
  const privateConds = statusConds
    ? _.and([{ _openid: openid, teamId: '' }, statusConds])
    : { _openid: openid, teamId: '' }
  const pRes = await db.collection('dianpoints').where(privateConds).count()
  const privateCount = pRes.total || 0

  // 永不空军：聚合我加入的全部团队钓点（memberOpenids 自动含本人创建的团队）
  let neverEmptyCount = 0
  const tRes = await db.collection('team').where({ memberOpenids: openid }).limit(100).get()
  const teamIds = (tRes.data || []).map(t => t._id)
  if (teamIds.length) {
    const nConds = statusConds
      ? _.and([{ teamId: _.in(teamIds) }, statusConds])
      : { teamId: _.in(teamIds) }
    const nRes = await db.collection('dianpoints').where(nConds).count()
    neverEmptyCount = nRes.total || 0
  }
  // 公开池总数（发现分组角标）；旧数据无 visibility 字段，不计入
  const pubConds = statusConds
    ? _.and([{ visibility: 'public' }, statusConds])
    : { visibility: 'public' }
  const pubRes = await db.collection('dianpoints').where(pubConds).count()
  const publicCount = pubRes.total || 0
  return { code: 0, privateCount, neverEmptyCount, publicCount, teamIds }
}

// 详情：私有仅本人；团队仅成员；share=1 允许通过分享卡片临时查看（不可编辑）
async function get(openid, event) {
  const { id, share } = event
  if (!id) return { code: 1, msg: '缺少钓点ID' }
  const res = await db.collection('dianpoints').doc(id).get().catch(() => null)
  if (!res || !res.data) return { code: 2, msg: '钓点不存在或已删除' }
  const p = res.data
  let canEdit = false
  let teamName = ''
  const visibility = normalizeVisibility(p)
  const isPublic = visibility === 'public'
  if (p.teamId) {
    const team = await findTeam(p.teamId)
    if (isMember(team, openid)) {
      canEdit = true
      teamName = team.teamName
    }
  } else {
    if (p._openid === openid) canEdit = true
  }
  // 公开池：任何人可查看详情（只读）；团队/私有仍走原权限
  if (!canEdit && !share && !isPublic) {
    return { code: 3, msg: '无权限访问该钓点' }
  }
  // 历史数据可能未记录录入人昵称，这里按 createOpenid 补全
  if (!p.creatorName) {
    p.creatorName = await getNickName(p.createOpenid || '')
  }
  // 公开池对非编辑者脱敏，不暴露创建者 openid
  if (isPublic && !canEdit) {
    delete p._openid
    delete p.createOpenid
  }
  // 详情页需要全部图片：统一换成临时 HTTPS 链接，团队成员/公开池访客都能看到。
  // 同时回传原始 fileID（imageFileIds），避免前端编辑保存时把临时链接当成新图片重新上传
  const rawImages = Array.isArray(p.images) ? p.images.slice() : []
  const [pointWithImages] = await withImageUrls([{
    ...p,
    canEdit,
    visibility,
    isPublic,
    teamId: p.teamId || '',
    teamName
  }], false)
  pointWithImages.imageFileIds = rawImages
  return { code: 0, point: pointWithImages }
}

// 钓点渔获统计：最近渔获 + 鱼种统计（详情页展示）
// 权限：私有仅本人；团队仅成员；公开点任何人可看。仅返回最近 90 天、最多 50 条记录
async function catchStats(openid, event) {
  const { id } = event
  if (!id) return { code: 1, msg: '缺少钓点ID' }
  const res = await db.collection('dianpoints').doc(id).get().catch(() => null)
  if (!res || !res.data) return { code: 2, msg: '钓点不存在或已删除' }
  const p = res.data
  const visibility = normalizeVisibility(p)
  let canView = false
  if (p.teamId) {
    const team = await findTeam(p.teamId)
    canView = !!isMember(team, openid)
  } else {
    canView = p._openid === openid
  }
  if (visibility === 'public') canView = true
  if (!canView) return { code: 3, msg: '无权限查看该钓点的渔获' }

  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)
  let records = []
  try {
    const fishRes = await db.collection('fish_records')
      .where({ pointId: id, caughtAt: _.gte(since) })
      .orderBy('caughtAt', 'desc')
      .limit(50)
      .get()
    records = fishRes.data || []
  } catch (err) {
    console.error('catchStats query error', err)
  }

  // 历史数据兜底：早期鱼获未写入 pointId，仅本人查看时按 pointName 精确匹配本人旧记录。
  // 只在 pointId 查不到数据时启用，且过滤掉已带 pointId 的记录，避免重复统计；不做任何写回/迁移。
  if (!records.length && p._openid === openid && p.name) {
    try {
      const legacyRes = await db.collection('fish_records')
        .where({ pointName: p.name, _openid: openid })
        .orderBy('caughtAt', 'desc')
        .limit(50)
        .get()
      records = (legacyRes.data || []).filter(r => !r.pointId)
    } catch (err) {
      console.error('catchStats legacy query error', err)
    }
  }

  let totalCount = 0
  let releaseCount = 0
  const speciesMap = {}
  records.forEach(r => {
    const c = (r.count && r.count > 0) ? r.count : 1
    totalCount += c
    releaseCount += releasedCountOf(r)
    const name = String(r.fishName || '未知鱼种')
    speciesMap[name] = (speciesMap[name] || 0) + c
  })
  const species = Object.keys(speciesMap)
    .map(name => ({ name, count: speciesMap[name] }))
    .sort((a, b) => b.count - a.count)

  // 补全最近渔获的钓友昵称（一次批量查询）
  const anglerMap = {}
  const openids = [...new Set(records.map(r => r._openid).filter(Boolean))]
  if (openids.length) {
    try {
      const uRes = await db.collection('user_profile')
        .where({ _openid: _.in(openids) })
        .limit(1000)
        .get()
      uRes.data.forEach(u => {
        if (u.nickName) anglerMap[u._openid] = String(u.nickName).slice(0, 50)
      })
    } catch (err) {
      console.error('catchStats angler query error', err)
    }
  }

  // 最近 3 条：详情页逐条展示 + 弹层详情；只返回展示必需字段，照片截断为前 3 张
  const recent = records.slice(0, 3).map(r => {
    const count = (r.count && r.count > 0) ? r.count : 1
    return {
      _id: r._id,
      fishName: r.fishName || '',
      count,
      lengthCm: typeof r.lengthCm === 'number' ? r.lengthCm : null,
      bait: r.bait || '',
      isReleased: !!r.isReleased,
      releasedCount: releasedCountOf(r),
      remark: r.remark || '',
      photos: Array.isArray(r.photos)
        ? r.photos.filter(v => typeof v === 'string' && v.trim()).slice(0, 3)
        : [],
      caughtAtMs: r.caughtAt ? new Date(r.caughtAt).getTime() : null,
      createTimeMs: r.createTime ? new Date(r.createTime).getTime() : null,
      anglerName: anglerMap[r._openid] || '',
      // 归属标记：前端据此决定是否渲染编辑/删除（服务端写操作仍会二次校验）
      isMine: r._openid === openid
    }
  })

  return {
    code: 0,
    pointId: id,
    totalCount,
    releaseCount,
    recordCount: records.length,
    species,
    recent
  }
}

// 新增/编辑：私有校验本人；团队校验成员身份（归属不可通过编辑改变）
// 编辑链路复用说明：详情页内联编辑（pages/detail 编辑模式）与新增页（addPoint）均调用本 action；
// 带 id 视为编辑，服务端二次校验当前用户对该钓点的编辑权限（私有=本人 / 团队=成员），
// 校验通过后仅更新可编辑字段，归属（teamId）以库中原值为准、不可被篡改。
async function save(openid, event) {
  const { id, mode, teamId, data } = event
  // 新增钓点需先登录（已完善昵称资料）；编辑沿用原有权限校验
  if (!id && !(await getNickName(openid))) return { code: 3, msg: '请先登录' }
  if (!data || !data.name) return { code: 1, msg: '请填写钓点名称' }
  if (!data.feeType) return { code: 1, msg: '请选择收费类型' }
  if (!data.longitude || !data.latitude) return { code: 1, msg: '请选择地图位置' }
  // ---- 本次新增字段参数校验（防止越界/非法值写入）----
  if (data.depth) {
    const d = parseFloat(data.depth)
    if (isNaN(d) || d <= 0 || d > 30) return { code: 1, msg: '水深需在 0.1-30 米之间' }
  }
  if (data.status !== undefined && STATUS_OPTIONS.indexOf(data.status) < 0) return { code: 1, msg: '状态参数不合法' }
  if (data.fishTime !== undefined && (typeof data.fishTime !== 'string' || data.fishTime.length > 20)) return { code: 1, msg: '作钓时间参数不合法' }
  if (data.bait !== undefined && (typeof data.bait !== 'string' || data.bait.length > 50)) return { code: 1, msg: '饵料参数不合法' }
  if (data.waterLevel && WATER_LEVEL_OPTIONS.indexOf(data.waterLevel) < 0) return { code: 1, msg: '水位参数不合法' }
  if (data.windWave && WIND_WAVE_OPTIONS.indexOf(data.windWave) < 0) return { code: 1, msg: '风浪参数不合法' }
  if (data.fishCaught !== undefined && !Array.isArray(data.fishCaught)) return { code: 1, msg: '钓获鱼种参数不合法' }
  if (data.visibility !== undefined && VISIBILITY_OPTIONS.indexOf(data.visibility) < 0) return { code: 1, msg: '可见范围参数不合法' }
  // 地点名/详细地址：只接受字符串；超长截断（见 cleanPlaceText），保证老数据不传时也写空串
  if (data.placeName !== undefined && typeof data.placeName !== 'string') return { code: 1, msg: '地点名参数不合法' }
  if (data.address !== undefined && typeof data.address !== 'string') return { code: 1, msg: '地址参数不合法' }

  let targetTeamId = ''
  if (mode === 'team') {
    if (!teamId) return { code: 1, msg: '缺少团队ID' }
    const team = await findTeam(teamId)
    if (!team) return { code: 2, msg: '团队不存在或已解散' }
    if (!isMember(team, openid)) return { code: 3, msg: '无权限访问该团队' }
    targetTeamId = teamId
  }
  // 可见范围：团队点强制 team；私有点可选择 public（公开到「发现」）
  let targetVisibility = 'private'
  if (mode === 'team') targetVisibility = 'team'
  else if (VISIBILITY_OPTIONS.indexOf(data.visibility) > -1) targetVisibility = data.visibility
  if (mode !== 'team' && targetVisibility === 'team') targetVisibility = 'private'

  const payload = {
    name: data.name,
    feeType: data.feeType,
    waterType: data.waterType || '',
    fish: Array.isArray(data.fish) ? data.fish : [],
    fishCaught: Array.isArray(data.fishCaught)
      ? data.fishCaught.map(s => String(s).trim()).filter(Boolean).slice(0, 20)
      : [],
    depth: data.depth || '',
    fishTime: data.fishTime || '',
    bait: data.bait || '',
    waterLevel: data.waterLevel || '',
    windWave: data.windWave || '',
    park: data.park || '',
    remark: data.remark || '',
    longitude: data.longitude,
    latitude: data.latitude,
    // 选点回填的位置文案：地点名（60 字）+ 详细地址（120 字），超长截断
    placeName: cleanPlaceText(data.placeName, PLACE_NAME_MAX),
    address: cleanPlaceText(data.address, ADDRESS_MAX),
    images: Array.isArray(data.images) ? data.images : [],
    teamId: targetTeamId,
    visibility: targetVisibility,
    status: data.status === '作废' ? '作废' : '正常', // 状态枚举：正常/作废，默认正常
    updateTime: db.serverDate()
  }
  // 新增时自动把当前点位天气信息存入钓点记录（前端已通过 getWeather 拉取，此处仅做白名单清洗）
  // 编辑时未携带天气快照则保留原记录，不会清空
  const weather = cleanWeather(data.weather)
  if (weather) payload.weather = weather

  if (id) {
    const old = await db.collection('dianpoints').doc(id).get().catch(() => null)
    if (!old || !old.data) return { code: 2, msg: '钓点不存在或已删除' }
    const oldPoint = old.data
    if (oldPoint.teamId) {
      const team = await findTeam(oldPoint.teamId)
      if (!isMember(team, openid)) return { code: 3, msg: '无权限编辑该钓点' }
    } else {
      if (oldPoint._openid !== openid) return { code: 3, msg: '无权限编辑该钓点' }
    }
    payload.teamId = oldPoint.teamId || '' // 归属不可通过编辑改变
    // 老客户端未携带位置文案时保留原值，避免编辑其他字段把已存的地点名/地址清空
    if (data.placeName === undefined) payload.placeName = oldPoint.placeName || ''
    if (data.address === undefined) payload.address = oldPoint.address || ''
    // 编辑时保留原可见范围；仅在明确传入合法值时更新（团队点强制 team）
    if (oldPoint.teamId) payload.visibility = 'team'
    else if (VISIBILITY_OPTIONS.indexOf(data.visibility) > -1) payload.visibility = data.visibility
    else payload.visibility = normalizeVisibility(oldPoint)
    await db.collection('dianpoints').doc(id).update({ data: payload })
    return { code: 0 }
  }

  payload.createTime = db.serverDate()
  payload.createOpenid = openid
  // 新增时记录录入人昵称（未设置昵称时为 ''，展示端回退 openid 尾号）
  payload.creatorName = await getNickName(openid)
  // 云函数端 add 不会自动注入 _openid，必须手动写入（私有列表查询依赖该字段）
  payload._openid = openid
  const res = await db.collection('dianpoints').add({ data: payload })
  // 团队新增钓点后通知已订阅的成员（失败仅记录日志，不影响新增结果）
  if (targetTeamId) {
    try {
      await cloud.callFunction({
        name: 'notifyService',
        data: {
          action: 'sendTeamPointAdded',
          teamId: targetTeamId,
          pointId: res._id,
          pointName: payload.name
        }
      })
    } catch (err) {
      console.error('notifyService sendTeamPointAdded error', err)
    }
  }
  return { code: 0, id: res._id }
}

// 删除：私有校验本人；团队校验成员身份
async function remove(openid, event) {
  const { id } = event
  if (!id) return { code: 1, msg: '缺少钓点ID' }
  const res = await db.collection('dianpoints').doc(id).get().catch(() => null)
  if (!res || !res.data) return { code: 2, msg: '钓点不存在或已删除' }
  const p = res.data
  if (p.teamId) {
    const team = await findTeam(p.teamId)
    if (!isMember(team, openid)) return { code: 3, msg: '无权限删除该钓点' }
  } else {
    if (p._openid !== openid) return { code: 3, msg: '无权限删除该钓点' }
  }
  await db.collection('dianpoints').doc(id).remove()
  return { code: 0 }
}

// 批量删除：逐条复用 remove 的权限校验（私有仅本人；团队仅成员）
async function removeMany(openid, event) {
  const ids = event.ids
  if (!Array.isArray(ids) || !ids.length) return { code: 1, msg: '请选择要删除的钓点' }
  let removed = 0
  let failed = 0
  for (const id of ids) {
    const res = await db.collection('dianpoints').doc(id).get().catch(() => null)
    if (!res || !res.data) continue // 已不存在视为删除成功
    const p = res.data
    if (p.teamId) {
      const team = await findTeam(p.teamId)
      if (!isMember(team, openid)) { failed++; continue }
    } else {
      if (p._openid !== openid) { failed++; continue }
    }
    await db.collection('dianpoints').doc(id).remove()
    removed++
  }
  return { code: 0, removed, failed }
}

// 归档/恢复：仅修改钓点状态（正常/作废），权限校验与删除一致
async function updateStatus(openid, event) {
  const { id, status } = event
  if (!id) return { code: 1, msg: '缺少钓点ID' }
  if (STATUS_OPTIONS.indexOf(status) < 0) return { code: 1, msg: '状态参数不合法' }
  const res = await db.collection('dianpoints').doc(id).get().catch(() => null)
  if (!res || !res.data) return { code: 2, msg: '钓点不存在或已删除' }
  const p = res.data
  if (p.teamId) {
    const team = await findTeam(p.teamId)
    if (!isMember(team, openid)) return { code: 3, msg: '无权限操作该钓点' }
  } else {
    if (p._openid !== openid) return { code: 3, msg: '无权限操作该钓点' }
  }
  await db.collection('dianpoints').doc(id).update({
    data: { status, updateTime: db.serverDate() }
  })
  return { code: 0 }
}

// 私有钓点移动到团队：仅本人私有的钓点（teamId 为空）可移动；目标团队需为本人所在团队
async function moveToTeam(openid, event) {
  const { id, teamId } = event
  if (!id) return { code: 1, msg: '缺少钓点ID' }
  if (!teamId) return { code: 1, msg: '请选择目标团队' }
  const res = await db.collection('dianpoints').doc(id).get().catch(() => null)
  if (!res || !res.data) return { code: 2, msg: '钓点不存在或已删除' }
  const p = res.data
  if (p.teamId) return { code: 3, msg: '仅私有钓点可移动到团队' }
  if (p._openid !== openid) return { code: 3, msg: '无权限操作该钓点' }
  const team = await findTeam(teamId)
  if (!team) return { code: 2, msg: '团队不存在或已解散' }
  if (!isMember(team, openid)) return { code: 3, msg: '你不是该团队成员' }
  await db.collection('dianpoints').doc(id).update({
    data: { teamId, updateTime: db.serverDate() }
  })
  return { code: 0, teamName: team.teamName }
}

// 数据修复：历史写入的私有钓点缺少 _openid 导致查不到，这里按 createOpenid 补齐（幂等）
async function repairOpenid(openid) {
  const res = await db.collection('dianpoints')
    .where({ createOpenid: openid, teamId: '', _openid: _.exists(false) })
    .limit(100)
    .get()
  let fixed = 0
  for (const doc of res.data) {
    await db.collection('dianpoints').doc(doc._id).update({
      data: { _openid: openid }
    })
    fixed++
  }
  return { code: 0, fixed }
}

// 旧数据迁移：把当前用户在旧集合 fishing_point 中的钓点迁入 dianpoints（私有，teamId=''）
// 幂等：已迁移过的记录（_id 相同）跳过，并删除旧集合中的源记录
async function migratePrivate(openid) {
  const res = await db.collection('fishing_point').where({ _openid: openid }).limit(1000).get()
  let moved = 0
  for (const doc of res.data) {
    const existed = await db.collection('dianpoints').doc(doc._id).get().then(() => true).catch(() => false)
    if (!existed) {
      const { _id, _openid, ...rest } = doc
      await db.collection('dianpoints').add({
        data: {
          ...rest,
          teamId: '',
          _openid,
          createOpenid: _openid,
          creatorName: await getNickName(_openid),
          createTime: doc.createTime || db.serverDate()
        }
      })
      moved++
    }
    await db.collection('fishing_point').doc(_id).remove()
  }
  return { code: 0, moved }
}
