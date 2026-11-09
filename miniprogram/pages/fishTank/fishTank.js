// ============================================================
// 电子鱼缸（派生视图）
// ------------------------------------------------------------
// 数据来自 fishLogService.listTank：入缸数 = count - releasedCount，
// 同钓点 + 同鱼种超过 2 条折叠为 1 条 ×N；只渲染最近 60 条。
// 鱼体图形直接读取 images/fish/*.svg（与「记录渔获」同一图源），
// 由 svgFish 解析成 canvas 路径绘制；信息卡用 image 组件加载同一 SVG。
// 布局采用「画布 + 底部信息坞」：canvas 是原生组件，避免 DOM 浮层被盖住。
// ============================================================
const { listFishTank } = require('../../utils/api')
const { getFishIcon } = require('../../config/fishImage')
const { getSpecies } = require('./species')
const { createEngine } = require('./tankEngine')
const { loadArt } = require('./svgFish')

function pad2(n) { return n < 10 ? ('0' + n) : String(n) }

// 入缸时间：记录保存时间（createTime），老数据回退 caughtAt
function formatTime(ms) {
  if (!ms) return '未知时间'
  const d = new Date(ms)
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

// 底部信息坞高度：固定值，保证 canvas 尺寸稳定（避免卡片切换时重排画布）
function calcDockH() {
  let winH = 667
  try {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    winH = info.windowHeight || 667
  } catch (e) {}
  return Math.max(176, Math.min(216, Math.round(winH * 0.25)))
}

Page({
  data: {
    loading: true,
    totalKept: 0,
    pointCount: 0,
    isEmpty: false,
    idleTitle: '正在打捞…',
    cardShow: false,
    fps: 0,
    degraded: false,
    dockH: calcDockH(),
    card: {
      fishName: '',
      pointName: '',
      timeText: '',
      n: 1,
      color: '#8ca4b2',
      imageUrl: '',
      imageOk: true
    }
  },

  onLoad() {
    this.items = []
    this.engine = null
    this.visible = false
    this.canvasReady = false
    // 读取包内 SVG 并解析成路径（与「记录渔获」图标同一图源）
    this.art = loadArt()
  },

  onReady() {
    this.initCanvas()
  },

  onShow() {
    this.visible = true
    this.loadTank()
    if (this.engine) this.engine.start()
  },

  onHide() {
    this.visible = false
    if (this.engine) this.engine.stop()
  },

  onUnload() {
    this.visible = false
    if (this.engine) this.engine.destroy()
    this.engine = null
  },

  // ---------------- Canvas 初始化 ----------------
  initCanvas() {
    wx.createSelectorQuery()
      .select('#tank')
      .fields({ node: true, size: true })
      .exec(res => {
        const info = res && res[0]
        if (!info || !info.node) return
        const canvas = info.node
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
        // DPR 上限 1.5：平衡清晰度与填充率
        const dpr = Math.min(sys.pixelRatio || 1, 1.5)
        canvas.width = Math.round(info.width * dpr)
        canvas.height = Math.round(info.height * dpr)
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

        this.engine = createEngine({
          canvas: canvas,
          ctx: ctx,
          width: info.width,
          height: info.height,
          dpr: dpr,
          art: this.art,
          onFps: (fps, degraded) => {
            this.setData({ fps: fps, degraded: degraded })
          },
          onSelect: rec => {
            if (rec) this.showCard(rec)
            else this.closeCard()
          }
        })
        this.canvasReady = true
        this.canvasW = info.width
        this.canvasH = info.height
        if (this.items.length) this.engine.setFish(this.items)
        if (this.visible) this.engine.start()
      })
  },

  // ---------------- 数据 ----------------
  loadTank() {
    this.setData({ loading: true })
    listFishTank()
      .then(res => {
        const items = res.items || []
        const total = res.totalKept || 0
        const pointCount = res.pointCount || 0
        this.items = items
        this.setData({
          loading: false,
          totalKept: total,
          pointCount: pointCount,
          isEmpty: total === 0,
          idleTitle: total === 0
            ? '鱼缸里还没有鱼'
            : (total + ' 条鱼 · ' + pointCount + ' 个钓点' + (res.truncated ? ' · 显示最近 ' + items.length + ' 条' : ''))
        })
        if (this.engine) this.engine.setFish(items)
      })
      .catch(err => {
        this.setData({ loading: false, idleTitle: '加载失败，请稍后重试' })
        wx.showToast({ title: (err && err.message) || '鱼缸加载失败', icon: 'none' })
      })
  },

  // ---------------- 信息卡 ----------------
  showCard(rec) {
    const sp = getSpecies(rec.fishName)
    this.setData({
      cardShow: true,
      card: {
        fishName: rec.fishName,
        pointName: rec.pointName || '未关联钓点',
        timeText: formatTime(rec.createdAtMs),
        n: rec.n || 1,
        color: sp.top,
        imageUrl: getFishIcon(rec.fishName),
        imageOk: true
      }
    })
  },

  closeCard() {
    if (this.data.cardShow) this.setData({ cardShow: false })
  },

  onCardClose() {
    this.closeCard()
    if (this.engine) this.engine.clearSelection()
  },

  onCardImgError() {
    this.setData({ 'card.imageOk': false })
  },

  // 点击 canvas：命中鱼则弹卡，空白处收起
  onCanvasTouch(e) {
    if (!this.engine) return
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0])
    if (!t) return
    const x = typeof t.x === 'number' ? t.x : t.clientX
    const y = typeof t.y === 'number' ? t.y : t.clientY
    if (typeof x !== 'number' || typeof y !== 'number') return
    this.engine.hitTest(x, y)
  },

  // ---------------- 跳转 ----------------
  goAddCatch() {
    wx.navigateTo({ url: '/pages/addCatch/addCatch' })
  },

  goFishLog() {
    wx.navigateTo({ url: '/pages/fishLog/fishLog' })
  }
})
