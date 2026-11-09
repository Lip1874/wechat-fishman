const { call } = require('../../utils/api')
const { getScope, setScope, scopeKey, scopeLabel, scopeTitle, scopeToMode } = require('../../utils/scope')

const FEE_CLASS_MAP = {
  '免费': 'tag-free',
  '付费': 'tag-paid',
  '免费野钓': 'tag-free',
  '收费': 'tag-paid'
}

Page({
  data: {
    // --- 分组 & 团队（由全局 scope 派生，地图页只读） ---
    mode: 'private',
    teamId: '',
    teamIds: [],
    myTeams: [],
    scopeType: 'private',
    scopeTeamId: '',
    scopeLabel: '我的私有钓点',
    currentTitle: '我的私有钓点',
    // --- 地图 ---
    mapCenterLat: 39.9042,
    mapCenterLng: 116.4074,
    mapScale: 12,
    mapMarkers: [],
    mapIncludePoints: [],
    allPoints: [],
    mapLoading: false,
    // --- 用户位置 ---
    userLat: 0,
    userLng: 0,
    locating: false,
    // --- 选中 ---
    selectedMarker: null
  },

  async onShow() {
    // 每次展示都刷新（tab 页特性）
    this.setData({ selectedMarker: null })

    // 读取全局范围（唯一真相），地图页只回显，不提供切换
    let scope = getScope()
    let myTeams = this.data.myTeams
    let teamIds = this.data.teamIds
    try {
      const res = await call('teamService', { action: 'getMyTeams' })
      myTeams = res.teams || []
      teamIds = myTeams.map(t => t._id)
      this.setData({ myTeams, teamIds })
    } catch (e) { /* 团队失败不阻塞主流程 */ }

    // 已保存的团队已不在我的团队中 → 回退到永不空军 / 私有
    if (scope.type === 'team' && teamIds.indexOf(scope.teamId) === -1) {
      scope = setScope(teamIds.length ? { type: 'teams', teamId: '' } : { type: 'private', teamId: '' })
    }
    this.applyScopeData(scope, myTeams)

    // 定位每次都更新；标点只在范围/团队变化时才重新加载
    this.getUserLocation()
    const key = scopeKey(scope) + '|' + teamIds.join(',')
    if (!this._pointsLoaded || key !== this._lastScopeKey) {
      this._lastScopeKey = key
      this.loadPoints()
    }
  },

  // scope → 云函数 mode/teamId，并刷新只读回显
  applyScopeData(scope, myTeams) {
    const mapped = scopeToMode(scope)
    this.setData({
      mode: mapped.mode,
      teamId: mapped.teamId,
      scopeType: scope.type,
      scopeTeamId: scope.teamId || '',
      scopeLabel: scopeLabel(scope, myTeams),
      currentTitle: scopeTitle(scope, myTeams)
    })
  },

  // 「去首页切换」：范围只在首页设定
  goHomeScope() {
    wx.switchTab({ url: '/pages/index/index' })
  },

  // 定位
  getUserLocation() {
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        this.setData({
          userLat: res.latitude,
          userLng: res.longitude,
          mapCenterLat: res.latitude,
          mapCenterLng: res.longitude
        })
      },
      fail: () => { /* 定位失败仍用默认中心 + 标点包围盒 */ }
    })
  },

  // 右下角「回到我的位置」：清空标点自适应视野 + 地图移动到当前定位
  onLocateTap() {
    if (this._locating) return
    this._locating = true
    this.setData({ locating: true })
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        this._locating = false
        const { latitude, longitude } = res
        // 关键：必须清空 include-points，否则地图会继续自适应包含全部标点，
        // 看起来像"点了没反应"；同时放大到街道级，直观看到自己在哪
        this.setData({
          userLat: latitude,
          userLng: longitude,
          mapCenterLat: latitude,
          mapCenterLng: longitude,
          mapIncludePoints: [],
          mapScale: 15,
          locating: false
        })
        // moveToLocation 是地图组件原生的"回到定位"动作，配合上面的 setData 更稳
        if (!this._mapCtx) this._mapCtx = wx.createMapContext('nearMap', this)
        if (this._mapCtx && this._mapCtx.moveToLocation) {
          this._mapCtx.moveToLocation({ latitude, longitude })
        }
        // keepView=true：保持以定位点为中心，不做标点包围盒自适应
        this.loadPoints(true)
      },
      fail: () => {
        this._locating = false
        this.setData({ locating: false })
        wx.showToast({ title: '定位失败，请检查定位权限', icon: 'none' })
      }
    })
  },

  // 加载标点
  loadPoints(keepView) {
    const { mode, teamId, teamIds, userLat, userLng } = this.data
    if (mode === 'neverEmpty' && !teamIds.length) {
      this._pointsLoaded = true
      this.setData({ mapMarkers: [], allPoints: [], mapIncludePoints: [], mapLoading: false })
      return
    }
    if (mode === 'team' && !teamId) {
      this._pointsLoaded = true
      this.setData({ mapMarkers: [], allPoints: [], mapIncludePoints: [], mapLoading: false })
      return
    }
    this.setData({ mapLoading: true })
    const payload = {
      action: 'list',
      mode,
      all: true,
      // 与首页口径一致：默认只看正常钓点，归档作废不计入标点数
      status: '正常'
    }
    if (mode === 'neverEmpty') payload.teamIds = teamIds
    if (mode === 'team') payload.teamId = teamId
    if (mode === 'public') {
      payload.nearby = true
      if (userLat && userLng) {
        payload.latitude = userLat
        payload.longitude = userLng
        payload.radiusKm = 30
      }
    }
    call('dianpointService', payload)
      .then(res => {
        const points = (res.list || []).map(item => this.normalizeItem(item))
        this._pointsLoaded = true
        this.setData({
          allPoints: points,
          mapMarkers: this.buildMapMarkers(points),
          mapLoading: false
        })
        if (points.length && !keepView) {
          this.setData({
            mapIncludePoints: points.map(p => ({ latitude: p.latitude, longitude: p.longitude }))
          })
        } else if (!points.length) {
          // 空数据：回到用户位置或默认
          const { userLat, userLng } = this.data
          this.setData({
            mapCenterLat: userLat || 39.9042,
            mapCenterLng: userLng || 116.4074,
            mapIncludePoints: []
          })
        }
      })
      .catch(err => {
        this._pointsLoaded = false
        this.setData({ mapLoading: false })
        wx.showToast({ title: err.message || '加载失败', icon: 'none' })
      })
  },

  normalizeItem(item) {
    const invalid = item.status === '作废'
    const distance = typeof item.distanceKm === 'number'
      ? (item.distanceKm < 1 ? Math.round(item.distanceKm * 1000) + 'm' : item.distanceKm.toFixed(1) + 'km')
      : ''
    return {
      ...item,
      invalid,
      feeClass: FEE_CLASS_MAP[item.feeType] || 'tag-gray',
      distance
    }
  },

  buildMapMarkers(points) {
    return points.map((item, idx) => {
      const invalid = item.invalid
      return {
        // marker id 必须是数字：非数字 id 在真机上会导致 markertap 无法匹配
        id: idx,
        latitude: Number(item.latitude),
        longitude: Number(item.longitude),
        width: 34,
        height: 34,
        alpha: invalid ? 0.45 : 1,
        item: { ...item },  // 存原始数据供标记点击时用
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

  // 点击标点 → 弹浮窗
  onMarkertap(e) {
    // markertap / labeltap 的 markerId 均在 e.detail 中（旧版存在 e.markerId 兼容）
    const markerId = Number((e.detail && e.detail.markerId) != null ? e.detail.markerId : e.markerId)
    const marker = this.data.mapMarkers.find(m => Number(m.id) === markerId)
    if (!marker || !marker.item) return
    const selectedMarker = { ...marker.item }
    // 私有/团队分组没有服务端距离，这里用当前定位补一个「距我」
    if (!selectedMarker.distance && this.data.userLat && this.data.userLng) {
      selectedMarker.distance = this.formatDistance(
        this.data.userLat, this.data.userLng,
        Number(selectedMarker.latitude), Number(selectedMarker.longitude)
      )
    }
    this.setData({ selectedMarker })
  },

  formatDistance(fromLat, fromLng, toLat, toLng) {
    if (![fromLat, fromLng, toLat, toLng].every(v => isFinite(Number(v)))) return ''
    const rad = Math.PI / 180
    const dLat = (toLat - fromLat) * rad
    const dLng = (toLng - fromLng) * rad
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(fromLat * rad) * Math.cos(toLat * rad) * Math.sin(dLng / 2) ** 2
    const km = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
    return km < 1 ? Math.round(km * 1000) + 'm' : km.toFixed(1) + 'km'
  },

  onCloseMarkerPopup() {
    this.setData({ selectedMarker: null })
  },

  goMarkerDetail() {
    const id = this.data.selectedMarker && this.data.selectedMarker._id
    if (!id) return
    this.setData({ selectedMarker: null })
    wx.navigateTo({ url: `/pages/detail/detail?id=${id}` })
  },

  // 开始导航：拉起微信内置地图，支持选择地图 App / 路线导航
  onNavigate() {
    const m = this.data.selectedMarker
    if (!m) return
    const latitude = Number(m.latitude)
    const longitude = Number(m.longitude)
    if (!isFinite(latitude) || !isFinite(longitude)) {
      wx.showToast({ title: '该钓点缺少坐标，无法导航', icon: 'none' })
      return
    }
    wx.openLocation({
      latitude,
      longitude,
      name: m.name || '钓点',
      address: m.address || '',
      scale: 16,
      fail: () => {
        wx.showToast({ title: '打开地图失败，请稍后重试', icon: 'none' })
      }
    })
  }
})
