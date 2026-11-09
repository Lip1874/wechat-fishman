const { call } = require('../../utils/api')

// 把云函数/网络错误翻译成用户能判断的中文原因
function explainError(err) {
  const raw = String((err && (err.errMsg || err.message)) || '')
  if ((err && err.errCode === -501000) || /FunctionName parameter could not be found|函数不存在|function not found|-501000/i.test(raw)) {
    return { title: 'AI 服务未部署', sub: '云函数 aiAnalysisService 尚未部署，请联系管理员' }
  }
  if (/LLM_API_KEY|未配置/.test(raw)) {
    return { title: 'AI 未配置', sub: '缺少 LLM_API_KEY，需在云开发控制台添加环境变量' }
  }
  if (/配额/.test(raw)) {
    return { title: '今日 AI 次数已用完', sub: '每日 3 次，明天自动恢复' }
  }
  if (/超时|timeout/i.test(raw)) {
    return { title: 'AI 响应超时', sub: '模型服务较慢，请稍后重试' }
  }
  if (/HTTP\s*(401|403|402)|Unauthorized|余额不足|insufficient/i.test(raw)) {
    return { title: 'AI 模型服务异常', sub: 'API Key 无效、欠费或额度不足' }
  }
  if (/HTTP\s*429|rate limit/i.test(raw)) {
    return { title: 'AI 调用过于频繁', sub: '请稍后再试' }
  }
  const msg = raw.length > 60 ? raw.slice(0, 60) + '…' : raw
  return { title: 'AI 分析暂不可用', sub: msg || '网络或模型异常，请稍后重试' }
}

Page({
  data: {
    pointId: '',
    pointName: '',
    loading: true,
    empty: false,
    emptyTitle: 'AI 分析暂不可用',
    emptySub: '请稍后再试',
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
      this.setData({ loading: false, empty: true, emptyTitle: '缺少钓点信息', emptySub: '请从钓点详情页重新进入' })
    }
  },

  fetchAnalysis() {
    this.setData({ loading: true, empty: false })
    // 云函数直接读 event.pointId，不能再包一层 data
    call('aiAnalysisService', {
      action: 'getPointAnalysis',
      pointId: this.data.pointId
    }).then(res => {
      // 云函数返回扁平结构 {code:0, analysis:"文本", bestSeason, bestTimeOfDay, ...}，
      // res.analysis 是字符串而非对象；这里必须取响应体本身，否则字段全部取不到
      const raw = res || {}
      const a = (raw.data && typeof raw.data === 'object') ? raw.data : raw
      if (!a || typeof a !== 'object') {
        this.setData({ loading: false, empty: true, emptyTitle: 'AI 分析暂不可用', emptySub: '模型未返回有效内容，请稍后重试' })
        return
      }
      const seasonSrc = a.bestSeasons || a.seasons || (a.bestSeason ? [a.bestSeason] : [])
      const bestSeasons = seasonSrc.map((s, i) => ({
        name: typeof s === 'string' ? s : (s.name || s.label || ''), key: i
      })).filter(s => s.name)
      const timeSrc = a.bestTimes || a.times || (a.bestTimeOfDay ? [a.bestTimeOfDay] : [])
      const bestTimes = timeSrc.map((t, i) => ({
        name: typeof t === 'string' ? t : (t.name || t.label || ''), key: i
      })).filter(t => t.name)
      // 兼容两种返回：数组 [{name,percent}] 或对象 {鱼名: 百分比}
      const probSrc = a.fishProbabilities || a.fishProbs || a.fishStats || a.fishProbability || []
      let fishProbabilities = []
      if (Array.isArray(probSrc)) {
        fishProbabilities = probSrc.map((f, i) => ({
          name: f.name || f.fish || '',
          percent: Math.min(100, Math.max(0, Number(f.percent || f.probability || f.value || 0))),
          key: i
        })).filter(f => f.name)
      } else if (probSrc && typeof probSrc === 'object') {
        fishProbabilities = Object.keys(probSrc).map((name, i) => ({
          name,
          percent: Math.min(100, Math.max(0, Math.round(Number(probSrc[name]) || 0))),
          key: i
        })).filter(f => f.name)
      }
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
      const tip = explainError(err)
      this.setData({ loading: false, empty: true, emptyTitle: tip.title, emptySub: tip.sub })
      wx.showToast({ title: tip.title, icon: 'none' })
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
