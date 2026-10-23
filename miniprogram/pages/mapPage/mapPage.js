const { call } = require('../../utils/api')

Page({
  data: {
    centerLat: 39.9042,
    centerLng: 116.4074,
    markers: [],
    includePoints: [],
    title: '钓点地图'
  },

  onLoad(options) {
    this.mode = options.mode || 'private'
    this.teamId = options.teamId || ''
    // 永不空军分组：聚合我加入的全部团队的钓点
    this.teamIds = (options.teamIds || '').split(',').filter(Boolean)
    if (options.title) this.setData({ title: decodeURIComponent(options.title) })
    this.getLocation()
    this.loadPoints()
  },

  // 定位到用户当前位置（作为地图中心候选）
  getLocation() {
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        this.setData({
          centerLat: res.latitude,
          centerLng: res.longitude
        })
      },
      fail: () => {}
    })
  },

  // 按当前模式/团队加载钓点标点（云函数校验权限）
  // 地图需要展示全部标点：all=true 一次取前100条；status='全部' 保证作废标点也展示
  loadPoints() {
    const payload = { action: 'list', mode: this.mode, all: true, status: '全部' }
    if (this.mode === 'teamAll') payload.teamIds = this.teamIds
    else payload.teamId = this.teamId
    call('dianpointService', payload)
      .then(res => {
        // 兼容历史数据：status 缺省视为正常
        const markers = (res.list || []).map(item => {
          const invalid = item.status === '作废'
          return {
            id: item._id,
            latitude: item.latitude,
            longitude: item.longitude,
            width: 34,
            height: 34,
            // 作废钓点置灰：透明度降级 + 灰色标签
            alpha: invalid ? 0.45 : 1,
            label: {
              content: item.name,
              color: invalid ? '#666666' : '#ffffff',
              fontSize: 12,
              borderRadius: 8,
              bgColor: invalid ? '#b0b4bb' : '#1677ff',
              padding: 6,
              anchorX: -20,
              anchorY: -32
            }
          }
        })
        const includePoints = markers.map(m => ({
          latitude: m.latitude,
          longitude: m.longitude
        }))
        this.setData({
          markers,
          includePoints
        })
        // 用所有标点的几何中心作为地图中心
        if (markers.length) {
          const lat = markers.reduce((s, m) => s + m.latitude, 0) / markers.length
          const lng = markers.reduce((s, m) => s + m.longitude, 0) / markers.length
          this.setData({ centerLat: lat, centerLng: lng })
        }
      })
      .catch(err => {
        wx.showToast({ title: err.message || '加载失败', icon: 'none' })
        if (err.code === 3) {
          setTimeout(() => wx.navigateBack(), 1200)
        }
      })
  },

  // 点击标点：弹出操作面板（查看详情 / 加入行程）
  markertap(e) {
    const markerId = e.markerId
    const marker = this.data.markers.find(m => String(m.id) === String(markerId))
    if (!marker) {
      wx.navigateTo({ url: `/pages/detail/detail?id=${markerId}` })
      return
    }
    // 找到对应的钓点名称（markers 的 label.content 存了名称）
    const pointName = marker.label ? marker.label.content : ''
    const actions = ['查看详情', '加入行程']
    wx.showActionSheet({
      itemList: actions,
      success: (res) => {
        if (res.tapIndex === 0) {
          wx.navigateTo({ url: `/pages/detail/detail?id=${markerId}` })
        } else if (res.tapIndex === 1) {
          // 加入行程 → 跳转 createTrip 并预填 pointId
          const name = encodeURIComponent(pointName || '')
          wx.navigateTo({
            url: `/pages/createTrip/createTrip?pointIds=${markerId}&name=${name}`
          })
        }
      }
    })
  },

  // 返回列表页
  back() {
    wx.navigateBack()
  }
})
