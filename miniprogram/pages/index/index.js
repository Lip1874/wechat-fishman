// 收费类型 -> 标签颜色
const FEE_CLASS_MAP = {
  '免费野钓': 'fee-green',
  '黑坑': 'fee-orange',
  '休闲收费塘': 'fee-blue',
  '禁钓': 'fee-red'
}

// 兜底默认选项（数据库无数据时使用）
const DEFAULT_WATER = ['江河','水库','河道','塘','湖泊','溪流']
const DEFAULT_FISH = ['鲫鱼','鲤鱼','草鱼','青鱼','鲢鳙','黑鱼','翘嘴','马口','罗非','鲶鱼','黄颡鱼','白条','鳜鱼','其他']

const { call, getOpenId, isLoggedIn } = require('../../utils/api')
const { ensureLogin } = require('../../utils/login')
const { weatherEmoji, warnLevelText } = require('../../utils/weather')
const { reverseGeocode } = require('../../utils/geo')
const { formatDistance } = require('../../utils/settings')
const { getScope, setScope, sameScope, scopeLabel, scopeDetail, scopeTitle, scopeToMode } = require('../../utils/scope')

// 天气缓存：相同经纬度 15 分钟内不重复请求和风接口（手动点刷新强制重新请求）
const WEATHER_CACHE_KEY = 'weatherCache'
const WEATHER_CACHE_TTL = 15 * 60 * 1000

// 筛选条件持久化 key（鱼种/河道类型/状态/收费类型，本地 storage）
const FILTER_STORAGE_KEY = 'dp_index_filter_v1'
// 手动选定位置持久化 key（用户主动「使用当前位置」时清除）
const LOCATION_CHOICE_KEY = 'dp_index_location_choice_v1'

// 完善资料引导：记录上次提示时间，7 天内不重复打扰
const PROFILE_GUIDE_KEY = 'profile_guide_last_at'
const PROFILE_GUIDE_INTERVAL = 7 * 24 * 60 * 60 * 1000

