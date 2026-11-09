// 全局钓点范围（scope）：唯一真相，首页列表与地图 tab 共用
// type: private=我的私有 / teams=永不空军（全部团队）/ team=某个团队 / public=发现
const SCOPE_KEY = 'dp_scope_v1'
const VALID_TYPES = ['private', 'teams', 'team', 'public']

function defaultScope() {
  return { type: 'private', teamId: '' }
}

function normalizeScope(raw) {
  if (!raw || typeof raw !== 'object') return defaultScope()
  let type = raw.type
  // 兼容旧的 mode 命名
  if (type === 'neverEmpty') type = 'teams'
  if (VALID_TYPES.indexOf(type) === -1) return defaultScope()
  if (type === 'team') {
    const teamId = raw.teamId ? String(raw.teamId) : ''
    return teamId ? { type: 'team', teamId } : defaultScope()
  }
  return { type, teamId: '' }
}

function getScope() {
  try {
    return normalizeScope(wx.getStorageSync(SCOPE_KEY))
  } catch (e) {
    return defaultScope()
  }
}

function setScope(scope) {
  const next = normalizeScope(scope)
  try {
    wx.setStorageSync(SCOPE_KEY, next)
  } catch (e) { /* 存储失败不阻塞切换，本次仍按 next 生效 */ }
  return next
}

function sameScope(a, b) {
  if (!a || !b || a.type !== b.type) return false
  return a.type === 'team' ? String(a.teamId || '') === String(b.teamId || '') : true
}

function scopeKey(scope) {
  const s = normalizeScope(scope)
  return s.type === 'team' ? `team:${s.teamId}` : s.type
}

function teamNameOf(teamId, myTeams) {
  const list = myTeams || []
  const team = list.find(t => String(t._id) === String(teamId))
  return team ? (team.teamName || '团队钓点') : '团队钓点'
}

function scopeLabel(scope, myTeams) {
  const s = normalizeScope(scope)
  if (s.type === 'private') return '我的私有钓点'
  if (s.type === 'teams') return '永不空军'
  if (s.type === 'public') return '发现'
  return teamNameOf(s.teamId, myTeams)
}

// 胶囊 / 地图回显的副标题（不含数量，数量由调用方按 groupCounts 追加）
function scopeDetail(scope, myTeams) {
  const s = normalizeScope(scope)
  if (s.type === 'private') return '仅我录入'
  if (s.type === 'teams') return '全部团队'
  if (s.type === 'public') return '公开池 · 附近 30km'
  return '本团队 · 只看这个团队'
}

// 页面标题（首页/地图共用）
function scopeTitle(scope, myTeams) {
  const s = normalizeScope(scope)
  if (s.type === 'private') return '我的私有钓点'
  if (s.type === 'teams') return '永不空军'
  if (s.type === 'public') return '发现 · 附近公共钓点'
  return `${teamNameOf(s.teamId, myTeams)} · 团队钓点`
}

// scope -> 云函数 list 的 mode/teamId 参数
function scopeToMode(scope) {
  const s = normalizeScope(scope)
  if (s.type === 'teams') return { mode: 'neverEmpty', teamId: '' }
  if (s.type === 'team') return { mode: 'team', teamId: s.teamId }
  return { mode: s.type, teamId: '' }
}

module.exports = {
  SCOPE_KEY,
  getScope,
  setScope,
  sameScope,
  scopeKey,
  scopeLabel,
  scopeDetail,
  scopeTitle,
  scopeToMode
}
