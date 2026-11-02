// ============================================================
// notifyService —— 订阅消息云函数
// ------------------------------------------------------------
// 【需要用户手动创建的云数据库集合】
//   subscriptions: {
//     _openid,        // 订阅人
//     scene,          // 'tripStart'=行程开始提醒 / 'teamPoint'=团队新钓点通知
//     targetId,       // 行程ID 或 团队ID
//     createTime, updateTime
//   }
// 职责：
//   1. recordSubscription：客户端 wx.requestSubscribeMessage 授权成功后记录（一次性订阅）
//   2. sendTeamPointAdded：团队新增钓点后，给已订阅的团队成员发通知（由 dianpointService 调用）
//   3. 定时触发器 tripStartTicker（每小时）：给即将开始（未来 1 小时内）行程的已订阅成员发提醒
// 安全降级：模板 ID 未配置（见 config.js）时跳过发送，返回 skipped，不影响业务主流程。
// ============================================================
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const _ = db.command
const TMPL = require('./config')

const COLL = 'subscriptions'
const SCENES = ['tripStart', 'teamPoint']

function ok(data = {}) { return { code: 0, ...data } }
function fail(msg, code = -1) { return { code, msg: msg || '服务异常，请稍后重试' } }

// 模板字段长度保护：thing 类型 ≤20 字，time 类型需合法时间格式
function thing(v, max = 20) {
  const s = String(v || '').trim()
  return (s || '无').slice(0, max)
}
function timeStr(date, time) {
  // 订阅消息 time 类型示例：2019-10-09 08:00
  return `${thing(date, 10)} ${thing(time, 5)}`
}

// 发送一条订阅消息；模板缺失/用户未授权(43101) 等失败仅记录日志
async function sendOne(templateId, openid, page, data) {
  try {
    await cloud.openapi.subscribeMessage.send({
      touser: openid,
      templateId,
      page,
      data,
      miniprogramState: 'formal'
    })
    return true
  } catch (err) {
    // 43101=用户未订阅或一次性订阅已用完；其他失败也只记日志，不中断批量发送
    console.error('[notifyService] send fail', openid, err && (err.errCode || err.errMsg || err.message))
    return false
  }
}

// 发送后消费订阅记录（一次性订阅），保证与微信侧授权次数语义一致
async function consumeSubscription(id) {
  if (!id) return
  await db.collection(COLL).doc(id).remove().catch(() => {})
}

// ============ 1. recordSubscription ============
// 客户端授权成功后调用：同 openid+scene+targetId 幂等（已存在则更新时间，表示又一次授权）
async function recordSubscription(openid, event) {
  const scene = String(event.scene || '')
  const targetId = String(event.targetId || '').slice(0, 64)
  if (SCENES.indexOf(scene) < 0) return fail('订阅场景不合法')
  if (!targetId) return fail('缺少订阅对象')
  const exist = await db.collection(COLL)
    .where({ _openid: openid, scene, targetId })
    .limit(1)
    .get()
    .catch(() => ({ data: [] }))
  if (exist.data && exist.data.length) {
    await db.collection(COLL).doc(exist.data[0]._id).update({
      data: { updateTime: db.serverDate() }
    })
    return ok({ renewed: true })
  }
  await db.collection(COLL).add({
    data: { _openid: openid, scene, targetId, createTime: db.serverDate(), updateTime: db.serverDate() }
  })
  return ok({ renewed: false })
}

// ============ 2. sendTeamPointAdded ============
// 团队新增钓点后调用：给该团队已订阅 teamPoint 的成员发通知（不含操作者本人）
async function sendTeamPointAdded(openid, event) {
  if (!TMPL.TEAM_POINT_TMPL_ID) return ok({ skipped: true, reason: 'template_not_configured' })
  const teamId = String(event.teamId || '').slice(0, 64)
  const pointId = String(event.pointId || '').slice(0, 64)
  const pointName = thing(event.pointName)
  if (!teamId) return fail('缺少团队ID')
  const team = await db.collection('team').doc(teamId).get().then(r => r.data).catch(() => null)
  if (!team) return fail('团队不存在', 2)

  const subs = await db.collection(COLL)
    .where({ scene: 'teamPoint', targetId: teamId })
    .limit(200)
    .get()
    .catch(() => ({ data: [] }))
  let sent = 0
  for (const s of (subs.data || [])) {
    if (!s._openid || s._openid === openid) continue // 不给操作者本人发
    const okSend = await sendOne(TMPL.TEAM_POINT_TMPL_ID, s._openid, `/pages/detail/detail?id=${pointId}`, {
      thing1: { value: pointName },          // 钓点名称
      thing2: { value: thing(team.teamName) } // 所在团队
    })
    if (okSend) sent++
    await consumeSubscription(s._id)
  }
  return ok({ sent })
}

// ============ 3. checkTripStart（定时触发器：每小时） ============
// 找出「今天、未来 1 小时内开始、未取消」的行程，给已订阅 tripStart 的成员发提醒
async function checkTripStart() {
  if (!TMPL.TRIP_START_TMPL_ID) return ok({ skipped: true, reason: 'template_not_configured' })
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  const today = `${y}-${m}-${d}`
  const nowMinutes = now.getHours() * 60 + now.getMinutes()

  const res = await db.collection('trips')
    .where({ tripDate: today, status: _.in(['planned', 'ongoing']) })
    .limit(200)
    .get()
    .catch(() => ({ data: [] }))

  let sent = 0
  for (const trip of (res.data || [])) {
    const tm = /^(\d{2}):(\d{2})$/.exec(trip.tripTime || '')
    if (!tm) continue
    const startMinutes = Number(tm[1]) * 60 + Number(tm[2])
    const diff = startMinutes - nowMinutes
    if (diff < 0 || diff > 60) continue // 仅提醒未来 1 小时内开始的行程

    const subs = await db.collection(COLL)
      .where({ scene: 'tripStart', targetId: trip._id })
      .limit(200)
      .get()
      .catch(() => ({ data: [] }))
    // 行程集合地点：取第一个钓点名（只读查询，失败降级为空）
    let placeName = ''
    const pid = (trip.pointIds || [])[0]
    if (pid) {
      const p = await db.collection('dianpoints').doc(pid).get().then(r => r.data).catch(() => null)
      if (p) placeName = p.name || ''
    }
    for (const s of (subs.data || [])) {
      if (!s._openid) continue
      const okSend = await sendOne(TMPL.TRIP_START_TMPL_ID, s._openid, `/pages/tripDetail/tripDetail?tripId=${trip._id}`, {
        thing1: { value: thing(trip.tripName) },               // 行程名称
        time2: { value: timeStr(trip.tripDate, trip.tripTime) }, // 出发时间
        thing3: { value: thing(placeName) }                     // 集合钓点
      })
      if (okSend) sent++
      await consumeSubscription(s._id)
    }
  }
  return ok({ sent })
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action
  try {
    switch (action) {
      case 'recordSubscription': return await recordSubscription(OPENID, event)
      case 'sendTeamPointAdded': return await sendTeamPointAdded(OPENID, event)
      case 'checkTripStart': return await checkTripStart()
      default: return fail('未知操作')
    }
  } catch (err) {
    console.error(`notifyService.${action} error`, err)
    return fail(err.errMsg || err.message || '服务异常，请稍后重试')
  }
}
