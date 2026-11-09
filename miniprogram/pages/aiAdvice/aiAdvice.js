const { call } = require('../../utils/api')
const { reverseGeocode } = require('../../utils/geo')
const { formatDistance } = require('../../utils/settings')

// 日期 Tab 配置
const DATE_TABS = ['今天', '明天', '后天']

function getDateOffset(offset) {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

Page({
  data: {
    dateTabs: DATE_TABS,
    dateIdx: 0,
    dates: [],                // ['2026-10-23', ...]
    location: '',             // 当前位置文本
    latitude: 0,
    longitude: 0,
    loading: false,
    empty: false,
    advice: null,             // AI 返回的完整建议对象
    // 派生展示字段
    recommendation: '',       // 综合建议文本
    emoji: '🎣',              // AI 给的 emoji
    targetFish: [],           // 推荐目标鱼种 [{name, confidence}]
    recommendedPoints: [],    // 推荐钓点列表
    baitAdvice: '',           // 饵料建议
    notes: [],                // 注意事项列表
    confidence: 0,            // 信心度 0-100
    tripLoading: false
  },

  onLoad() {
    const dates = DATE_TABS.map((_, i) => getDateOffset(i))
    this.setData({ dates })
    this.getLocationAndLoad()
  },

  onPullDownRefresh() {
    this.setData({ loading: true })
    this.fetchAdvice().then(() => {
      wx.stopPullDownRefresh()
    }).catch(() => {
      wx.stopPullDownRefresh()
    })
  },

  // 获取定位并加载 AI 建议
  getLocationAndLoad() {
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        this.setData({ latitude: res.latitude, longitude: res.longitude })
        // 逆地址解析（可选）
        reverseGeocode(res.latitude, res.longitude).then(addr => {
          if (addr) this.setData({ location: addr })
          else this.setData({ location: '当前位置' })
        }).catch(() => {
          this.setData({ location: '当前位置' })
        })
        this.fetchAdvice()
      },
      fail: () => {
        this.setData({ location: '位置获取失败，建议手动开启定位' })
        this.fetchAdvice()
      }
    })
  },

  // 日期切换
  onDateTabChange(e) {
    const idx = e.currentTarget.dataset.idx
    if (idx === this.data.dateIdx) return
    this.setData({ dateIdx: idx, loading: true, empty: false, advice: null })
    this.fetchAdvice()
  },

  // 调 aiAnalysisService 获取建议
  fetchAdvice() {
    const { latitude, longitude, dates, dateIdx } = this.data
    if (!latitude) {
      this.setData({ empty: true, loading: false })
      return Promise.resolve()
    }
    this.setData({ loading: true })
    // 云函数直接读 event.location / event.date，不能再包一层 data
    return call('aiAnalysisService', {
      action: 'getFishAdvice',
      location: { latitude, longitude },
      date: dates[dateIdx]
    }).then(res => {
      // 云函数返回扁平结构 {code:0, advice:"文本", targetFish, ...}，
      // res.advice 是字符串而非对象；这里必须取响应体本身，否则字段全部取不到
      const raw = res || {}
      const advice = (raw.data && typeof raw.data === 'object') ? raw.data : raw
      if (!advice || typeof advice !== 'object') {
        this.setData({ loading: false, empty: true })
        return
      }
      // 归一化数据
      const targetFish = (advice.targetFish || advice.recommendedFish || []).map((f, i) => {
        if (typeof f === 'string') return { name: f, confidence: 0, key: i }
        return { name: f.name || f.fish || '', confidence: f.confidence || 0, key: i }
      })
      const recommendedPoints = (advice.recommendedPoints || advice.points || []).map((p, i) => ({
        _id: p._id || p.id || p.pointId || String(i),
        name: p.name || p.pointName || '未知钓点',
        distance: p.distance ? (typeof p.distance === 'number' ? formatDistance(p.distance) : p.distance) : '',
        feeType: p.feeType || p.fee || '免费野钓',
        key: i
      }))
      const notes = (advice.notes || advice.warnings || advice.reminders || []).map((n, i) => ({
        text: typeof n === 'string' ? n : (n.text || n.content || ''),
        key: i
      })).filter(n => n.text)
      this.setData({
        advice,
        loading: false,
        empty: false,
        emoji: advice.emoji || advice.icon || '🎣',
        recommendation: advice.advice || advice.summary || advice.recommendation || advice.text || advice.content || '',
        targetFish,
        recommendedPoints,
        baitAdvice: advice.baitSuggestion || advice.bait || advice.baitAdvice || advice.baits || '',
        notes,
        confidence: Math.min(100, Math.max(0, Number(advice.confidence || 0)))
      })
    }).catch(err => {
      console.error('AI 鱼情建议获取失败', err)
      this.setData({ loading: false, empty: true })
      wx.showToast({ title: err.message || 'AI 建议暂不可用', icon: 'none' })
    })
  },

  // 点击推荐钓点跳转详情
  onPointTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: `/pages/detail/detail?id=${id}` })
  },

  // 生成行程：调 tripService.suggestTrip，然后跳转 createTrip
  onGenerateTrip() {
    if (this.data.tripLoading) return
    const { latitude, longitude, dates, dateIdx } = this.data
    this.setData({ tripLoading: true })
    wx.showLoading({ title: 'AI 生成行程中', mask: true })
    call('tripService', {
      action: 'suggestTrip',
      data: {
        location: { latitude, longitude },
        date: dates[dateIdx]
      }
    }).then(res => {
      wx.hideLoading()
      this.setData({ tripLoading: false })
      // 后端返回 { code: 0, tripName, pointIds, aiRationale }
      const pointIds = (res.pointIds || []).join(',')
      const params = new URLSearchParams()
      if (res.tripName) params.set('name', encodeURIComponent(res.tripName))
      if (pointIds) params.set('pointIds', pointIds)
      const qs = params.toString()
      wx.navigateTo({
        url: `/pages/createTrip/createTrip${qs ? '?' + qs : ''}`
      })
    }).catch(err => {
      wx.hideLoading()
      this.setData({ tripLoading: false })
      wx.showToast({ title: err.message || 'AI 行程生成失败', icon: 'none' })
    })
  }
})
