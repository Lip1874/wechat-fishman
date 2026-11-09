// ============================================================
// tripService —— 钓鱼行程管理云函数
// ------------------------------------------------------------
// 【需要用户手动创建的云数据库集合】
//   trips: {
//     _openid, creatorOpenid, tripName, pointIds[], tripDate, tripTime,
//     memberOpenids[], memberStatus: {openid: 'confirmed'|'pending'},
//     aiSuggestionId, note, status, createTime, updateTime
//   }
//   user_profile（已存在，存放 memberOpenids 对应的昵称头像）
// ============================================================
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command

const COLL = 'trips'
const STATUS_OPTIONS = ['planned', 'ongoing', 'completed', 'cancelled']

// 响应工具
function ok(data = {}) { return { code: 0, ...data } }
function fail(msg, code = -1) { return { code, msg: msg || '服务异常，请稍后重试' } }

// 安全字符串
function safeString(raw, maxLen = 100) {
  if (raw === undefined || raw === null) return ''
  return String(raw).trim().slice(0, maxLen)
}

// 数字边界
function clampInt(raw, min, max, fallback) {
  const n = parseInt(raw, 10)
  if (isNaN(n)) return fallback
  return Math.min(Math.max(n, min), max)
}
function clampFloat(raw, min, max, fallback) {
  const n = parseFloat(raw)
  if (isNaN(n)) return fallback
  return Math.min(Math.max(n, min), max)
}

// 校验 YYYY-MM-DD
function isValidDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s) }
// 校验 HH:mm
function isValidTime(s) { return /^([01]\d|2[0-3]):([0-5]\d)$/.test(s) }

// 已完善资料视为登录
async function checkLoggedIn(openid) {
  try {
    const res = await db.collection('user_profile').where({ _openid: openid }).limit(1).get()
    if (res.data && res.data.length && res.data[0].nickName && String(res.data[0].nickName).trim()) {
      return true
    }
  } catch (err) { /* ignore */ }
  return false
}

// 读取行程，不存在返回 null
async function findTrip(tripId) {
  try {
    const res = await db.collection(COLL).doc(tripId).get()
    return res.data
  } catch (err) {
    return null
  }
}

// 判断当前用户是否为成员
function isMember(trip, openid) {
  return trip && (trip.memberOpenids || []).indexOf(openid) > -1
}
function isCreator(trip, openid) {
  return trip && trip.creatorOpenid === openid
}

// 批量加载成员资料
async function loadMemberProfiles(openids) {
  if (!openids || !openids.length) return []
  try {
    const res = await db.collection('user_profile')
      .where({ _openid: _.in(openids) })
      .limit(100)
      .get()
    const map = {}
    res.data.forEach(u => {
      if (u._openid) map[u._openid] = {
        nickName: u.nickName ? String(u.nickName).slice(0, 50) : '',
        avatarUrl: u.avatarUrl ? String(u.avatarUrl).slice(0, 500) : ''
      }
    })
    return openids.map(oid => ({
      openid: oid,
      nickName: (map[oid] || {}).nickName || '',
      avatarUrl: (map[oid] || {}).avatarUrl || ''
    }))
  } catch (err) {
    console.error('[tripService] loadMemberProfiles error', err)
    return openids.map(oid => ({ openid: oid, nickName: '', avatarUrl: '' }))
  }
}

// 批量加载钓点详情
async function loadPoints(pointIds) {
  if (!pointIds || !pointIds.length) return []
  try {
    const res = await db.collection('dianpoints')
      .where({ _id: _.in(pointIds) })
      .field({ _id: true, name: true, latitude: true, longitude: true })
      .limit(50)
      .get()
    return res.data.map(p => ({
      id: p._id,
      name: p.name || '',
      lat: p.latitude,
      lng: p.longitude
    }))
  } catch (err) {
    console.error('[tripService] loadPoints error', err)
    return []
  }
}

// 校验钓点可访问：存在，且为私有本人或团队成员
async function checkPointAccessible(pointId, openid) {
  try {
    const res = await db.collection('dianpoints').doc(pointId).get()
    const p = res.data
    if (!p) return false
    if (!p.teamId) return p._openid === openid
    const team = await db.collection('team').doc(p.teamId).get().then(r => r.data).catch(() => null)
    return !!(team && (team.memberOpenids || []).indexOf(openid) > -1)
  } catch (err) {
    return false
  }
}

