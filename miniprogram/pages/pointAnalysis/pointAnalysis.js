const { call } = require('../../utils/api')

Page({
  data: {
    pointId: '',
    pointName: '',
    loading: true,
    empty: false,
    analysis: null,
    summary: '',
    bestSeasons: [],         // 最佳季节 tag 列表
    bestTimes: [],           // 最佳时段 tag 列表
    fishProbabilities: [],   // [{name, percent}] 鱼种概率
    trend: '',               // 近期趋势描述
    pointLatitude: 0,
    pointLongitude: 0
  },

  onLoad(options) {
    const pointId = options.pointId || options.id || ''
    const pointName = decodeURIComponent(options.pointName || '')
    this.setData({ pointId, pointName })
    wx.setNavigationBarTitle({ title: `AI 分析 - ${pointName || '钓点'}` })
    if (pointId) this.fetchAnalysis()
    else {
      this.setData({ loading: false, empty: true })
    }
  },

  fetchAnalysis() {
    this.setData({ loading: true, empty: false })
    call('aiAnalysisService', {
      action: 'getPointAnalysis',
      data: { pointId: this.data.pointId }
    }).then(res => {
      const a = res.analysis || res.data || res || null
      if (!a) {
        this.setData({ loading: false, empty: true })
        return
      }
      const bestSeasons = (a.bestSeasons || a.seasons || []).map((s, i) => ({
        name: typeof s === 'string' ? s : (s.name || s.label || ''), key: i
      })).filter(s => s.name)
      const bestTimes = (a.bestTimes || a.times || []).map((t, i) => ({
        name: typeof t === 'string' ? t : (t.name || t.label || ''), key: i
      })).filter(t => t.name)
      const fishProbabilities = (a.fishProbabilities || a.fishProbs || a.fishStats || []).map((f, i) => ({
        name: f.name || f.fish || '',
        percent: Math.min(100, Math.max(0, Number(f.percent || f.probability || f.value || 0))),
        key: i
      })).filter(f => f.name)
      this.setData({
        analysis: a,
        loading: false,
        empty: false,
        summary: a.summary || a.text || a.content || a.analysis || '',
        bestSeasons,
        bestTimes,
        fishProbabilities,
        trend: a.trend || a.trendText || a.recentTrend || '',
        pointLatitude: a.latitude || 0,
        pointLongitude: a.longitude || 0
      })
    }).catch(err => {
      console.error('AI 钓点分析失败', err)
      this.setData({ loading: false, empty: true })
      wx.showToast({ title: err.message || 'AI 分析暂不可用', icon: 'none' })
    })
  },

  // 快速记录渔获
  onQuickCatch() {
    if (!this.data.pointId) {
      wx.showToast({ title: '钓点信息缺失', icon: 'none' })
      return
    }
    wx.navigateTo({
      url: `/pages/addCatch/addCatch?pointId=${this.data.pointId}&pointName=${encodeURIComponent(this.data.pointName)}`
    })
  }
})
