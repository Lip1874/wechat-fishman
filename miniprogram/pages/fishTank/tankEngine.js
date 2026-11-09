// ============================================================
// 电子鱼缸动画引擎（Canvas 2D）
// ------------------------------------------------------------
// - 鱼的体型/花纹/配色直接来自包内 images/fish/*.svg（svgFish.js 解析后
//   用路径绘制），与「记录渔获」图标同一图源；这里只负责运动、景深与鳍摆
// - 静态背景（水体 / 水草 / 沙底 / 石头）每帧重绘，渐变对象缓存复用；
//   不使用 offscreen canvas（devtools 中对 createOffscreenCanvas 支持不稳定）
// - 性能：dpr 由调用方限制在 1.5；鱼数上限 60；连续两个 0.5s 窗口
//   低于 45fps 自动降级（减光束 / 减气泡 / 光斑 / 压到 40 条）
// ============================================================

const { getSpecies } = require('./species')
const { drawArt, getArt } = require('./svgFish')

const T = {
  waterTop: '#f2fbfd',
  waterMid: '#c8ecf5',
  waterDeep: '#8fd3e3',
  sandHi: '#f7efd8',
  sandLo: '#e4d7b6',
  plantA: '#5cb184',
  plantB: '#3d8f63',
  rock: '#b3c6bd',
  beam: 'rgba(255, 255, 255, 0.10)',
  surface: 'rgba(255, 255, 255, 0.92)',
  surface2: 'rgba(255, 255, 255, 0.38)',
  bubble: 'rgba(255, 255, 255, 0.8)',
  vignette: 'rgba(40, 120, 135, 0.18)'
}

const MAX_FISH = 60
const LOW_FISH = 40

function rand(a, b) { return a + Math.random() * (b - a) }
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v) }

function quadPoint(p0, p1, p2, t) {
  const mt = 1 - t
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y
  }
}

// ------------------------------------------------------------
// 独立泳道：Catmull-Rom 采样 → 累积弧长 → 按弧长推进
// 每条鱼一条形状随机的泳道；末端用一段浅弧自然折返，
// 新泳道从端点切线续接，保证位置与朝向连续（不硬折返）。
// ------------------------------------------------------------
const LANE_TOP = 110