Page({
  data: {
    userLat: 39.9042,
    userLng: 116.4074,
    located: false,        // 当前生效基准是否有效（GPS 或手动地点）
    sortHint: '未定位，按最近更新排序', // 列表排序说明（标题旁小字）
    // ---- 位置入口：当前生效位置 / 手动切换 ----
    locationMode: 'gps',   // gps=当前位置 manual=手动选定地点
    locationManual: false, // 是否手动选定（true 时入口展示"手动"标记）
    locationLabel: '当前位置', // 入口展示的位置名
    gpsLocated: false,     // GPS 是否可用（不影响手动地点生效）
    gpsLat: null,
    gpsLng: null,
    chooseLocationAvailable: true, // wx.chooseLocation 是否可用（用于回退提示）
    locationPickerVisible: false,  // 位置选择弹层
    locationFallbackVisible: false, // 地图选点不可用时：从已加载钓点选择
    locationFallbackList: [],
    filteredList: [],      // 服务端筛选+分页后已加载的钓点列表
    batchMode: false,      // 是否处于批量选择模式
    selectedIds: [],       // 批量模式下已选中的钓点ID
    selectedMap: {},       // 批量模式下已选中ID映射（id->true，驱动模板选中态）
    // ---- 筛选条件（持久化到本地 storage，查询在云函数端执行）----
    feeFilterArr: ['全部','免费野钓','黑坑','休闲收费塘','禁钓'],
    feeFilter: '全部',
    waterTypeFilterArr: [{label:'全部', value:''}],
    waterTypeFilterIdx: 0,
    waterTypeValue: '',    // 河道类型筛选值（''=全部）
    waterTypeLabel: '水域类型',
    fishFilterArr: [{label:'全部', value:''}],
    fishFilterIdx: 0,
    fishValue: '',         // 鱼种筛选值（''=全部）
    fishLabel: '目标鱼种',
    statusFilterArr: ['全部','正常','作废'],
    statusFilter: '正常',   // 钓点状态筛选（默认隐藏作废，兼容旧行为）
    hiddenInvalidCount: 0, // 被"正常"状态过滤隐藏的作废钓点数（服务端统计）
    // ---- 更多筛选弹窗 + 已选筛选标签 ----
    filterOpen: false,     // 更多筛选弹窗是否打开
    activeFilterTags: [],  // 已选筛选标签（含搜索词），驱动标签展示与一键清空
    filterCount: 0,        // 非默认筛选数量（不含关键词，用于"更多筛选"角标）
    // ---- 搜索 ----
    keyword: '',           // 搜索框输入值
    searchKeyword: '',     // 实际生效的搜索词（回车/点搜索后提交）
    // ---- 分页 ----
    page: 1,
    pageSize: 10,
    total: 0,              // 服务端返回的匹配总数（头部"共 X 个"）
    hasMore: true,
    listLoading: false,    // 首页加载态
    loadingMore: false,    // 加载更多态
    loadError: '',         // 首页加载失败提示
    // 空状态文案分支
    emptyHidden: false,    // 因隐藏作废导致列表为空
    emptyNoMatch: false,   // 筛选/搜索无匹配
    emptyNoData: false,    // 暂无任何钓点
    // 模式与团队
    mode: 'private',      // 由全局 scope 派生：private / neverEmpty / team / public（仅用于云函数取数）
    teamId: '',           // 当前团队ID（scope.type=team 时有效）
    teamIds: [],          // 我加入的全部团队ID（永不空军分组聚合用）
    myTeams: [],          // 我的团队列表
    currentTitle: '我的私有钓点',
    // ---- 全局范围（唯一真相 dp_scope_v1，首页与地图 tab 共用）----
    scopeType: 'private', // private / teams / team / public
    scopeTeamId: '',
    scopeLabel: '我的私有钓点',
    scopeDetail: '仅我录入',
    scopeSub: '仅我录入',
    scopeOptions: [],     // 范围选择弹层选项
    scopeSheetVisible: false,
    emptyNoTeam: false,   // 永不空军分组：未加入任何团队时空状态
    // 首页当前位置实况天气
    weather: null,               // 天气数据（icon/text/temp/...）
    weatherAddr: '',             // 逆地址解析出的具体地址（如「北京市朝阳区太阳宫乡太阳宫中路」）
    weatherStatus: 'loading',    // loading=加载中 ok=正常 denied=定位被拒 error=接口异常
    weatherError: '',            // 接口异常时的具体原因（便于排查）
    weatherCollapsed: true,      // 天气卡片默认收起（点击展开查看详情），支持一键切换
    // ---- 视图模式：地图 / 列表（默认打开地图视图） ----
    viewMode: 'list',            // 首页固定列表视图（地图已独立为底部 tab 页），保留字段供旧逻辑短路
    // ---- 地图视图数据 ----
    mapCenterLat: 39.9042,       // 地图中心（默认北京，定位成功后更新为当前位置）
    mapCenterLng: 116.4074,
    mapScale: 12,                // 地图缩放级别
    mapMarkers: [],              // <map> 组件标点数组
    mapIncludePoints: [],        // 地图自适应视野（包含当前分组全部标点）
    allPoints: [],               // 当前分组全量钓点（含筛选条件，供标点/视野过滤）
    mapLoading: false,           // 地图标点加载态
    selectedMarker: null,        // 地图选中的钓点（浮窗卡片数据）
    weatherTarget: '',           // 天气定位对象：''=当前位置 'point'=地图选中的钓点
    weatherPointName: '',        // 选中钓点名称（天气卡片归属展示）
    nearbyList: [],              // 地图视野内钓点简易列表（就近排序）
    nearbyCollapsed: false,      // 视野内钓点列表折叠态
    groupCounts: { private: 0, neverEmpty: 0, public: 0 }, // 分组钓点总数（私有/永不空军/发现角标）
    locating: false,              // 定位按钮 loading 态
    // ---- AI 快速建议（首页天气卡片下方）----
    quickAdvice: '',              // AI 返回的一句话建议
    quickAdviceLoading: false,
    // ---- 首次进入：完善头像昵称引导 ----
    showProfileGuide: false
  },

  // 天气缓存：同经纬度 15 分钟内直接读缓存，不重复请求（含逆地址解析结果 addr）
  readWeatherCache(lat, lng) {
    try {
      const cache = wx.getStorageSync(WEATHER_CACHE_KEY)
      if (!cache || !cache.weather) return null
      if (cache.lat !== lat || cache.lng !== lng) return null
      if (Date.now() - cache.time > WEATHER_CACHE_TTL) return null
      return cache
    } catch (e) {
      return null
    }
  },

  // 写天气缓存（addr 为可选的具体地址，随天气一同缓存）
  writeWeatherCache(lat, lng, weather, addr) {
    try {
      wx.setStorageSync(WEATHER_CACHE_KEY, { lat, lng, time: Date.now(), weather, addr: addr || '' })
    } catch (e) { /* 忽略存储失败 */ }
  },

  onLoad(options) {
    try {
      this.windowWidth = (wx.getWindowInfo ? wx.getWindowInfo().windowWidth : wx.getSystemInfoSync().windowWidth) || 375
    } catch (e) {
      this.windowWidth = 375
    }
    // 通过团队邀请卡片进入：?joinTeam=团队ID
    if (options.joinTeam) this.pendingJoinTeam = options.joinTeam
    // 旧分享链接兼容：?teamId / ?neverEmpty 一次性写入全局 scope，之后不再反复覆盖用户选择
    if (options.teamId) this.pendingScope = { type: 'team', teamId: String(options.teamId) }
    else if (options.neverEmpty) this.pendingScope = { type: 'teams', teamId: '' }
    // 恢复上次保存的筛选条件（鱼种/河道类型/状态/收费）
    this.restoreFilters()
    this.refreshFilterTags()
    // 恢复上次手动选定的位置（重进小程序继续生效；只有点「使用当前位置」才清除）
    this.restoreLocationChoice()
    this.setData({ chooseLocationAvailable: typeof wx.chooseLocation === 'function' })
    // 分页请求序号与并发标记：用于丢弃过期响应、防止重复请求
    this._listReqId = 0
    this._pendingList = 0
  },

  // 每次页面显示时刷新（首次进入、从新增/编辑/详情/团队页返回都会重新拉取）
  async onShow() {
    this.initOptions()
    // 每次显示先读取全局范围（地图 tab / 团队详情可能已改过），再由 loadMyTeams 统一刷新
    this.applyScopeData(getScope())
    // 手动选点生效时：getUserLocation 仅探测 GPS 可用性（用于「使用当前位置」选项），不覆盖基准
    this.getUserLocation()
    if (this.data.locationMode === 'manual' && this.data.located && this.data.weatherTarget !== 'point') {
      // 天气与逆地址跟随手动选点（命中 15 分钟缓存则不重复请求）
      this.fetchWeather(this.data.userLat, this.data.userLng)
      this.loadWeatherAddr(this.data.userLat, this.data.userLng)
    }
    await this.migratePrivate()
    this.loadMyTeams()
    this.checkProfileGuide()
    // 加载 AI 快速建议（静默失败，不阻塞主流程）
    // 配额保护：quickAdvice 会消耗 AI 配额，30 分钟内只拉一次，避免每次 onShow 扣费
    const nowTs = Date.now()
    if (!this._lastQuickAdviceAt || nowTs - this._lastQuickAdviceAt > 30 * 60 * 1000) {
      this._lastQuickAdviceAt = nowTs
      this.loadQuickAdvice()
    }
  },

  // AI 快速建议（一句话）：失败静默，不阻塞首页展示
  loadQuickAdvice() {
    this.setData({ quickAdviceLoading: true })
    const { userLat, userLng } = this.data
    if (!userLat) {
      this.setData({ quickAdviceLoading: false })
      return
    }
    // 云函数直接读 event.location，不能再包一层 data
    call('aiAnalysisService', {
      action: 'quickAdvice',
      location: { latitude: userLat, longitude: userLng }
    }).then(res => {
      // 后端返回 { code: 0, oneLiner, emoji }
      const text = (res && (res.oneLiner || res.text || res.summary || res.advice)) || ''
      const emoji = (res && res.emoji) || '🎣'
      const trimmed = text.length > 50 ? text.slice(0, 50) + '...' : text
      this.setData({ quickAdvice: trimmed, quickAdviceEmoji: emoji, quickAdviceLoading: false })
    }).catch(() => {
      this.setData({ quickAdvice: '', quickAdviceLoading: false })
    })
  },

  // 游客模式引导：首页/地图页无需登录即可浏览全部钓点（微信审核要求）。
  // 此处仅静默预热 openid 缓存（loginService 自动建档 user），
  // 不弹任何授权窗，正式登录校验在【新增标点】【我的】等入口触发。
  // 首次进入：引导完善头像昵称（团队里靠昵称互相辨认，钓点也要显示录入人）
  // 仅首次 / 距上次「稍后再说」超过 7 天提示，避免每次 onShow 反复打断
  checkProfileGuide() {
    if (this.data.showProfileGuide) return
    const app = getApp()
    const cached = app && app.globalData && app.globalData.userProfile
    if (cached && cached.nickName && String(cached.nickName).trim()) {
      try { wx.removeStorageSync(PROFILE_GUIDE_KEY) } catch (e) { /* 忽略 */ }
      return
    }
    let last = 0
    try { last = wx.getStorageSync(PROFILE_GUIDE_KEY) || 0 } catch (e) { last = 0 }
    if (last && Date.now() - last < PROFILE_GUIDE_INTERVAL) return
    isLoggedIn().then(ok => {
      if (ok || this.data.showProfileGuide) return
      // 延迟弹出：等首屏列表/天气渲染完，避免抢动画和首次点击
      setTimeout(() => {
        if (!this.data.showProfileGuide) this.setData({ showProfileGuide: true })
      }, 800)
    }).catch(() => { /* 静默失败，不阻塞首页 */ })
  },

  // 去设置头像昵称
  onGuideGo() {
    this.markProfileGuideShown()
    wx.navigateTo({ url: '/pages/profile/profile' })
  },

  // 稍后再说：7 天内不再提示
  onGuideLater() {
    this.markProfileGuideShown()
  },

  markProfileGuideShown() {
    this.setData({ showProfileGuide: false })
    try { wx.setStorageSync(PROFILE_GUIDE_KEY, Date.now()) } catch (e) { /* 忽略 */ }
  },

  // 旧 fishing_point 数据迁移到 dianpoints（私有，幂等，无数据时秒回）
  // 顺带执行 repairOpenid：修复历史缺失 _openid 的私有钓点（幂等）
  // 迁移/修复完成后由 loadMyTeams 统一 reload，避免首页重复请求
  migratePrivate() {
    return call('dianpointService', { action: 'migratePrivate' })
      .then(() => call('dianpointService', { action: 'repairOpenid' }))
      .catch(() => {})
  },

  // 加载我的团队（创建的+加入的），并处理邀请/旧链接兼容/失效团队范围回退
  async loadMyTeams() {
    try {
      const res = await call('teamService', { action: 'getMyTeams' })
      const myTeams = res.teams || []
      const teamIds = myTeams.map(t => t._id)
      this.setData({ myTeams, teamIds })

      // 优先处理：通过邀请卡片加入团队
      if (this.pendingJoinTeam) {
        const joinTeamId = this.pendingJoinTeam
        this.pendingJoinTeam = null
        this.pendingScope = null
        this.joinTeamById(joinTeamId)
        return
      }

      // 旧链接 ?teamId / ?neverEmpty：只在此次进入时写入一次 scope
      if (this.pendingScope) {
        const requested = this.pendingScope
        this.pendingScope = null
        let next = requested
        if (requested.type === 'team' && teamIds.indexOf(requested.teamId) === -1) {
          next = teamIds.length ? { type: 'teams', teamId: '' } : { type: 'private', teamId: '' }
        }
        const applied = setScope(next)
        this.applyScopeData(applied, myTeams)
        this.reloadData()
        return
      }

      // 已保存的具体团队若已不在我的团队中（被移出/解散），回退到永不空军或私有
      const stored = getScope()
      if (stored.type === 'team' && teamIds.indexOf(stored.teamId) === -1) {
        const next = teamIds.length ? { type: 'teams', teamId: '' } : { type: 'private', teamId: '' }
        const applied = setScope(next)
        this.applyScopeData(applied, myTeams)
        this.reloadData()
        return
      }

      // 团队信息就绪后统一刷新：列表 + 地图标点 + 分组总数
      this.applyScopeData(stored, myTeams)
      this.reloadData()
    } catch (err) {
      console.error('加载团队失败', err)
      // 团队接口失败时仍按已保存的 scope 渲染，旧链接的一次性写入也尽量生效
      if (this.pendingScope) {
        const applied = setScope(this.pendingScope)
        this.pendingScope = null
        this.applyScopeData(applied)
      }
      this.reloadData()
    }
  },

  // 通过分享卡片加入团队
  joinTeamById(teamId) {
    wx.showLoading({ title: '正在加入团队' })
    call('teamService', { action: 'joinTeam', teamId })
      .then(res => {
        wx.hideLoading()
        wx.showToast({ title: res.alreadyJoined ? '你已在团队中' : `已加入「${res.teamName}」` })
        // 加入后落到「永不空军 · 全部团队」，并由 loadMyTeams 统一刷新
        const applied = setScope({ type: 'teams', teamId: '' })
        this.applyScopeData(applied)
        this.loadMyTeams()
      })
      .catch(() => {
        wx.hideLoading()
        wx.showModal({ title: '提示', content: '无权限访问该团队', showCancel: false, success: () => {} })
      })
  },

  // ---- 全局范围：写入 + 回显 + 按需重载 ----
  getCurrentScope() {
    return this.data.scopeType === 'team'
      ? { type: 'team', teamId: this.data.scopeTeamId }
      : { type: this.data.scopeType, teamId: '' }
  },

  // 把 scope 派生为云函数 mode/teamId，并刷新胶囊文案（不触发请求）
  applyScopeData(scope, myTeams) {
    const mapped = scopeToMode(scope)
    this.setData({
      mode: mapped.mode,
      teamId: mapped.teamId,
      scopeType: scope.type,
      scopeTeamId: scope.teamId || ''
    })
    this.refreshScopeView(myTeams)
  },

  // 刷新范围胶囊/标题/副标题（数量取 groupCounts，团队项不带数字）
  refreshScopeView(myTeams, counts) {
    const scope = this.getCurrentScope()
    const teams = myTeams || this.data.myTeams
    const c = counts || this.data.groupCounts
    let sub = scopeDetail(scope, teams)
    if (scope.type !== 'team' && this._groupCountsLoaded) {
      const key = scope.type === 'teams' ? 'neverEmpty' : scope.type
      sub += ` · ${c[key] || 0} 个钓点`
    }
    this.setData({
      scopeLabel: scopeLabel(scope, teams),
      scopeDetail: scopeDetail(scope, teams),
      scopeSub: sub,
      currentTitle: scopeTitle(scope, teams)
    })
  },

  // 切换范围：写唯一 storage，变了才重载；保留筛选与搜索，列表回顶部
  applyScope(scope) {
    const applied = setScope(scope)
    const changed = !sameScope(applied, this.getCurrentScope())
    this.applyScopeData(applied)
    this.setData({ scopeSheetVisible: false })
    if (changed) {
      this.reloadData()
      wx.pageScrollTo({ scrollTop: 0, duration: 0 })
    }
  },

  // 打开范围选择弹层：多团队时才列出具体团队，单团队只留「全部团队」
  openScopeSheet() {
    const { myTeams, groupCounts } = this.data
    const current = this.getCurrentScope()
    const counts = this._groupCountsLoaded ? groupCounts : null
    const options = [
      {
        key: 'private', type: 'private', teamId: '', title: '我的私有钓点',
        countText: counts ? String(counts.private || 0) : '',
        sub: '我录入、未归属团队的钓点'
      },
      {
        key: 'teams', type: 'teams', teamId: '', title: '永不空军 · 全部团队',
        countText: counts ? String(counts.neverEmpty || 0) : '',
        sub: myTeams.length ? `聚合 ${myTeams.map(t => t.teamName || '团队').join('、')}` : '我加入的全部团队'
      }
    ]
    if (myTeams.length > 1) {
      myTeams.forEach(t => {
        options.push({
          key: `team:${t._id}`, type: 'team', teamId: t._id, subRow: true,
          title: t.teamName || '团队钓点', countText: '',
          sub: '团队 · 只看这个团队的钓点'
        })
      })
    }
    options.push({
      key: 'public', type: 'public', teamId: '', title: '发现 · 公开钓点',
      countText: counts ? String(counts.public || 0) : '',
      sub: '附近 30km 内钓友共享的公开池'
    })
    options.forEach(o => { o.active = sameScope({ type: o.type, teamId: o.teamId }, current) })
    this.setData({ scopeOptions: options, scopeSheetVisible: true })
  },

  closeScopeSheet() {
    this.setData({ scopeSheetVisible: false })
  },

  onScopeOptionTap(e) {
    const key = e.currentTarget.dataset.key
    const option = this.data.scopeOptions.find(o => o.key === key)
    if (!option) return
    this.applyScope({ type: option.type, teamId: option.teamId || '' })
  },

  // 跳转团队管理页（tabBar 页面需用 switchTab）
  goTeamList() {
    wx.switchTab({ url: '/pages/teamList/teamList' })
  },

  // 加载筛选选项（水域/鱼种，来自 point_option 集合，只读「自己名下的」字典项；dictType 区分，兼容旧 category 字段）
  async initOptions() {
    const db = wx.cloud.database()
    let water = [], fish = []
    try {
      const openid = await getOpenId()
      const res = await db.collection('point_option')
        .where({ _openid: openid })
        .orderBy('sort','asc')
        .limit(100)
        .get()
      res.data.forEach(i => {
        const type = i.dictType || (i.category === 'waterType' ? 'river_type' : i.category === 'fish' ? 'fish_type' : '')
        const label = i.label || i.value || ''
        const value = i.value || label
        if (!label) return
        if (type === 'river_type') water.push({ label, value })
        else if (type === 'fish_type') fish.push({ label, value })
      })
    } catch (err) {
      console.error('读取筛选选项失败', err)
    }
    // 名下无个人数据时使用默认兜底（在「我的-基础数据」首次打开会自动生成个人标准选项）
    if (!water.length) water = DEFAULT_WATER.map(v => ({ label: v, value: v }))
    if (!fish.length) fish = DEFAULT_FISH.map(v => ({ label: v, value: v }))
    this.setData({
      waterTypeFilterArr: [{ label: '全部', value: '' }, ...water],
      fishFilterArr: [{ label: '全部', value: '' }, ...fish]
    })
    // 选项加载完成后回填持久化的筛选值（值已不存在则回退到"全部"）
    this.syncFilterIdx()
    this.refreshFilterTags()
  },

  // 获取当前定位（成功后同时刷新距离、地图中心与首页天气）
  // 沿用既有 getLocation 授权流程：不额外弹窗，失败时静默回退（列表按最近更新排序）
  getUserLocation() {
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        const gpsLat = Number(res.latitude)
        const gpsLng = Number(res.longitude)
        this.setData({ gpsLocated: true, gpsLat, gpsLng })
        // 手动选点期间：只记录 GPS 可用性，不覆盖手动基准
        if (this.data.locationMode === 'manual') return
        // GPS 基准且坐标未变：只同步坐标，避免每次 onShow 重复拉列表/天气
        const same = this.data.located &&
          Math.abs(this.data.userLat - gpsLat) < 1e-6 &&
          Math.abs(this.data.userLng - gpsLng) < 1e-6
        if (same) {
          this.setData({ userLat: gpsLat, userLng: gpsLng })
          return
        }
        this.applyLocationBase(gpsLat, gpsLng, { mode: 'gps', label: '当前位置', manual: false })
      },
      fail: () => {
        this.setData({ gpsLocated: false })
        // 手动选点生效时，GPS 失败不影响当前基准/天气/排序
        if (this.data.locationMode === 'manual') return
        // 定位被拒绝/失败：不打断业务，列表回退「最近更新」排序，仅天气卡片降级提示
        const wasLocated = this.data.located
        this.setData({
          located: false,
          locationMode: 'gps',
          locationManual: false,
          locationLabel: '当前位置',
          sortHint: '未定位，按最近更新排序',
          weatherStatus: 'denied'
        })
        this.refreshDistances()
        // 若之前已按距离排过序，重新拉取恢复「最近更新」排序
        if (wasLocated) this.loadPoints(true)
      }
    })
  },

  // ---- 位置入口：恢复 / 持久化 / 清除手动选点 ----
  restoreLocationChoice() {
    try {
      const saved = wx.getStorageSync(LOCATION_CHOICE_KEY)
      if (!saved) return false
      const lat = Number(saved.latitude)
      const lng = Number(saved.longitude)
      if (!isFinite(lat) || !isFinite(lng)) return false
      const label = saved.name || saved.address || '已选地点'
      this.setData({
        userLat: lat,
        userLng: lng,
        located: true,
        locationMode: 'manual',
        locationManual: true,
        locationLabel: label,
        sortHint: '已按所选位置由近到远',
        mapCenterLat: lat,
        mapCenterLng: lng,
        weatherAddr: label
      })
      return true
    } catch (e) {
      return false
    }
  },

  persistLocationChoice(loc) {
    try {
      wx.setStorageSync(LOCATION_CHOICE_KEY, {
        name: loc.name || '',
        address: loc.address || '',
        latitude: Number(loc.latitude),
        longitude: Number(loc.longitude),
        time: Date.now()
      })
    } catch (e) { /* 忽略存储失败 */ }
  },

  clearLocationChoice() {
    try { wx.removeStorageSync(LOCATION_CHOICE_KEY) } catch (e) { /* 忽略 */ }
  },

  // 统一应用位置基准：列表距离/排序、卡片距离、地图中心、天气、AI 建议一起切换
  applyLocationBase(latitude, longitude, opts) {
    const lat = Number(latitude)
    const lng = Number(longitude)
    if (!isFinite(lat) || !isFinite(lng)) return false
    const manual = opts && opts.mode === 'manual'
    const label = (opts && opts.label) || (manual ? '已选地点' : '当前位置')
    // 旧基准下的距离先清空，避免新列表返回前短暂显示错误距离
    const cleared = (this.data.filteredList || []).map(it => ({
      ...it,
      distanceKm: undefined,
      distance: '',
      distanceNum: Infinity,
      distNear: false,
      distFar: false
    }))
    this.setData({
      userLat: lat,
      userLng: lng,
      located: true,
      locationMode: manual ? 'manual' : 'gps',
      locationManual: manual,
      locationLabel: label,
      sortHint: manual ? '已按所选位置由近到远' : '已按距离由近到远',
      mapCenterLat: lat,
      mapCenterLng: lng,
      filteredList: cleared,
      locationPickerVisible: false,
      locationFallbackVisible: false,
      weatherAddr: manual ? label : ''
    })
    this.refreshDistances()
    this.loadPoints(true)
    if (this.data.viewMode === 'map') this.loadMapPoints(true)
    this.fetchWeather(lat, lng)
    this.loadWeatherAddr(lat, lng)
    if (opts && opts.reloadAdvice) {
      this._lastQuickAdviceAt = Date.now()
      this.loadQuickAdvice()
    }
    return true
  },

  // 手动选点生效：写入 storage + 全量联动
  applyManualLocation(loc) {
    const lat = Number(loc && loc.latitude)
    const lng = Number(loc && loc.longitude)
    if (!isFinite(lat) || !isFinite(lng)) return
    this.persistLocationChoice(loc)
    this.applyLocationBase(lat, lng, {
      mode: 'manual',
      label: loc.name || loc.address || '已选地点',
      manual: true,
      reloadAdvice: true
    })
  },

  // ---- 位置入口交互 ----
  openLocationPicker() {
    this.setData({ locationPickerVisible: true, locationFallbackVisible: false })
  },

  closeLocationPicker() {
    this.setData({ locationPickerVisible: false })
  },

  closeLocationFallback() {
    this.setData({ locationFallbackVisible: false })
  },

  // 阻止点击弹层内容冒泡到遮罩
  noop() {},

  // 弹层「使用当前位置」：明确用户主动操作，成功后才清除手动选点
  onUseCurrentLocation() {
    this.closeLocationPicker()
    const apply = (lat, lng) => {
      this.clearLocationChoice()
      this.setData({ gpsLocated: true, gpsLat: Number(lat), gpsLng: Number(lng) })
      this.applyLocationBase(lat, lng, { mode: 'gps', label: '当前位置', manual: false, reloadAdvice: true })
    }
    if (this.data.gpsLocated && isFinite(Number(this.data.gpsLat)) && isFinite(Number(this.data.gpsLng))) {
      apply(this.data.gpsLat, this.data.gpsLng)
      return
    }
    wx.getLocation({
      type: 'gcj02',
      success: (res) => apply(res.latitude, res.longitude),
      fail: () => {
        this.setData({ gpsLocated: false })
        // 不弹错误 toast；用说明弹窗告知「当前位置」暂不可用，手动选点仍可用
        wx.showModal({
          title: '当前位置不可用',
          content: '定位权限未开启或定位失败。你仍可通过「选择其他地点」手动指定位置。',
          showCancel: false,
          confirmText: '知道了'
        })
      }
    })
  },

  // 弹层「选择其他地点」：优先 wx.chooseLocation（地图点选 + 地名搜索）
  onChooseOtherLocation() {
    this.setData({ locationPickerVisible: false })
    if (typeof wx.chooseLocation !== 'function') {
      wx.showModal({
        title: '地图选点不可用',
        content: '当前微信版本不支持地图选点，可从已加载的钓点中选择位置。',
        confirmText: '去选择',
        cancelText: '取消',
        success: (r) => { if (r.confirm) this.openLocationFallback() }
      })
      return
    }
    wx.chooseLocation({
      success: (res) => {
        // 部分版本用户取消也走 success 且无有效坐标：静默忽略，不提示
        const lat = Number(res && res.latitude)
        const lng = Number(res && res.longitude)
        if (!isFinite(lat) || !isFinite(lng) || (!res.name && !res.address)) return
        this.applyManualLocation({
          name: res.name || res.address,
          address: res.address || '',
          latitude: lat,
          longitude: lng
        })
      },
      fail: (err) => {
        const msg = (err && err.errMsg) || ''
        // 用户取消：不弹任何 toast / 弹窗
        if (/cancel/i.test(msg)) return
        // 权限类失败：引导去设置，同时提供钓点回退
        if (/auth|authorize|deny|permission/i.test(msg)) {
          wx.showModal({
            title: '无法打开地图选点',
            content: '需要位置权限才能在地图选点。可前往设置开启，或从已加载的钓点中选择。',
            confirmText: '去设置',
            cancelText: '从钓点选',
            success: (r) => {
              if (r.confirm) wx.openSetting()
              else this.openLocationFallback()
            }
          })
          return
        }
        // 其他接口错误：给出可用回退，不让入口点了没反应
        wx.showModal({
          title: '地点选择失败',
          content: '地图选点暂不可用，可从已加载的钓点中选择位置。',
          confirmText: '去选择',
          cancelText: '取消',
          success: (r) => { if (r.confirm) this.openLocationFallback() }
        })
      }
    })
  },

  // 地图选点不可用时的回退：从已加载的钓点中选择一个作为基准
  openLocationFallback() {
    const list = (this.data.filteredList || []).filter(p =>
      isFinite(Number(p.latitude)) && isFinite(Number(p.longitude))
    )
    if (!list.length) {
      wx.showToast({ title: '暂无可选钓点，请稍后重试', icon: 'none' })
      return
    }
    this.setData({
      locationPickerVisible: false,
      locationFallbackVisible: true,
      locationFallbackList: list.slice(0, 20)
    })
  },

  onPickFallbackPoint(e) {
    const idx = e.currentTarget.dataset.index
    const p = this.data.locationFallbackList[idx]
    if (!p) return
    this.applyManualLocation({
      name: p.name || '已选钓点',
      address: p.address || '',
      latitude: p.latitude,
      longitude: p.longitude
    })
  },

  // 获取当前位置实况天气（失败仅降级卡片，绝不影响其他业务）
  // force=true 时跳过缓存强制重新请求（点刷新按钮）
  fetchWeather(lat, lng, force) {
    if (!lat || !lng) return
    const rLat = Number(lat.toFixed(4))
    const rLng = Number(lng.toFixed(4))
    if (!force) {
      const cached = this.readWeatherCache(rLat, rLng)
      if (cached) {
        this.setData({ weather: cached.weather, weatherAddr: cached.addr || '', weatherStatus: 'ok', weatherError: '' })
        return
      }
    }
    this.setData({ weatherStatus: 'loading', weatherError: '' })
    call('getWeather', { lat, lon: lng, type: 'now' })
      .then(res => {
        if (!res.weather) throw new Error('无天气数据')
        const w = res.weather
        // 预警等级文案（供预警条展示）；预警文字精简：如「蓝色·大风」「黄色·暴雨」
        const warning = (w.warning || []).map(item => {
          const levelText = warnLevelText(item.color)
          const level = String(levelText || '').replace(/^\S+\s*/, '') // 去掉 emoji 前缀，如「蓝色」
          return {
            ...item,
            levelText,
            brief: `${level}${item.eventName ? '·' + item.eventName : ''}`,
            headShort: String(item.headline || '').slice(0, 22)
          }
        })
        // 24小时逐时：天气图标 emoji + 降雨概率颜色分级（0-30浅灰 / 30-60浅蓝 / 60-100深蓝）
        const hourly = (w.hourly || []).map(h => ({
          ...h,
          emoji: weatherEmoji(h.icon),
          probClass: h.prob == null ? '' : (h.prob <= 30 ? 'prob-low' : (h.prob <= 60 ? 'prob-mid' : 'prob-high'))
        }))
        const weather = Object.assign({}, w, {
          emoji: weatherEmoji(w.icon),
          hourly,
          warning,
          hasWarn: warning.length > 0
        })
        this.setData({ weather, weatherStatus: 'ok', weatherError: '' })
        this.writeWeatherCache(rLat, rLng, weather, this.data.weatherAddr)
      })
      .catch(err => {
        console.error('获取天气失败', err)
        this.setData({
          weatherStatus: 'error',
          weatherError: (err && err.message) || '天气服务暂时不可用'
        })
      })
  },

  // 手动刷新天气：天气跟随地图钓点时刷新该钓点天气；手动选点则刷新所选位置；
  // 否则重新定位后强制刷新当前位置天气
  onRefreshWeather() {
    if (this.data.weatherTarget === 'point' && this.data.selectedMarker) {
      this.fetchPointWeather(this.data.selectedMarker)
      return
    }
    if (this.data.locationMode === 'manual' && this.data.located) {
      this.fetchWeather(this.data.userLat, this.data.userLng, true)
      this.loadWeatherAddr(this.data.userLat, this.data.userLng, true)
      return
    }
    this.setData({ weatherStatus: 'loading', weatherError: '' })
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        this.fetchWeather(res.latitude, res.longitude, true)
        this.loadWeatherAddr(res.latitude, res.longitude, true)
      },
      fail: () => {
        wx.showModal({
          title: '需要定位权限',
          content: '获取当前位置天气需要定位权限，是否前往设置开启？',
          confirmText: '去设置',
          success: (r) => {
            if (r.confirm) wx.openSetting()
            else this.setData({ weatherStatus: 'denied' })
          }
        })
      }
    })
  },

  // 逆地址解析当前位置 -> 具体地址（腾讯地图 WebService，地址随天气缓存同 TTL 15 分钟）
  // 地址仅用于展示天气所属位置，失败静默降级（回退到和风反查的区县名或"当前位置"）
  loadWeatherAddr(lat, lng, force) {
    if (!lat || !lng) return
    const rLat = Number(lat.toFixed(4))
    const rLng = Number(lng.toFixed(4))
    if (!force) {
      const cached = this.readWeatherCache(rLat, rLng)
      if (cached && cached.addr) {
        this.setData({ weatherAddr: cached.addr })
        return
      }
    }
    reverseGeocode(lat, lng)
      .then(addr => {
        if (!addr) return
        this.setData({ weatherAddr: addr })
        // 天气缓存已存在时同步补充地址，避免下次进页面重复解析
        const cached = this.readWeatherCache(rLat, rLng)
        if (cached && cached.weather) this.writeWeatherCache(rLat, rLng, cached.weather, addr)
      })
      .catch(() => { /* 解析失败不阻塞天气展示 */ })
  },

  // 折叠/展开天气卡片：默认收起以保证钓点列表可见，点击头部切换
  onWeatherToggle() {
    this.setData({ weatherCollapsed: !this.data.weatherCollapsed })
  },

  // 点击预警条：展示预警详情
  onWarnTap(e) {
    const idx = e.currentTarget.dataset.index
    const warn = this.data.weather && this.data.weather.warning && this.data.weather.warning[idx]
    if (!warn) return
    wx.showModal({
      title: `${warn.levelText || ''}预警`,
      content: warn.description || warn.headline || '暂无详情',
      showCancel: false,
      confirmText: '知道了'
    })
  },

  // ---- 分页加载钓点（筛选/搜索/分页全部在云函数 dianpointService.list 中执行）----
  // reset=true 重新拉第一页；reset=false 追加下一页（滚动到底触发）
  loadPoints(reset = true) {
    // 加载更多仅在无并发请求时允许；重新加载永远允许（可覆盖进行中的旧请求）
    if (!reset && (this._pendingList > 0 || !this.data.hasMore)) return
    const { mode, teamId, teamIds, pageSize, searchKeyword, feeFilter, waterTypeValue, fishValue, statusFilter } = this.data
    // 永不空军分组：未加入任何团队时直接展示空状态（无需请求服务端）
    if (mode === 'neverEmpty' && !teamIds.length) {
      this.setData({
        filteredList: [],
        total: 0,
        page: 1,
        hasMore: false,
        hiddenInvalidCount: 0,
        listLoading: false,
        loadingMore: false,
        emptyHidden: false,
        emptyNoTeam: true,
        emptyNoMatch: false,
        emptyNoData: false
      })
      return
    }
    const nextPage = reset ? 1 : this.data.page + 1
    const reqId = ++this._listReqId // 新请求会使旧的 in-flight 请求结果作废（防串页）
    this._pendingList++
    this.setData(reset
      ? { listLoading: true, loadError: '' }
      : { loadingMore: true })

    const payload = {
      action: 'list',
      mode,
      page: nextPage,
      pageSize,
      keyword: searchKeyword,
      fee: feeFilter && feeFilter !== '全部' ? feeFilter : '',
      waterType: waterTypeValue,
      fish: fishValue,
      status: statusFilter
    }
    if (mode === 'neverEmpty') payload.teamIds = teamIds
    else if (mode === 'public') {
      // 发现分组：公开池只读；有定位时服务端按距离过滤（30km）+ 就近排序
      payload.nearby = true
      payload.radiusKm = 30
    }
    else payload.teamId = teamId
    // 私有 / 永不空军 / 发现统一：拿到真实定位才传坐标，由云函数按距离升序排全量后再分页；
    // 未定位时不传坐标，云函数回退 createTime 倒序（最近更新优先）
    if (this.data.located && this.data.userLat && this.data.userLng) {
      payload.latitude = this.data.userLat
      payload.longitude = this.data.userLng
    }
    call('dianpointService', payload)
      .then(res => {
        if (reqId !== this._listReqId) return // 已有更新的请求，丢弃本次过期结果
        const list = (res.list || []).map(item => this.normalizeItem(item))
        const filteredList = reset ? list : this.data.filteredList.concat(list)
        const hiddenInvalidCount = res.hiddenInvalidCount || 0
        const isHiddenEmpty = filteredList.length === 0 && hiddenInvalidCount > 0 && statusFilter === '正常'
        this.setData({
          filteredList,
          total: res.total || 0,
          page: res.page || nextPage,
          hasMore: !!res.hasMore,
          hiddenInvalidCount,
          listLoading: false,
          loadingMore: false,
          loadError: '',
          // 空状态文案分支：隐藏作废 / 未加入团队 / 筛选无匹配 / 暂无数据
          emptyHidden: isHiddenEmpty,
          emptyNoTeam: false,
          emptyNoMatch: filteredList.length === 0 && !isHiddenEmpty && this.hasActiveFilter(),
          emptyNoData: filteredList.length === 0 && !isHiddenEmpty && !this.hasActiveFilter()
        })
        // 距离展示复用服务端 distanceKm（与排序同一次计算）；未定位时不展示距离
        this.refreshDistances()
      })
      .catch(err => {
        if (reqId !== this._listReqId) return
        console.error('读取钓点失败', err)
        this.setData({
          listLoading: false,
          loadingMore: false,
          loadError: reset ? (err.message || '加载失败，请稍后重试') : ''
        })
        if (!reset) wx.showToast({ title: '加载更多失败，请重试', icon: 'none' })
      })
      .then(() => {
        // 无论成功失败都释放并发标记（等价 finally）
        this._pendingList = Math.max(0, this._pendingList - 1)
      })
  },

  // 列表项数据归一化（字段兼容 + 展示用派生字段）
  normalizeItem(item) {
    const fish = item.fish || []
    return {
      ...item,
      // 兼容历史数据：status 缺省视为正常
      invalid: item.status === '作废',
      // 近期有人上鱼（服务端按最近7天鱼获记录标记）
      recentCatch: !!item.recentCatch,
      fishPreview: fish.slice(0, 3),
      fishMore: fish.length > 3 ? fish.length - 3 : 0,
      cover: (item.images && item.images.length) ? item.images[0] : '',
      feeClass: FEE_CLASS_MAP[item.feeType] || 'tag-gray',
      creatorShort: item.creatorName || (item.createOpenid ? item.createOpenid.slice(-6) : ''),
      // 发现分组：服务端已按球面距离返回 distanceKm，直接格式化展示
      distance: typeof item.distanceKm === 'number'
        ? (item.distanceKm < 1 ? Math.round(item.distanceKm * 1000) + 'm' : item.distanceKm.toFixed(1) + 'km')
        : '',
      distanceNum: typeof item.distanceKm === 'number' ? item.distanceKm : Infinity
    }
  },

  // 计算两点距离（km）
  calcDistance(lat1, lng1, lat2, lng2) {
    const R = 6371
    const rad = d => d * Math.PI / 180
    const dLat = rad(lat2 - lat1)
    const dLng = rad(lng2 - lng1)
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  },

  // 距离展示：优先用服务端 distanceKm（与排序同一次计算），未定位时不展示任何距离
  refreshDistances() {
    const { located, userLat, userLng, filteredList } = this.data
    if (!filteredList.length) return
    const list = filteredList.map(item => {
      let distance = ''
      let distanceNum = Infinity
      if (located) {
        if (typeof item.distanceKm === 'number') {
          // 排序用的就是服务端这个 distanceKm，展示同源，避免「显示近却排在后面」
          distanceNum = item.distanceKm
          distance = formatDistance(distanceNum)
        } else if (item.latitude && item.longitude) {
          // 兜底：服务端未返回距离（如历史缓存数据）时本地补算
          distanceNum = this.calcDistance(userLat, userLng, Number(item.latitude), Number(item.longitude))
          distance = formatDistance(distanceNum)
        }
      }
      const valid = isFinite(distanceNum)
      // 距离 ≤20km 高亮强调（近距离优先展示）；>50km 置灰弱化
      return { ...item, distance, distanceNum, distNear: valid && distanceNum <= 20, distFar: valid && distanceNum > 50 }
    })
    this.setData({ filteredList: list })
  },

  // 当前是否有筛选/搜索条件（驱动空状态文案）
  hasActiveFilter() {
    const { searchKeyword, feeFilter, waterTypeValue, fishValue, statusFilter } = this.data
    // 默认状态筛选「正常」「全部」不视为主动筛选：空列表时应提示「暂无钓点」而非「没有符合条件的钓点」
    // （「全部」不缩小结果集，且该值会持久化，若视为筛选会让「发现」分组的空态引导永远无法展示）
    return !!(searchKeyword || (feeFilter && feeFilter !== '全部') || waterTypeValue || fishValue || (statusFilter && statusFilter !== '正常' && statusFilter !== '全部'))
  },

  // 页面滚动到底部：加载下一页
  onReachBottom() {
    if (this.data.hasMore && !this.data.listLoading) this.loadPoints(false)
  },

  // 推荐区「更多钓点」：跳转底部「地图」tab 查看全部标点
  onMorePoints() {
    wx.switchTab({ url: '/pages/mapPage/mapPage' })
  },

  // 首页加载失败：点击重试
  onRetry() {
    this.reloadData()
  },

  // ---- 筛选条件持久化 ----
  // 从本地 storage 恢复上次筛选（onLoad 时调用）
  restoreFilters() {
    try {
      const saved = wx.getStorageSync(FILTER_STORAGE_KEY) || {}
      const patch = {}
      if (saved.fee && this.data.feeFilterArr.indexOf(saved.fee) > -1) patch.feeFilter = saved.fee
      if (saved.status && this.data.statusFilterArr.indexOf(saved.status) > -1) patch.statusFilter = saved.status
      if (saved.waterType) patch.waterTypeValue = saved.waterType
      if (saved.fish) patch.fishValue = saved.fish
      this.setData(patch)
      this.refreshFilterTags()
    } catch (e) { /* 存储异常忽略，使用默认值 */ }
  },

  // ---- 更多筛选弹窗 ----
  openFilterPopup() {
    this.setData({ filterOpen: true })
  },
  closeFilterPopup() {
    this.setData({ filterOpen: false })
  },
  // 计算已选筛选标签（驱动标签展示与一键清空；含搜索词）
  buildActiveFilterTags() {
    const { feeFilter, waterTypeValue, waterTypeFilterArr, fishValue, fishFilterArr, statusFilter, searchKeyword } = this.data
    const tags = []
    if (feeFilter && feeFilter !== '全部') tags.push({ key: 'fee', label: feeFilter })
    if (waterTypeValue) {
      const w = waterTypeFilterArr.find(i => i.value === waterTypeValue)
      if (w) tags.push({ key: 'waterType', label: w.label })
    }
    if (fishValue) {
      const f = fishFilterArr.find(i => i.value === fishValue)
      if (f) tags.push({ key: 'fish', label: f.label })
    }
    if (statusFilter && statusFilter !== '正常') tags.push({ key: 'status', label: statusFilter })
    if (searchKeyword) tags.push({ key: 'keyword', label: `「${searchKeyword}」` })
    return tags
  },
  // 刷新已选标签 + "更多筛选"角标数（非默认筛选，不含关键词）
  refreshFilterTags() {
    const activeFilterTags = this.buildActiveFilterTags()
    const filterCount = activeFilterTags.filter(t => t.key !== 'keyword').length
    this.setData({ activeFilterTags, filterCount })
  },
  // 一键清空所有筛选（含搜索词）
  onClearFilters() {
    this.setData({
      feeFilter: '全部',
      waterTypeValue: '',
      waterTypeFilterIdx: 0,
      fishValue: '',
      fishFilterIdx: 0,
      statusFilter: '正常',
      keyword: '',
      searchKeyword: ''
    })
    this.refreshFilterTags()
    this.saveFilters()
    this.reloadData()
  },
  // 移除单个已选筛选标签
  onRemoveFilterTag(e) {
    const key = e.currentTarget.dataset.key
    const patch = {}
    if (key === 'fee') patch.feeFilter = '全部'
    else if (key === 'waterType') { patch.waterTypeValue = ''; patch.waterTypeFilterIdx = 0 }
    else if (key === 'fish') { patch.fishValue = ''; patch.fishFilterIdx = 0 }
    else if (key === 'status') patch.statusFilter = '正常'
    else if (key === 'keyword') { patch.keyword = ''; patch.searchKeyword = '' }
    if (!Object.keys(patch).length) return
    this.setData(patch)
    this.refreshFilterTags()
    this.saveFilters()
    this.reloadData()
  },

  // 保存当前筛选到本地 storage（筛选变化时调用）
  saveFilters() {
    const { feeFilter, statusFilter, waterTypeValue, fishValue } = this.data
    try {
      wx.setStorageSync(FILTER_STORAGE_KEY, {
        fee: feeFilter,
        status: statusFilter,
        waterType: waterTypeValue,
        fish: fishValue
      })
    } catch (e) { /* 存储失败不影响功能 */ }
  },

  // 选项加载/筛选恢复后，回填 picker 索引与展示文案（值不存在则回退"全部"）
  syncFilterIdx() {
    const { waterTypeFilterArr, fishFilterArr, waterTypeValue, fishValue } = this.data
    let wIdx = waterTypeFilterArr.findIndex(i => i.value === waterTypeValue)
    let fIdx = fishFilterArr.findIndex(i => i.value === fishValue)
    const patch = {}
    if (wIdx < 0) { wIdx = 0; patch.waterTypeValue = '' }
    if (fIdx < 0) { fIdx = 0; patch.fishValue = '' }
    patch.waterTypeFilterIdx = wIdx
    patch.fishFilterIdx = fIdx
    patch.waterTypeLabel = wIdx > 0 ? waterTypeFilterArr[wIdx].label : '水域类型'
    patch.fishLabel = fIdx > 0 ? fishFilterArr[fIdx].label : '目标鱼种'
    this.setData(patch)
  },

  // 收费类型筛选（一级横向标签，变化即持久化并重新分页拉取）
  onFeeFilter(e) {
    const feeFilter = e.currentTarget.dataset.val
    if (feeFilter === this.data.feeFilter) return
    this.setData({ feeFilter })
    this.refreshFilterTags()
    this.saveFilters()
    this.reloadData()
  },
  // 弹窗内：水域类型筛选（chips）
  onPopupWaterTap(e) {
    const val = e.currentTarget.dataset.value
    const idx = this.data.waterTypeFilterArr.findIndex(i => i.value === val)
    if (idx < 0) return
    const item = this.data.waterTypeFilterArr[idx]
    this.setData({
      waterTypeFilterIdx: idx,
      waterTypeValue: item.value || '',
      waterTypeLabel: item.value ? item.label : '水域类型'
    })
    this.refreshFilterTags()
    this.saveFilters()
    this.reloadData()
  },
  // 弹窗内：目标鱼种筛选（chips）
  onPopupFishTap(e) {
    const val = e.currentTarget.dataset.value
    const idx = this.data.fishFilterArr.findIndex(i => i.value === val)
    if (idx < 0) return
    const item = this.data.fishFilterArr[idx]
    this.setData({
      fishFilterIdx: idx,
      fishValue: item.value || '',
      fishLabel: item.value ? item.label : '目标鱼种'
    })
    this.refreshFilterTags()
    this.saveFilters()
    this.reloadData()
  },
  // 钓点状态筛选：全部 / 正常 / 作废
  onStatusFilter(e) {
    const status = e.currentTarget.dataset.val
    if (status === this.data.statusFilter) return
    this.setData({ statusFilter: status })
    this.refreshFilterTags()
    this.saveFilters()
    this.reloadData()
  },

  // ---- 搜索 ----
  // 搜索框输入（仅更新输入态，回车/点搜索才触发查询）
  onSearchInput(e) {
    this.setData({ keyword: e.detail.value })
  },
  // 提交搜索（键盘"搜索"按钮 / 点击"搜索"按钮）：提交关键词并重新查询
  onSearchConfirm() {
    const keyword = (this.data.keyword || '').trim()
    if (keyword === this.data.searchKeyword) return
    this.setData({ searchKeyword: keyword })
    this.refreshFilterTags()
    this.reloadData()
  },
  // 清空搜索并恢复列表
  onSearchClear() {
    this.setData({ keyword: '', searchKeyword: '' })
    this.refreshFilterTags()
    this.reloadData()
  },

  // ---- 统一刷新入口：筛选/搜索/分组/增删改后同步刷新 列表 + 分组总数 ----
  reloadData() {
    this.loadPoints(true)
    this.loadGroupCounts()
  },

  // 加载分组钓点总数（私有 / 永不空军），供分组栏角标展示
  loadGroupCounts() {
    call('dianpointService', { action: 'groupCounts', status: this.data.statusFilter })
      .then(res => {
        const counts = {
          private: res.privateCount || 0,
          neverEmpty: res.neverEmptyCount || 0,
          public: res.publicCount || 0
        }
        this._groupCountsLoaded = true
        this.setData({ groupCounts: counts })
        this.refreshScopeView(null, counts)
      })
      .catch(() => { /* 计数失败不影响主流程 */ })
  },

  // ---- 地图标点（首页已移除地图视图，viewMode 恒为 list，以下逻辑仅作保留复用） ----
  // 加载当前分组全量钓点用于地图标点（all=true 一次取前100条；沿用当前筛选/搜索条件）
  // keepView=true 时不重置地图自适应视野（用于"回到当前位置"后保持以定位为中心）
  loadMapPoints(keepView) {
    if (this.data.viewMode !== 'map') return
    const { mode, teamId, teamIds, searchKeyword, feeFilter, waterTypeValue, fishValue, statusFilter } = this.data
    if (mode === 'neverEmpty' && !teamIds.length) {
      this.setData({ mapMarkers: [], allPoints: [], nearbyList: [], mapLoading: false })
      return
    }
    this.setData({ mapLoading: true })
    const payload = {
      action: 'list',
      mode,
      all: true,
      keyword: searchKeyword,
      fee: feeFilter && feeFilter !== '全部' ? feeFilter : '',
      waterType: waterTypeValue,
      fish: fishValue,
      status: statusFilter
    }
    if (mode === 'neverEmpty') payload.teamIds = teamIds
    else if (mode === 'public') {
      // 地图视图「发现」分组：有定位时同样按距离过滤
      payload.nearby = true
      payload.radiusKm = 30
    }
    else payload.teamId = teamId
    // 地图标点同列表一致：定位成功才传坐标，服务端按距离排序并返回 distanceKm
    if (this.data.located && this.data.userLat && this.data.userLng) {
      payload.latitude = this.data.userLat
      payload.longitude = this.data.userLng
    }
    call('dianpointService', payload)
      .then(res => {
        const points = (res.list || []).map(item => this.normalizeItem(item))
        this.setData({
          allPoints: points,
          mapMarkers: this.buildMapMarkers(points),
          mapLoading: false
        })
        if (points.length) {
          if (!keepView) {
            // 默认让地图自适应包含全部标点（首次进入 / 数据变化后自动调整视野）
            this.setData({
              mapIncludePoints: points.map(p => ({ latitude: p.latitude, longitude: p.longitude }))
            })
          }
        } else {
          // 无标点：地图中心回到当前位置
          const { userLat, userLng } = this.data
          this.setData({ mapCenterLat: userLat, mapCenterLng: userLng, mapIncludePoints: [] })
        }
        this.updateNearbyByRegion()
      })
      .catch(err => {
        console.error('加载地图标点失败', err)
        this.setData({ mapLoading: false })
      })
  },

  // 构建地图标点（作废钓点置灰弱化；marker.id 使用数组索引以对应 allPoints）
  buildMapMarkers(points) {
    return points.map((item, idx) => {
      const invalid = item.invalid
      return {
        id: idx,
        latitude: item.latitude,
        longitude: item.longitude,
        width: 34,
        height: 34,
        alpha: invalid ? 0.45 : 1,
        label: {
          content: String(item.name || '').slice(0, 6),
          color: invalid ? '#666666' : '#ffffff',
          fontSize: 11,
          borderRadius: 8,
          bgColor: invalid ? '#b0b4bb' : '#1677ff',
          padding: 5,
          anchorX: -22,
          anchorY: -30
        }
      }
    })
  },

  // 地图视野变化（拖动/缩放结束后）：同步地图中心 + 刷新"视野内钓点"简易列表
  onMapRegionChange(e) {
    if (!e || e.type !== 'end') return
    const region = e.detail && e.detail.region
    if (!region) return
    if (region.center) {
      this.setData({
        mapCenterLat: region.center.latitude,
        mapCenterLng: region.center.longitude
      })
    }
    this.updateNearbyByRegion(region)
  },

  // 按地图视野过滤钓点 -> 视野内简易列表（就近排序；≤20km 距离高亮；最多20条避免遮挡地图）
  updateNearbyByRegion(region) {
    const { allPoints, userLat, userLng, located } = this.data
    if (!allPoints.length) {
      this.setData({ nearbyList: [] })
      return
    }
    let bounds = null
    if (region && region.northeast && region.southwest) {
      const ne = region.northeast
      const sw = region.southwest
      bounds = {
        minLat: Math.min(ne.latitude, sw.latitude),
        maxLat: Math.max(ne.latitude, sw.latitude),
        minLng: Math.min(ne.longitude, sw.longitude),
        maxLng: Math.max(ne.longitude, sw.longitude)
      }
    }
    const list = allPoints
      .filter(p => {
        if (!p.latitude || !p.longitude) return false
        if (bounds) {
          return p.latitude >= bounds.minLat && p.latitude <= bounds.maxLat &&
            p.longitude >= bounds.minLng && p.longitude <= bounds.maxLng
        }
        return true
      })
      .map(p => {
        let distance = ''
        let distanceNum = Infinity
        if (located) {
          if (typeof p.distanceKm === 'number') {
            distanceNum = p.distanceKm
            distance = formatDistance(distanceNum)
          } else if (p.latitude && p.longitude) {
            distanceNum = this.calcDistance(userLat, userLng, Number(p.latitude), Number(p.longitude))
            distance = formatDistance(distanceNum)
          }
        }
        const valid = isFinite(distanceNum)
        return {
          ...p,
          distance,
          distanceNum,
          distNear: valid && distanceNum <= 20,
          distFar: valid && distanceNum > 50
        }
      })
      .sort((a, b) => a.distanceNum - b.distanceNum) // 就近优先（与服务端 distanceKm 同源）
      .slice(0, 20)
    this.setData({ nearbyList: list })
  },

  // 点击地图标点：弹出钓点浮窗（名称/距离/类型/近期上鱼）+ 天气切换为该钓点天气
  onMarkertap(e) {
    const markerId = e.detail && e.detail.markerId
    const point = this.data.allPoints.find((p, idx) => String(idx) === String(markerId))
    if (!point) return
    let distance = ''
    let distanceNum = Infinity
    if (this.data.located) {
      if (typeof point.distanceKm === 'number') {
        distanceNum = point.distanceKm
        distance = formatDistance(distanceNum)
      } else if (point.latitude && point.longitude) {
        distanceNum = this.calcDistance(this.data.userLat, this.data.userLng, Number(point.latitude), Number(point.longitude))
        distance = formatDistance(distanceNum)
      }
    }
    this.setData({
      selectedMarker: { ...point, distance, distanceNum },
      mapCenterLat: point.latitude,
      mapCenterLng: point.longitude
    })
    this.fetchPointWeather(point)
  },

  // 获取钓点天气（选中地图标点后天气卡片自动切换为钓点天气）
  fetchPointWeather(point) {
    if (!point || !point.latitude || !point.longitude) return
    this.setData({ weatherTarget: 'point', weatherPointName: point.name, weatherStatus: 'loading' })
    call('getWeather', { lat: point.latitude, lon: point.longitude, type: 'now' })
      .then(res => {
        if (!res.weather) throw new Error('无天气数据')
        const w = res.weather
        const warning = (w.warning || []).map(item => {
          const levelText = warnLevelText(item.color)
          const level = String(levelText || '').replace(/^\S+\s*/, '')
          return {
            ...item,
            levelText,
            brief: `${level}${item.eventName ? '·' + item.eventName : ''}`,
            headShort: String(item.headline || '').slice(0, 22)
          }
        })
        const hourly = (w.hourly || []).map(h => ({
          ...h,
          emoji: weatherEmoji(h.icon),
          probClass: h.prob == null ? '' : (h.prob <= 30 ? 'prob-low' : (h.prob <= 60 ? 'prob-mid' : 'prob-high'))
        }))
        const weather = Object.assign({}, w, {
          emoji: weatherEmoji(w.icon),
          hourly,
          warning,
          hasWarn: warning.length > 0
        })
        this.setData({ weather, weatherStatus: 'ok', weatherError: '' })
      })
      .catch(err => {
        console.error('获取钓点天气失败', err)
        this.setData({ weatherStatus: 'error', weatherError: (err && err.message) || '天气服务暂时不可用' })
      })
  },

  // 关闭地图钓点浮窗 + 天气恢复当前位置（共享逻辑）
  backToUserWeather() {
    this.setData({ selectedMarker: null, weatherTarget: '', weatherPointName: '' })
    const { userLat, userLng, located } = this.data
    if (located && userLat && userLng) {
      this.fetchWeather(userLat, userLng)
      this.loadWeatherAddr(userLat, userLng)
    }
  },
  // 浮窗关闭按钮
  onCloseMarkerPopup() {
    this.backToUserWeather()
  },
  // 天气卡片「回到当前位置」
  onBackUserWeather() {
    this.backToUserWeather()
  },

  // 地图浮窗点击进入钓点详情
  goMarkerDetail() {
    const marker = this.data.selectedMarker
    if (!marker) return
    wx.navigateTo({ url: `/pages/detail/detail?id=${marker._id}` })
  },

  // 视野内钓点简易列表点击 -> 钓点详情
  goNearbyDetail(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: `/pages/detail/detail?id=${id}` })
  },

  // 点击 AI 快速建议卡片 -> 跳转到完整 AI 鱼情建议页
  goAiAdvice() {
    wx.navigateTo({ url: '/pages/aiAdvice/aiAdvice' })
  },

  // 折叠/展开视野内钓点简易列表
  onNearbyToggle() {
    this.setData({ nearbyCollapsed: !this.data.nearbyCollapsed })
  },

  // 地图右上角【定位】按钮：一键回到当前位置
  onLocateTap() {
    this.relocate()
  },

  // 重新定位：刷新距离/天气/地图中心/列表/地图标点，并展开视野钓点列表
  relocate() {
    if (this._locating) return
    this._locating = true
    this.setData({ locating: true })
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        this._locating = false
        // 明确的「回到当前位置」动作：清除手动选点后再切回 GPS 基准
        this.clearLocationChoice()
        this.setData({ gpsLocated: true, gpsLat: res.latitude, gpsLng: res.longitude })
        this.applyLocationBase(res.latitude, res.longitude, {
          mode: 'gps',
          label: '当前位置',
          manual: false,
          reloadAdvice: true
        })
        this.setData({ locating: false, nearbyCollapsed: false })
      },
      fail: () => {
        this._locating = false
        this.setData({ locating: false })
        wx.showToast({ title: '定位失败，请检查定位权限', icon: 'none' })
      }
    })
  },

  // 点击"已归档/已作废"标签：弹出说明（区分归档与作废语义，点击/长按提示的落地实现）
  onArchiveTagTap(e) {
    const idx = e.currentTarget.dataset.index
    const item = this.data.filteredList[idx]
    if (!item) return
    wx.showModal({
      title: '归档说明',
      content: `「${item.name}」已归档（状态：作废），默认不在列表展示。可在「更多筛选」切换状态为「全部」查看，或点击「↩️ 恢复」重新启用。`,
      showCancel: false,
      confirmText: '知道了'
    })
  },

  // 点击卡片进详情（批量模式下切换选中）
  goDetail(e) {
    if (this.data.batchMode) {
      this.onCheckTap(e)
      return
    }
    const id = e.currentTarget.dataset.id
    wx.navigateTo({
      url: `/pages/detail/detail?id=${id}`
    })
  },

  // 长按卡片：进入多选模式并选中该钓点，之后走底部「删除(n)」的批量删除流程
  // 已在多选模式时长按 = 切换该项选中状态
  onCardLongPress(e) {
    if (this.data.mode === 'public') return // 公开池只读
    const id = e.currentTarget.dataset.id
    if (!id) return
    if (this.data.batchMode) {
      this.onCheckTap(e)
      return
    }
    const selectedMap = {}
    selectedMap[id] = true
    this.setData({
      batchMode: true,
      selectedIds: [id],
      selectedMap
    })
    wx.showToast({ title: '已进入多选，点击底部删除', icon: 'none' })
  },

  // ---- 批量选择/删除 ----
  // 进入/退出批量选择模式（顶部「批量」按钮进入）
  toggleBatch() {
    const next = !this.data.batchMode
    this.setData({
      batchMode: next,
      selectedIds: [],
      selectedMap: {}
    })
  },
  // 切换单个钓点的选中状态
  onCheckTap(e) {
    const id = e.currentTarget.dataset.id
    const selectedIds = [...this.data.selectedIds]
    const selectedMap = { ...this.data.selectedMap }
    const idx = selectedIds.indexOf(id)
    if (idx > -1) {
      selectedIds.splice(idx, 1)
      delete selectedMap[id]
    } else {
      selectedIds.push(id)
      selectedMap[id] = true
    }
    this.setData({ selectedIds, selectedMap })
  },
  // 全选 / 取消全选（基于当前筛选结果）
  onSelectAll() {
    const { filteredList, selectedIds } = this.data
    if (filteredList.length && selectedIds.length === filteredList.length) {
      this.setData({ selectedIds: [], selectedMap: {} })
    } else {
      const selectedMap = {}
      filteredList.forEach(i => { selectedMap[i._id] = true })
      this.setData({ selectedIds: filteredList.map(i => i._id), selectedMap })
    }
  },
  // 批量删除 -> 二次确认 -> 调云函数
  onBatchDelete() {
    if (this.data.mode === 'public') return // 公开池只读，不提供批量删除
    const { selectedIds } = this.data
    if (!selectedIds.length) {
      wx.showToast({ title: '请先选择钓点', icon: 'none' })
      return
    }
    wx.showModal({
      title: '批量删除',
      content: `确认删除选中的 ${selectedIds.length} 个钓点？删除后不可恢复`,
      confirmText: '删除',
      confirmColor: '#e64340',
      success: (r) => {
        if (!r.confirm) return
        wx.showLoading({ title: '删除中' })
        call('dianpointService', { action: 'removeMany', ids: selectedIds })
          .then(res => {
            wx.hideLoading()
            wx.showToast({ title: res.failed ? `已删除${res.removed}个，${res.failed}个失败` : `已删除${res.removed}个` })
            this.setData({ batchMode: false, selectedIds: [], selectedMap: {} })
            this.reloadData()
          })
          .catch(err => {
            wx.hideLoading()
            wx.showToast({ title: err.message || '删除失败', icon: 'none' })
          })
      }
    })
  },

  // 跳转添加钓点页面（跟随当前模式/团队）
  // 【新增标点】前置登录校验：先静默登录拿到 openid，成功后才进入新增页；
  // 游客点击时触发微信一键授权（静默鉴权，不弹窗）
  goAddPoint() {
    wx.showLoading({ title: '登录中', mask: false })
    ensureLogin()
      .then(() => {
        wx.hideLoading()
        const { mode, teamId, teamIds, myTeams } = this.data
        if (mode === 'team' && teamId) {
          // 团队详情页等指定团队入口进入（编辑链路保留）
          wx.navigateTo({ url: `/pages/addPoint/addPoint?mode=team&teamId=${teamId}` })
        } else if (mode === 'neverEmpty') {
          // 永不空军聚合多个团队：单团队直接进入，多团队先选目标团队
          if (!teamIds.length) {
            wx.showToast({ title: '请先创建或加入团队', icon: 'none' })
            return
          }
          if (teamIds.length === 1) {
            wx.navigateTo({ url: `/pages/addPoint/addPoint?mode=team&teamId=${teamIds[0]}` })
          } else {
            wx.showActionSheet({
              itemList: myTeams.map(t => t.teamName),
              success: (r) => {
                const t = myTeams[r.tapIndex]
                if (t) wx.navigateTo({ url: `/pages/addPoint/addPoint?mode=team&teamId=${t._id}` })
              }
            })
          }
        } else {
          wx.navigateTo({ url: '/pages/addPoint/addPoint?mode=private' })
        }
      })
      .catch(err => {
        wx.hideLoading()
        wx.showToast({ title: (err && err.message) || '登录失败，请稍后重试', icon: 'none' })
      })
  }
})