exports.main = async (event) => {
  const OPENID = cloud.getWXContext().OPENID
  const action = event.action
  // 兼容两种入参形态：{ action, ...字段 } 与 { action, data: { ...字段 } }
  // 小程序端页面统一走 { action, data }，此前未解包导致 tripId/tripName 恒为空
  const params = event.data && typeof event.data === 'object'
    ? Object.assign({}, event, event.data)
    : event
  try {
    switch (action) {
      case 'createTrip':   return await createTrip(OPENID, params)
      case 'getMyTrips':   return await getMyTrips(OPENID, params)
      case 'getTripDetail':return await getTripDetail(OPENID, params)
      case 'joinTrip':     return await joinTrip(OPENID, params)
      case 'leaveTrip':    return await leaveTrip(OPENID, params)
      case 'updateTrip':   return await updateTrip(OPENID, params)
      case 'dismissTrip':  return await dismissTrip(OPENID, params)
      case 'suggestTrip':  return await suggestTrip(OPENID, params)
      default: return fail('未知 action: ' + action)
    }
  } catch (err) {
    console.error('[tripService]', action, err)
    return fail(err.message || '服务异常')
  }
}

// ============ 1. createTrip ============
async function createTrip(openid, event) {
  if (!(await checkLoggedIn(openid))) return fail('请先登录', 3)

  const tripName = safeString(event.tripName, 30)
  if (!tripName) return fail('请填写行程名称')

  const pointIdsRaw = Array.isArray(event.pointIds) ? event.pointIds : []
  if (pointIdsRaw.length < 1 || pointIdsRaw.length > 5) return fail('请选择 1-5 个钓点')
  const pointIds = pointIdsRaw.map(id => safeString(id, 64)).filter(Boolean)

  // 校验每个钓点的存在性与权限
  for (const pid of pointIds) {
    const ok = await checkPointAccessible(pid, openid)
    if (!ok) return fail(`钓点不可访问: ${pid.slice(-6)}`)
  }

  const tripDate = safeString(event.tripDate || '', 10)
  if (!tripDate || !isValidDate(tripDate)) return fail('行程日期格式不合法')

  const tripTime = safeString(event.tripTime || '', 8)
  if (!tripTime || !isValidTime(tripTime)) return fail('行程时间格式不合法（HH:mm）')

  const memberRaw = Array.isArray(event.memberOpenids) ? event.memberOpenids : []
  const memberOpenids = [...new Set(
    [openid, ...memberRaw.map(oid => safeString(oid, 64)).filter(Boolean)]
  )]
  // 自己默认 confirmed，其他人 pending
  const memberStatus = {}
  memberOpenids.forEach(oid => {
    memberStatus[oid] = oid === openid ? 'confirmed' : 'pending'
  })

  const note = safeString(event.note, 500)

  const payload = {
    _openid: openid,
    creatorOpenid: openid,
    tripName,
    pointIds,
    tripDate,
    tripTime,
    memberOpenids,
    memberStatus,
    aiSuggestionId: '',
    note,
    status: 'planned',
    createTime: db.serverDate(),
    updateTime: db.serverDate()
  }
  const res = await db.collection(COLL).add({ data: payload })
  return ok({ tripId: res._id })
}

// ============ 2. getMyTrips ============
async function getMyTrips(openid, event) {
  const status = safeString(event.status || '', 20)
  const page = clampInt(event.page, 1, 1000, 1)
  const pageSize = clampInt(event.pageSize, 1, 50, 10)
  const skip = (page - 1) * pageSize
  const conds = [{ memberOpenids: openid }]
  if (status && STATUS_OPTIONS.indexOf(status) > -1) conds.push({ status })
  const where = conds.length === 1 ? conds[0] : _.and(conds)

  // 同时取总数与当前页数据，用于前端判断是否还有下一页
  const [countRes, res] = await Promise.all([
    db.collection(COLL).where(where).count(),
    db.collection(COLL).where(where).orderBy('tripDate', 'asc').skip(skip).limit(pageSize).get()
  ])
  const total = countRes.total || 0

  const trips = (res.data || []).map(t => ({
    tripId: t._id,
    _id: t._id,
    tripName: t.tripName,
    tripDate: t.tripDate,
    tripTime: t.tripTime,
    memberCount: (t.memberOpenids || []).length,
    pointCount: (t.pointIds || []).length,
    status: t.status || 'planned',
    isCreator: t.creatorOpenid === openid
  }))
  return ok({
    trips,
    page,
    pageSize,
    total,
    hasMore: skip + trips.length < total
  })
}