function catmullAt(p0, p1, p2, p3, t) {
  const t2 = t * t
  const t3 = t2 * t
  return {
    x: 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t +
      (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
      (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    y: 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t +
      (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
      (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3)
  }
}

// 控制点 → 等距采样（约 8px 一个点）并累计弧长
function sampleLane(pts) {
  const ext = [pts[0]].concat(pts, [pts[pts.length - 1]])
  const xs = []
  const ys = []
  const ls = []
  let len = 0
  for (let i = 0; i + 3 < ext.length; i++) {
    const p0 = ext[i]
    const p1 = ext[i + 1]
    const p2 = ext[i + 2]
    const p3 = ext[i + 3]
    const chord = Math.max(1, Math.sqrt((p2.x - p1.x) * (p2.x - p1.x) + (p2.y - p1.y) * (p2.y - p1.y)))
    const steps = clamp(Math.round(chord / 8), 3, 24)
    for (let k = 0; k < steps; k++) {
      const p = catmullAt(p0, p1, p2, p3, k / steps)
      if (xs.length) {
        len += Math.sqrt((p.x - xs[xs.length - 1]) * (p.x - xs[xs.length - 1]) +
          (p.y - ys[ys.length - 1]) * (p.y - ys[ys.length - 1]))
      }
      xs.push(p.x)
      ys.push(p.y)
      ls.push(len)
    }
  }
  return { xs: xs, ys: ys, ls: ls, len: len, n: xs.length }
}

// 弧长 s 处的位置 + 单位切线（切线取前后各 3 个采样，抑制抖动）
function laneAt(lane, s, hint) {
  let i = hint || 0
  if (i > lane.n - 2) i = 0
  while (i < lane.n - 2 && lane.ls[i + 1] <= s) i++
  while (i > 0 && lane.ls[i] > s) i--
  const a = lane.ls[i]
  const b = lane.ls[i + 1]
  const u = b > a ? (s - a) / (b - a) : 0
  const x = lane.xs[i] + (lane.xs[i + 1] - lane.xs[i]) * u
  const y = lane.ys[i] + (lane.ys[i + 1] - lane.ys[i]) * u
  const j = Math.min(lane.n - 1, i + 3)
  const h = Math.max(0, i - 3)
  const dx = lane.xs[j] - lane.xs[h]
  const dy = lane.ys[j] - lane.ys[h]
  const dl = Math.sqrt(dx * dx + dy * dy) || 1
  return { x: x, y: y, tx: dx / dl, ty: dy / dl, idx: i }
}

function createEngine(opts) {
  const canvas = opts.canvas
  const ctx = opts.ctx
  const W = opts.width
  const H = opts.height
  const dpr = opts.dpr
  const onFps = opts.onFps
  const onSelect = opts.onSelect
  const artMap = opts.art || {}

  let fish = []
  let bubbles = []
  let plants = []
  let pebbles = []
  let rocks = []
  let bgGrads = null
  let vignette = null
  let quality = 1
  let lowStreak = 0
  let time = 0
  let lastTs = null
  let frames = 0
  let fpsAcc = 0
  let running = false
  let rafId = null
  let destroyed = false
  let selected = null
  let ripples = []

  // ---------------- 布局与静态背景 ----------------
  function layoutProps() {
    plants = []
    const count = 9
    for (let i = 0; i < count; i++) {
      plants.push({
        x: W * (0.04 + i / count * 0.94) + rand(-8, 8),
        h: rand(90, 230) * (H / 812),
        lean: rand(-26, 26),
        width: rand(2, 5),
        tone: i % 2 ? T.plantA : T.plantB
      })
    }
    pebbles = []
    for (let j = 0; j < 12; j++) {
      pebbles.push({
        x: rand(0, W),
        y: H - rand(20, 62),
        rx: rand(5, 16),
        ry: rand(3, 7),
        a: rand(0.10, 0.22)
      })
    }
    rocks = [
      { x: W * 0.14, y: H - 46, rx: 58, ry: 34 },
      { x: W * 0.72, y: H - 38, rx: 52, ry: 26 },
      { x: W * 0.92, y: H - 52, rx: 34, ry: 22 }
    ]
  }

  function ensureBgGrads(g) {
    if (bgGrads) return bgGrads
    const water = g.createLinearGradient(0, 0, 0, H)
    water.addColorStop(0, T.waterTop)
    water.addColorStop(0.42, T.waterMid)
    water.addColorStop(1, T.waterDeep)
    const sand = g.createLinearGradient(0, H - 80, 0, H)
    sand.addColorStop(0, T.sandHi)
    sand.addColorStop(1, T.sandLo)
    const edges = g.createLinearGradient(0, 0, W, 0)
    edges.addColorStop(0, 'rgba(20, 80, 90, 0.14)')
    edges.addColorStop(0.04, 'rgba(20, 80, 90, 0)')
    edges.addColorStop(0.96, 'rgba(20, 80, 90, 0)')
    edges.addColorStop(1, 'rgba(20, 80, 90, 0.14)')
    bgGrads = { water: water, sand: sand, edges: edges }
    return bgGrads
  }

  function paintBackground(g) {
    const grads = ensureBgGrads(g)
    g.fillStyle = grads.water
    g.fillRect(0, 0, W, H)

    // 背玻璃竖纹
    for (let i = 0; i < 6; i++) {
      g.fillStyle = 'rgba(255,255,255,0.018)'
      g.fillRect(W * (0.08 + i * 0.16), 0, 18, H)
    }

    // 远景礁石
    g.fillStyle = 'rgba(6, 34, 36, 0.55)'
    g.beginPath()
    g.ellipse(W * 0.28, H - 40, 120, 78, 0, 0, Math.PI * 2)
    g.fill()
    g.beginPath()
    g.ellipse(W * 0.86, H - 30, 100, 64, 0, 0, Math.PI * 2)
    g.fill()

    // 水草
    plants.forEach(function (p) {
      const p0 = { x: p.x, y: H - 66 }
      const p1 = { x: p.x + p.lean * 0.35, y: H - 66 - p.h * 0.55 }
      const p2 = { x: p.x + p.lean, y: H - 66 - p.h }
      g.beginPath()
      g.moveTo(p0.x, p0.y)
      g.quadraticCurveTo(p1.x, p1.y, p2.x, p2.y)
      g.strokeStyle = p.tone
      g.lineWidth = p.width
      g.stroke()

      for (let k = 3; k < 10; k++) {
        const t = k / 10
        const q = quadPoint(p0, p1, p2, t)
        const side = k % 2 ? 1 : -1
        g.save()
        g.translate(q.x, q.y)
        g.rotate(side * (0.6 + p.lean / 60))
        g.beginPath()
        g.ellipse(side * 9, -2, 13, 3.4, 0, 0, Math.PI * 2)
        g.fillStyle = p.tone
        g.globalAlpha = 0.85
        g.fill()
        g.restore()
      }
    })

    // 石头
    rocks.forEach(function (r) {
      const rg = g.createRadialGradient(r.x - r.rx * 0.3, r.y - r.ry * 0.6, 4, r.x, r.y, r.rx)
      rg.addColorStop(0, '#cfe0da')
      rg.addColorStop(1, T.rock)
      g.fillStyle = rg
      g.beginPath()
      g.ellipse(r.x, r.y, r.rx, r.ry, 0, 0, Math.PI * 2)
      g.fill()
    })

    // 底沙
    g.beginPath()
    g.moveTo(0, H)
    g.lineTo(0, H - 70)
    for (let x = 0; x <= W; x += 30) {
      g.lineTo(x, H - 70 + Math.sin(x * 0.028) * 7 + Math.sin(x * 0.08) * 3)
    }
    g.lineTo(W, H)
    g.closePath()
    g.fillStyle = grads.sand
    g.fill()

    // 鹅卵石
    pebbles.forEach(function (p) {
      g.fillStyle = 'rgba(120, 150, 140, ' + p.a + ')'
      g.beginPath()
      g.ellipse(p.x, p.y, p.rx, p.ry, 0, 0, Math.PI * 2)
      g.fill()
    })

    // 玻璃反光（静态，直接画进背景层）
    g.save()
    g.globalAlpha = 0.10
    g.fillStyle = '#ffffff'
    g.beginPath()
    g.moveTo(0, 0)
    g.lineTo(W * 0.30, 0)
    g.lineTo(W * 0.04, H)
    g.lineTo(0, H)
    g.closePath()
    g.fill()
    g.globalAlpha = 0.06
    g.beginPath()
    g.moveTo(W * 0.38, 0)
    g.lineTo(W * 0.46, 0)
    g.lineTo(W * 0.18, H)
    g.lineTo(W * 0.10, H)
    g.closePath()
    g.fill()
    g.restore()

    // 玻璃内侧边缘暗角
    g.fillStyle = grads.edges
    g.fillRect(0, 0, W, H)
  }

  function buildVignette() {
    vignette = ctx.createRadialGradient(W * 0.5, H * 0.42, W * 0.18, W * 0.5, H * 0.5, W * 1.05)
    vignette.addColorStop(0, 'rgba(0,0,0,0)')
    vignette.addColorStop(1, T.vignette)
  }

  // ---------------- 鱼 ----------------
  // 泳道生成：起点 + 初始切线 → 中间漫步点 → 末端浅弧折返
  // 每条泳道的漫步幅度、折返半径/方向都随机，避免所有鱼同一套形状
  function buildLane(x0, y0, ang) {
    const margin = 44
    const bottom = Math.max(150, H - 150)
    const dirX = Math.cos(ang) >= 0 ? 1 : -1
    const endEdge = dirX > 0 ? W - margin : margin
    const turnR = rand(38, 62)
    const turnD = rand(20, 46)
    let yEdge = clamp(y0, LANE_TOP + turnD + 8, bottom - turnD - 8)
    let yDir = Math.random() < 0.5 ? -1 : 1
    if (yEdge + yDir * turnD > bottom - 10) yDir = -1
    if (yEdge + yDir * turnD < LANE_TOP + 6) yDir = 1

    const pts = [{ x: x0, y: y0 }]
    // 首点沿当前切线延伸 34px：新旧泳道在交接处切线一致
    pts.push({
      x: x0 + Math.cos(ang) * 34,
      y: clamp(y0 + Math.sin(ang) * 34, LANE_TOP, bottom)
    })

    // 中间漫步点：让每条鱼的泳道高度曲线不同
    const midCount = 3 + Math.floor(Math.random() * 3)
    const midEndX = endEdge - dirX * turnR * 2.1
    let wy = yEdge
    for (let i = 1; i <= midCount; i++) {
      const tt = i / (midCount + 1)
      wy += rand(-24, 24)
      wy = clamp(wy, LANE_TOP, bottom)
      pts.push({ x: x0 + (midEndX - x0) * tt, y: wy })
      if (i === midCount) yEdge = wy
    }
    // 末端折返弧：贴边 → 拐回，出口切线朝回程方向
    pts.push({ x: endEdge - dirX * turnR * 1.1, y: yEdge + yDir * turnD * 0.18 })
    pts.push({ x: endEdge, y: yEdge + yDir * turnD * 0.42 })
    pts.push({ x: endEdge - dirX * turnR, y: yEdge + yDir * turnD })
    return sampleLane(pts)
  }

  function makeFish(item) {
    const sp = getSpecies(item.fishName)
    const depth = Math.random()
    // 巡航速度带景深差：后景慢、前景快，形成层间视差
    const cruise = sp.speed * (8 + depth * 36)
    const dir0 = Math.random() < 0.5 ? -1 : 1
    // 起始位置留出足够的泳道行程，避免一出生就贴边折返
    const x0 = dir0 > 0 ? rand(60, Math.max(80, W * 0.55)) : rand(W * 0.45, Math.max(80, W - 60))
    const y0 = rand(120, Math.max(180, H - 150))
    const lane = buildLane(x0, y0, dir0 > 0 ? 0 : Math.PI)
    const f = {
      id: item.id,
      rec: item,
      sp: sp,
      len: sp.len,
      // 图标 viewBox 为 2:1，保持同一比例
      h: sp.len / 2,
      x: x0,
      y: y0,
      dir: dir0,
      vdir: dir0,
      lane: lane,
      s: 0,
      laneIdx: 0,
      yLift: 0,
      depth: depth,
      scale: 0.70 + depth * 0.55,
      alpha: 0.55 + depth * 0.45,
      cruise: cruise,
      curSpeed: cruise * rand(0.65, 0.95),
      speedTarget: cruise,
      speedRatio: 1,
      activity: 'cruise',
      stateTimer: rand(0.6, 3.6),
      startle: 0,
      phase: rand(0, Math.PI * 2),
      bobAmp: rand(5, 18) * (1 + depth * 0.18),
      bobSpeed: rand(0.45, 1.1),
      wagPhase: rand(0, Math.PI * 2),
      wagSpeed: 3.0 + Math.random() * 2.2,
      // 尾鳍相位落后身体 60-90°（1.05-1.5rad）
      tailLag: rand(1.05, 1.5),
      wag: 0,
      wagAmp: 1,
      squash: 1,
      bank: 0,
      pitch: 0,
      tilt: 0,
      selected: false,
      hitRx: 40,
      hitRy: 18
    }
    return f
  }

  // 行为状态机：巡航 / 滑行 / 停驻 / 犹豫。让每条鱼有自己的节奏，
  // 不再全体匀速同向扫过；方向的自然反转交给泳道末端折返弧。
  function pickState(f) {
    const r = Math.random()
    if (r < 0.18) {
      f.activity = 'rest'
      f.stateTimer = rand(0.8, 2.8)
      f.speedTarget = rand(1.5, 6)
    } else if (r < 0.44) {
      f.activity = 'glide'
      f.stateTimer = rand(1.2, 3.2)
      f.speedTarget = f.cruise * rand(0.50, 0.85)
    } else if (r < 0.88) {
      f.activity = 'cruise'
      f.stateTimer = rand(2.2, 5.5)
      f.speedTarget = f.cruise * rand(1.0, 1.18)
    } else {
      // 短暂减速“犹豫”段（不再原地硬调头）
      f.activity = 'turn'
      f.stateTimer = rand(0.9, 1.6)
      f.speedTarget = f.cruise * 0.72
    }
  }

  function makeBubbles(n) {
    const arr = []
    for (let i = 0; i < n; i++) arr.push(newBubble(true))
    return arr
  }

  function newBubble(spread) {
    const r = rand(1.2, 5.4)
    return {
      x: rand(16, Math.max(20, W - 16)),
      y: spread ? rand(110, H - 80) : rand(H - 100, H - 40),
      r: r,
      // 大气泡升得更快，避免所有气泡同一节奏
      vy: 12 + r * 5.2 + rand(0, 10),
      phase: rand(0, Math.PI * 2),
      sway: rand(3, 12),
      // 随机间隔：气泡成串上升，不再是均匀节拍
      delay: spread ? 0 : rand(0.1, 1.6)
    }
  }

  function setFish(items) {
    const list = (items || []).slice(0, MAX_FISH)
    const prev = {}
    fish.forEach(function (f) { prev[f.id] = f })
    fish = list.map(function (item) {
      const old = prev[item.id]
      if (old) {
        old.rec = item
        old.sp = getSpecies(item.fishName)
        old.len = old.sp.len
        old.h = old.len / 2
        return old
      }
      return makeFish(item)
    })
    if (selected && !fish.some(function (f) { return f.selected })) selected = null
  }

  // ---------------- 动画 ----------------
  // 每条鱼：状态机决定目标速度 → 沿泳道弧长推进（末端缓入/缓出）
  // → 切线求朝向与俯仰 → 摆尾相位（尾鳍另带相位延迟）
  function update(dt, t) {
    fish.forEach(function (f) {
      // 被选中时减速悬停，方便查看信息卡
      if (f.selected) f.speedTarget = Math.min(f.speedTarget, f.cruise * 0.4)

      // 受惊：短时冲刺 + 摆尾加快，随时间衰减
      if (f.startle > 0) {
        f.startle = Math.max(0, f.startle - dt * 1.5)
        f.speedTarget = Math.max(f.speedTarget, f.cruise * (1.5 + f.startle * 1.5))
      }

      f.stateTimer -= dt
      if (f.stateTimer <= 0) pickState(f)

      // 泳道末端缓入：提前轻减速，交接时再缓出，避免贴着边缘硬折
      if (!f.lane) f.lane = buildLane(f.x, f.y, f.dir > 0 ? 0 : Math.PI)
      const remain = f.lane.len - f.s
      if (remain < 100) f.speedTarget = Math.min(f.speedTarget, f.cruise * 0.72)
      if (remain < 40) f.speedTarget = Math.min(f.speedTarget, f.cruise * 0.52)

      // 速度缓动：减速更柔和，加速更利落
      const accel = f.speedTarget > f.curSpeed ? 2.2 : 3.4
      f.curSpeed += (f.speedTarget - f.curSpeed) * Math.min(1, dt * accel)
      if (f.curSpeed < 0.5) f.curSpeed = 0.5
      f.speedRatio = Math.min(1.5, f.curSpeed / Math.max(1, f.cruise))

      // 沿弧长推进；走完则用端点切线续接新泳道（位置/朝向连续）
      f.s += f.curSpeed * dt
      if (f.s >= f.lane.len) {
        const lane = f.lane
        const li = lane.n - 1
        const a0 = Math.atan2(lane.ys[li] - lane.ys[li - 2], lane.xs[li] - lane.xs[li - 2])
        f.s = 0
        f.laneIdx = 0
        f.lane = buildLane(lane.xs[li], lane.ys[li], a0)
        f.curSpeed = Math.min(f.curSpeed, f.cruise * 0.55)
      }
      const p = laneAt(f.lane, f.s, f.laneIdx)
      f.laneIdx = p.idx
      f.x = p.x
      f.dir = p.tx >= 0 ? 1 : -1

      // 高度：泳道自身高度 + 呼吸浮动 + 受惊上浮（短暂后回落）
      const bobAmp = f.bobAmp * 0.55 * (f.activity === 'rest' ? 1.4 : 1)
      f.yLift += (0 - f.yLift) * Math.min(1, dt * 1.1)
      f.y = p.y + Math.sin(t * f.bobSpeed + f.phase) * bobAmp + f.yLift

      // 俯仰由切线斜率求出，限幅避免 2D 侧视被竖起来
      const slope = Math.atan2(p.ty, Math.abs(p.tx) + 1e-6)
      const pitchTarget = clamp(-slope * 0.55, -0.14, 0.14)
      f.pitch += (pitchTarget - f.pitch) * Math.min(1, dt * 5)

      // 朝向缓动：调头过程中身体压扁（2D 转身的常用近似）
      f.vdir += (f.dir - f.vdir) * Math.min(1, dt * 4.2)
      if (Math.abs(f.vdir) < 0.02) f.vdir = f.dir < 0 ? -0.02 : 0.02
      const turnAmt = Math.abs(f.dir - f.vdir) * 0.5
      f.squash = 1 - turnAmt * 0.30

      // 倾斜：调头时轻微压弯 + 沿泳道爬升时的点头
      const bankTarget = (f.dir - f.vdir) * 0.16
      f.bank += (bankTarget - f.bank) * Math.min(1, dt * 3.2)
      f.tilt = Math.sin(t * f.bobSpeed + f.phase + 1.2) * 0.07 + f.bank + f.pitch

      // 摆尾：相位按当前速度推进，停驻时慢摆、受惊时快摆
      const spd = clamp(f.speedRatio, 0.15, 1.4)
      f.wagPhase += dt * f.wagSpeed * (0.35 + 0.65 * spd) * (1 + f.startle * 0.8)
      f.wag = Math.sin(f.wagPhase + f.phase * 0.5)
      f.wagAmp = Math.min(2.2, (0.35 + 0.85 * spd) * (1 + f.startle * 1.1))
    })

    // 点击受惊的涟漪
    for (let i = ripples.length - 1; i >= 0; i--) {
      ripples[i].t += dt
      if (ripples[i].t > 0.55) ripples.splice(i, 1)
    }

    const bubbleScale = quality < 1 ? 0.8 : 1
    bubbles.forEach(function (b) {
      if (b.delay > 0) {
        b.delay -= dt
        return
      }
      b.y -= b.vy * dt * bubbleScale
      b.vy += dt * 5   // 上升过程中略微加速
      b.x += Math.sin(t * 1.4 + b.phase) * b.sway * dt
      if (b.y < 92) {
        b.y = H - rand(14, 48)
        b.x = rand(12, Math.max(16, W - 12))
        b.r = rand(1.2, 5.4)
        b.vy = 12 + b.r * 5.2 + rand(0, 10)
        b.delay = rand(0.1, 1.6)
      }
    })
  }

  // ---------------- 绘制 ----------------
  // 鱼体直接用 SVG 图标路径绘制（同一图源），只额外做运动与摆尾
  function drawFish(f) {
    const art = getArt(artMap, f.rec.fishName)
    const L = f.len
    const h = f.h
    const alpha = f.alpha * (f.depth < 0.32 ? 0.55 : 1)

    ctx.save()
    ctx.translate(f.x, f.y)
    ctx.rotate(-f.tilt * f.vdir)
    // 图标头朝左：向右游时水平镜像，不做重绘；调头时按 squash 横向压扁
    // |vdir| 下限 0.34：避免正侧身瞬间被压成一条线，出现“鱼闪一下”的观感
    const facing = Math.abs(f.vdir) < 0.34 ? (f.vdir < 0 ? -0.34 : 0.34) : f.vdir
    ctx.scale(-facing * f.scale * f.squash, f.scale)
    if (art) {
      const s = L / art.vbW
      ctx.translate(-art.vbW * s * 0.5, -art.vbH * s * 0.5)
      ctx.scale(s, s)
      const spd = clamp(f.speedRatio, 0.15, 1.5)
      if (art.tail) {
        // 尾鳍以尾椎为支点单独摆动（相位落后身体 60-90°），
        // 身体只保留很轻的剪切波动
        const k = f.wag * f.wagAmp * 0.022
        const tailAngle = Math.sin(f.wagPhase - f.tailLag) *
          (0.08 + 0.26 * spd) * (1 + f.startle)
        drawArt(ctx, art, alpha, {
          shearK: k,
          shearPivotX: art.vbW * 0.20,
          tailAngle: tailAngle
        })
      } else {
        // 降级：识别不到尾鳍的图仍用整鱼剪切，形状/部件不受影响
        const k = f.wag * f.wagAmp * 0.05
        drawArt(ctx, art, alpha, {
          shearK: k,
          shearPivotX: art.vbW * 0.20
        })
      }
    }
    ctx.restore()

    // 折叠鱼：×N 标签
    if (f.rec.n > 1) {
      ctx.save()
      ctx.globalAlpha = Math.min(1, f.alpha + 0.15)
      ctx.fillStyle = 'rgba(16, 60, 68, 0.72)'
      ctx.font = 'bold 11px sans-serif'
      ctx.fillText('×' + f.rec.n, f.x + 12, f.y - Math.max(h * 0.9, 10) * f.scale - 4)
      ctx.restore()
    }

    // 选中环
    if (f.selected) {
      const pulse = 0.5 + 0.5 * Math.sin(time * 3)
      ctx.beginPath()
      ctx.ellipse(f.x, f.y, L * 0.56 * f.scale + 6, Math.max(h * 0.72, 12) * f.scale + 6, 0, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(15, 158, 148, ' + (0.40 + pulse * 0.35) + ')'
      ctx.lineWidth = 1.4
      ctx.stroke()
    }

    // 命中区域（屏幕坐标）
    f.hitRx = L * 0.52 * f.scale
    f.hitRy = Math.max(h * 0.72, 10) * f.scale
  }

  function drawBeams(t) {
    ctx.save()
    ctx.globalCompositeOperation = 'lighter'
    const beams = quality < 1 ? 2 : 3
    // 三层同心光束：外层宽且淡、内层窄且亮，边缘逐级过渡，避免出现硬边“舞台灯光”
    const layers = [[1, 0.30], [0.62, 0.34], [0.30, 0.36]]
    for (let i = 0; i < beams; i++) {
      const cx = W * (0.22 + i * 0.3) + Math.sin(t * 0.16 + i * 2) * 26
      const g = ctx.createLinearGradient(cx, 80, cx, H * 0.78)
      g.addColorStop(0, T.beam)
      g.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = g
      for (let k = 0; k < layers.length; k++) {
        const s = layers[k][0]
        // 光束强弱缓慢呼吸，避免一片死光
        ctx.globalAlpha = layers[k][1] * (0.84 + 0.16 * Math.sin(t * 0.6 + i * 1.7))
        ctx.beginPath()
        ctx.moveTo(cx - 22 * s, 86)
        ctx.lineTo(cx + 26 * s, 86)
        ctx.lineTo(cx + 118 * s, H * 0.82)
        ctx.lineTo(cx - 66 * s, H * 0.82)
        ctx.closePath()
        ctx.fill()
      }
    }
    ctx.restore()
  }

  function drawSurface(t) {
    ctx.save()
    for (let k = 0; k < 2; k++) {
      ctx.beginPath()
      for (let x = 0; x <= W; x += 6) {
        const y = 96 + Math.sin(x * 0.022 + t * 1.05 + k * 0.9) * 4 + Math.sin(x * 0.055 - t * 0.75) * 2
        if (x === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.strokeStyle = k ? T.surface2 : T.surface
      ctx.lineWidth = k ? 3 : 1.2
      ctx.stroke()
    }

    ctx.globalCompositeOperation = 'lighter'
    const blobs = quality < 1 ? 2 : 4
    for (let j = 0; j < blobs; j++) {
      const gx = W * (0.2 + j * 0.22) + Math.sin(t * 0.35 + j * 1.7) * 26
      const gy = H - 84 + Math.cos(t * 0.5 + j) * 8
      const glow = 0.10 * (0.85 + 0.15 * Math.sin(t * 0.6 + j * 2.1))
      const rg = ctx.createRadialGradient(gx, gy, 2, gx, gy, 54)
      rg.addColorStop(0, 'rgba(160, 255, 240, ' + glow.toFixed(3) + ')')
      rg.addColorStop(1, 'rgba(160, 255, 240, 0)')
      ctx.fillStyle = rg
      ctx.beginPath()
      ctx.ellipse(gx, gy, 54, 16, 0, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  function drawBubbles() {
    ctx.save()
    bubbles.forEach(function (b, bi) {
      if (b.delay > 0) return
      if (quality < 1 && bi % 2) return
      ctx.beginPath()
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2)
      ctx.strokeStyle = T.bubble
      ctx.lineWidth = 0.9
      ctx.stroke()
      ctx.fillStyle = 'rgba(255,255,255,0.10)'
      ctx.fill()
      ctx.beginPath()
      ctx.arc(b.x - b.r * 0.32, b.y - b.r * 0.32, Math.max(0.7, b.r * 0.28), 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(255,255,255,0.55)'
      ctx.fill()
    })
    ctx.restore()
  }

  function drawFog() {
    ctx.fillStyle = vignette
    ctx.fillRect(0, 0, W, H)
    const fg = ctx.createLinearGradient(0, H * 0.55, 0, H)
    fg.addColorStop(0, 'rgba(30, 90, 100, 0)')
    fg.addColorStop(1, 'rgba(30, 90, 100, 0.28)')
    ctx.fillStyle = fg
    ctx.fillRect(0, H * 0.55, W, H * 0.45)
  }

  function render(t) {
    ctx.clearRect(0, 0, W, H)
    paintBackground(ctx)
    drawBeams(t)
    drawSurface(t)

    // 选中的鱼最后画，保证不被其他鱼压住
    let sorted = fish.slice().sort(function (a, b) {
      const sa = a.selected ? 1 : 0
      const sb = b.selected ? 1 : 0
      return sa - sb || a.depth - b.depth
    })
    if (quality < 1 && sorted.length > LOW_FISH) sorted = sorted.slice(0, LOW_FISH)
    sorted.forEach(function (f) { drawFish(f) })

    drawRipples()
    drawBubbles()
    drawFog()
  }

  // 点鱼受惊时的一圈扩散涟漪
  function drawRipples() {
    ripples.forEach(function (r) {
      const p = r.t / 0.55
      const rad = r.r * (1 + p * 1.4)
      ctx.beginPath()
      ctx.ellipse(r.x, r.y, rad, rad * 0.55, 0, 0, Math.PI * 2)
      ctx.strokeStyle = 'rgba(255, 255, 255, ' + (0.42 * (1 - p)).toFixed(3) + ')'
      ctx.lineWidth = 1.6 * (1 - p * 0.6)
      ctx.stroke()
    })
  }

  // ---------------- 主循环 ----------------
  function frame(ts) {
    if (!running || destroyed) return
    const now = ts || Date.now()
    if (!lastTs) lastTs = now
    let dt = Math.min(0.05, (now - lastTs) / 1000)
    lastTs = now
    time += dt

    frames++
    fpsAcc += dt
    if (fpsAcc >= 0.5) {
      const fps = Math.round(frames / fpsAcc)
      frames = 0
      fpsAcc = 0
      if (fps < 45) lowStreak++
      else lowStreak = 0
      if (lowStreak >= 2 && quality === 1) {
        quality = 0.6
        bubbles = makeBubbles(8)
      }
      if (onFps) onFps(fps, quality < 1)
    }

    update(dt, time)
    render(time)
    rafId = canvas.requestAnimationFrame(frame)
  }

  function start() {
    if (running || destroyed) return
    running = true
    lastTs = null
    frames = 0
    fpsAcc = 0
    rafId = canvas.requestAnimationFrame(frame)
  }

  function stop() {
    running = false
    if (rafId && canvas.cancelAnimationFrame) {
      canvas.cancelAnimationFrame(rafId)
    }
    rafId = null
  }

  function destroy() {
    stop()
    destroyed = true
  }

  function hitTest(x, y, silent) {
    let best = null
    let bestD = 1e9
    fish.forEach(function (f) {
      const dx = (x - f.x) / (f.hitRx || 40)
      const dy = (y - f.y) / (f.hitRy || 20)
      const d = dx * dx + dy * dy
      if (d < 1 && d < bestD) {
        bestD = d
        best = f
      }
    })
    if (best) {
      fish.forEach(function (f) { f.selected = false })
      best.selected = true
      selected = best
      // 受惊：短时冲刺 + 上浮 + 一圈涟漪（silent 为程序化探测，不触发）
      if (!silent) {
        best.startle = 1
        best.speedTarget = Math.max(best.speedTarget, best.cruise * 2.2)
        best.yLift = -rand(10, 34)
        ripples.push({
          x: best.x,
          y: best.y,
          t: 0,
          r: Math.max(best.len * 0.55 * best.scale, 16)
        })
      }
    } else if (!silent) {
      if (selected) selected.selected = false
      selected = null
    }
    if (onSelect) onSelect(best ? best.rec : null)
    return best
  }

  function clearSelection() {
    if (selected) selected.selected = false
    selected = null
  }

  function getQuality() { return quality }

  // ---------------- 初始化 ----------------
  layoutProps()
  buildVignette()
  bubbles = makeBubbles(16)

  return {
    setFish,
    start,
    stop,
    destroy,
    hitTest,
    clearSelection,
    getQuality,
    getFishCount: function () { return fish.length }
  }
}

module.exports = { createEngine }