// ============ 3. getTripDetail ============
// share=1：分享卡片打开只读视图，非成员可看不可改（编辑/解散等仍走原权限）
async function getTripDetail(openid, event) {
  const tripId = safeString(event.tripId, 64)
  if (!tripId) return fail('缺少 tripId')
  const trip = await findTrip(tripId)
  if (!trip) return fail('行程不存在或已删除', 2)
  const member = isMember(trip, openid)
  const shareView = event.share === 1 || event.share === '1'
  if (!member && !shareView) return fail('无权限访问该行程', 3)

  const members = await loadMemberProfiles(trip.memberOpenids || [])
  const memberStatus = trip.memberStatus || {}
  const membersWithStatus = members.map(m => ({
    ...m,
    status: memberStatus[m.openid] || 'pending',
    isCreator: m.openid === trip.creatorOpenid
  }))
  const points = await loadPoints(trip.pointIds || [])

  // 取第一个钓点天气预览（失败降级为 null）
  let weatherPreview = null
  if (points.length && points[0].lat && points[0].lng) {
    try {
      const wRes = await cloud.callFunction({
        name: 'getWeather',
        data: { lat: points[0].lat, lon: points[0].lng, type: 'now' }
      })
      if (wRes && wRes.result && wRes.result.code === 0) {
        const w = wRes.result.weather
        weatherPreview = {
          place: w.place || '',
          text: w.text || '',
          temp: w.temp || '',
          fishing: w.fishing ? w.fishing.text || '' : ''
        }
      }
    } catch (err) {
      console.error('[tripService] weatherPreview error', err)
    }
  }

  return ok({
    shareView: shareView && !member, // 当前是否处于分享只读视图
    canJoin: !member && trip.status !== 'cancelled', // 分享落地页是否可加入
    trip: {
      _id: trip._id,
      tripName: trip.tripName,
      tripDate: trip.tripDate,
      tripTime: trip.tripTime,
      note: trip.note || '',
      status: trip.status || 'planned',
      creatorOpenid: trip.creatorOpenid,
      memberOpenids: trip.memberOpenids || [],
      pointIds: trip.pointIds || [],
      createTime: trip.createTime || null,
      updateTime: trip.updateTime || null,
      isCreator: trip.creatorOpenid === openid,
      memberStatus
    },
    members: membersWithStatus,
    points,
    weatherPreview
  })
}

// ============ 4. joinTrip ============
async function joinTrip(openid, event) {
  const tripId = safeString(event.tripId, 64)
  if (!tripId) return fail('缺少 tripId')
  const trip = await findTrip(tripId)
  if (!trip) return fail('行程不存在或已删除', 2)
  if (trip.status === 'cancelled') return fail('行程已解散')

  const members = trip.memberOpenids || []
  if (members.indexOf(openid) > -1) {
    // 已是成员 —— 如果是 pending 则改为 confirmed
    const ms = trip.memberStatus || {}
    if (ms[openid] === 'pending') {
      ms[openid] = 'confirmed'
      await db.collection(COLL).doc(tripId).update({
        data: { memberStatus: ms, updateTime: db.serverDate() }
      })
    }
    return ok({ alreadyJoined: true })
  }

  // 新增成员
  const newMembers = [...members, openid]
  const newStatus = Object.assign({}, trip.memberStatus || {}, { [openid]: 'confirmed' })
  await db.collection(COLL).doc(tripId).update({
    data: { memberOpenids: newMembers, memberStatus: newStatus, updateTime: db.serverDate() }
  })
  return ok({ alreadyJoined: false })
}

// ============ 5. leaveTrip ============
async function leaveTrip(openid, event) {
  const tripId = safeString(event.tripId, 64)
  if (!tripId) return fail('缺少 tripId')
  const trip = await findTrip(tripId)
  if (!trip) return fail('行程不存在或已删除', 2)
  if (isCreator(trip, openid)) return fail('创建者不能退出，请使用解散行程')
  if (!isMember(trip, openid)) return fail('你不在该行程中')

  const members = trip.memberOpenids || []
  const nextMembers = members.filter(oid => oid !== openid)
  const nextStatus = Object.assign({}, trip.memberStatus || {})
  delete nextStatus[openid]

  await db.collection(COLL).doc(tripId).update({
    data: { memberOpenids: nextMembers, memberStatus: nextStatus, updateTime: db.serverDate() }
  })
  return ok()
}

// ============ 6. updateTrip ============
// 仅创建者可更新；允许字段：tripName / tripDate / tripTime / pointIds / status / note
async function updateTrip(openid, event) {
  const tripId = safeString(event.tripId, 64)
  if (!tripId) return fail('缺少 tripId')
  const trip = await findTrip(tripId)
  if (!trip) return fail('行程不存在或已删除', 2)
  if (!isCreator(trip, openid)) return fail('仅创建者可更新', 3)

  const updateData = {}

  if (event.tripName !== undefined) {
    const n = safeString(event.tripName, 30)
    if (!n) return fail('行程名称不能为空')
    updateData.tripName = n
  }
  if (event.tripDate !== undefined) {
    const d = safeString(event.tripDate, 10)
    if (!isValidDate(d)) return fail('行程日期格式不合法')
    updateData.tripDate = d
  }
  if (event.tripTime !== undefined) {
    const t = safeString(event.tripTime, 8)
    if (!isValidTime(t)) return fail('行程时间格式不合法')
    updateData.tripTime = t
  }
  if (event.pointIds !== undefined) {
    const raw = Array.isArray(event.pointIds) ? event.pointIds : []
    if (raw.length < 1 || raw.length > 5) return fail('钓点需在 1-5 个')
    const ids = raw.map(id => safeString(id, 64)).filter(Boolean)
    for (const pid of ids) {
      const ok = await checkPointAccessible(pid, openid)
      if (!ok) return fail(`钓点不可访问: ${pid.slice(-6)}`)
    }
    updateData.pointIds = ids
  }
  if (event.status !== undefined) {
    if (STATUS_OPTIONS.indexOf(event.status) < 0) return fail('状态值不合法')
    updateData.status = event.status
  }
  if (event.note !== undefined) {
    updateData.note = safeString(event.note, 500)
  }

  if (!Object.keys(updateData).length) return fail('没有可更新字段')
  updateData.updateTime = db.serverDate()

  await db.collection(COLL).doc(tripId).update({ data: updateData })
  return ok()
}

// ============ 7. dismissTrip ============
async function dismissTrip(openid, event) {
  const tripId = safeString(event.tripId, 64)
  if (!tripId) return fail('缺少 tripId')
  const trip = await findTrip(tripId)
  if (!trip) return fail('行程不存在或已删除', 2)
  if (!isCreator(trip, openid)) return fail('仅创建者可解散行程', 3)

  await db.collection(COLL).doc(tripId).update({
    data: { status: 'cancelled', updateTime: db.serverDate() }
  })
  return ok()
}

// ============ 8. suggestTrip —— AI 推荐行程 ============
async function suggestTrip(openid, event) {
  const loc = {
    lat: clampFloat(event.location && (event.location.lat != null ? event.location.lat : event.location.latitude), -90, 90, NaN),
    lng: clampFloat(event.location && (event.location.lng != null ? event.location.lng : event.location.longitude), -180, 180, NaN)
  }
  if (isNaN(loc.lat) || isNaN(loc.lng)) return fail('缺少有效坐标')

  const dateStr = safeString(event.date || todayStr(), 10)
  if (!isValidDate(dateStr)) return fail('日期格式不合法')

  // 内部调用 aiAnalysisService.quickAdvice 获取一句话 + AI 选钓点
  let aiAdvice = null
  try {
    const res = await cloud.callFunction({
      name: 'aiAnalysisService',
      data: { action: 'getFishAdvice', location: loc, date: dateStr }
    })
    // aiAnalysisService 返回扁平结构（{code:0, advice, targetFish, ...}），无 data 包装
    if (res && res.result && res.result.code === 0) {
      aiAdvice = res.result
    }
  } catch (err) {
    console.error('[tripService] suggestTrip ai call error', err)
  }

  // 如果 AI 推荐了钓点并可访问则用 AI 推荐，否则 fallback 到我最近的钓点
  let pointIds = []
  let aiRationale = ''
  if (aiAdvice && Array.isArray(aiAdvice.suggestedPointIds) && aiAdvice.suggestedPointIds.length) {
    // 二次校验这些钓点是否仍可访问
    const validated = []
    for (const pid of aiAdvice.suggestedPointIds.slice(0, 3)) {
      if (await checkPointAccessible(pid, openid)) validated.push(pid)
    }
    pointIds = validated
    if (aiAdvice.advice) aiRationale = safeString(aiAdvice.advice, 200)
  }

  if (!pointIds.length) {
    // Fallback：取我最近 5 个钓点
    try {
      const res = await db.collection('dianpoints')
        .where({ _openid: openid })
        .orderBy('createTime', 'desc')
        .limit(3)
        .get()
      pointIds = (res.data || []).map(p => p._id)
    } catch (err) {
      console.error('[tripService] fallback points error', err)
    }
  }

  const tripName = `AI推荐·${dateStr}`

  return ok({
    tripName,
    pointIds,
    aiRationale: aiRationale || (aiAdvice && aiAdvice.advice ? safeString(aiAdvice.advice, 200) : ''),
    targetFish: aiAdvice && Array.isArray(aiAdvice.targetFish) ? aiAdvice.targetFish : [],
    baitSuggestion: aiAdvice && aiAdvice.baitSuggestion ? aiAdvice.baitSuggestion : '',
    confidence: aiAdvice && typeof aiAdvice.confidence === 'number' ? aiAdvice.confidence : 0
  })
}

function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
