// ============================================================
// 鱼种图形：直接读取包内 images/fish/*.svg（与「记录渔获」同一图源）
// ------------------------------------------------------------
// canvas 2d 的 drawImage 对本地 SVG 支持不稳定，所以这里用
// FileSystemManager 读取 SVG 文本，解析出 path/circle 及其填充、描边，
// 再用 canvas 路径逐条绘制 —— 体型、花纹、颜色、线宽与图标完全一致。
// 25 个 SVG 共约 96KB，进入页面时解析一次并缓存，不增加包体积。
// ============================================================
const { FISH_ICON_BY_NAME } = require('../../config/fishImage')

const DEFAULT_VB_W = 320
const DEFAULT_VB_H = 160

const pathCache = {}
let artMap = null

function parseAttrs(str) {
  const out = {}
  const re = /([a-zA-Z-]+)="([^"]*)"/g
  let m = re.exec(str)
  while (m) {
    out[m[1]] = m[2]
    m = re.exec(str)
  }
  return out
}

// 解析 d 里的 M/L/C/Q/Z（含相对坐标），足矣覆盖现有图标
function parsePath(d) {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+/g) || []
  const cmds = []
  let i = 0
  while (i < tokens.length) {
    const letter = tokens[i]
    if (!/^[a-zA-Z]$/.test(letter)) { i++; continue }
    i++
    const op = letter.toUpperCase()
    const rel = letter !== op
    const n = op === 'M' || op === 'L' ? 2 : (op === 'C' ? 6 : (op === 'Q' ? 4 : 0))
    const nums = []
    for (let k = 0; k < n; k++) nums.push(parseFloat(tokens[i++]))
    cmds.push({ op: op, rel: rel, n: nums })
  }
  return cmds
}

function followPath(ctx, cmds) {
  let x = 0
  let y = 0
  cmds.forEach(function (c) {
    const n = c.n
    if (c.op === 'M') {
      if (c.rel) { x += n[0]; y += n[1] } else { x = n[0]; y = n[1] }
      ctx.moveTo(x, y)
    } else if (c.op === 'L') {
      if (c.rel) { x += n[0]; y += n[1] } else { x = n[0]; y = n[1] }
      ctx.lineTo(x, y)
    } else if (c.op === 'C') {
      const c1x = c.rel ? x + n[0] : n[0]
      const c1y = c.rel ? y + n[1] : n[1]
      const c2x = c.rel ? x + n[2] : n[2]
      const c2y = c.rel ? y + n[3] : n[3]
      const ex = c.rel ? x + n[4] : n[4]
      const ey = c.rel ? y + n[5] : n[5]
      ctx.bezierCurveTo(c1x, c1y, c2x, c2y, ex, ey)
      x = ex; y = ey
    } else if (c.op === 'Q') {
      const cx = c.rel ? x + n[0] : n[0]
      const cy = c.rel ? y + n[1] : n[1]
      const ex = c.rel ? x + n[2] : n[2]
      const ey = c.rel ? y + n[3] : n[3]
      ctx.quadraticCurveTo(cx, cy, ex, ey)
      x = ex; y = ey
    } else if (c.op === 'Z') {
      ctx.closePath()
    }
  })
}

// 路径包围盒（控制点也计入，宁可略大，用于尾鳍语义判定）
function pathBbox(cmds) {
  let x = 0
  let y = 0
  const b = { minX: 1e9, minY: 1e9, maxX: -1e9, maxY: -1e9 }
  function put(px, py) {
    if (px < b.minX) b.minX = px
    if (px > b.maxX) b.maxX = px
    if (py < b.minY) b.minY = py
    if (py > b.maxY) b.maxY = py
  }
  cmds.forEach(function (c) {
    const n = c.n
    if (c.op === 'M' || c.op === 'L') {
      if (c.rel) { x += n[0]; y += n[1] } else { x = n[0]; y = n[1] }
      put(x, y)
    } else if (c.op === 'C') {
      const ax = c.rel ? x + n[0] : n[0]
      const ay = c.rel ? y + n[1] : n[1]
      const bx = c.rel ? x + n[2] : n[2]
      const by = c.rel ? y + n[3] : n[3]
      const ex = c.rel ? x + n[4] : n[4]
      const ey = c.rel ? y + n[5] : n[5]
      put(ax, ay); put(bx, by); put(ex, ey)
      x = ex; y = ey
    } else if (c.op === 'Q') {
      const cxq = c.rel ? x + n[0] : n[0]
      const cyq = c.rel ? y + n[1] : n[1]
      const ex = c.rel ? x + n[2] : n[2]
      const ey = c.rel ? y + n[3] : n[3]
      put(cxq, cyq); put(ex, ey)
      x = ex; y = ey
    }
  })
  return b
}

function shapeBbox(shape) {
  if (shape.kind === 'circle') {
    return {
      minX: shape.cx - shape.r, maxX: shape.cx + shape.r,
      minY: shape.cy - shape.r, maxY: shape.cy + shape.r
    }
  }
  if (!shape.cmds || !shape.cmds.length) return null
  return pathBbox(shape.cmds)
}

function isClosed(shape) {
  if (shape.kind === 'circle') return true
  return !!(shape.cmds && shape.cmds.some(function (c) { return c.op === 'Z' }))
}

// ------------------------------------------------------------
// 尾鳍语义判定（启发式）
// 素材约定：鱼头朝左、尾鳍在最右侧，通常是一条闭合的扇形/叉形 path。
// 判定：最大闭合形状 = 主体；其余闭合形状中，落在右侧（maxX ≥ 0.76 W）、
// 有一定高度、宽度不超过 1/3 画板、且明显伸出主体右缘的，标记为尾鳍。
// 判不出来就返回 null，调用方回退到整鱼剪切近似，绝不丢部件/变形。
// ------------------------------------------------------------
function detectTail(shapes, vbW, vbH) {
  let body = null
  let bodyArea = -1
  shapes.forEach(function (s) {
    if (!s.bbox || !isClosed(s)) return
    const area = (s.bbox.maxX - s.bbox.minX) * (s.bbox.maxY - s.bbox.minY)
    if (area > bodyArea) { bodyArea = area; body = s }
  })
  if (!body) return null

  const cands = []
  shapes.forEach(function (s, i) {
    if (!s.bbox || s === body || !isClosed(s)) return
    const w = s.bbox.maxX - s.bbox.minX
    const h = s.bbox.maxY - s.bbox.minY
    if (s.bbox.maxX >= vbW * 0.76 && s.bbox.minX >= vbW * 0.55 &&
        w <= vbW * 0.36 && h >= vbH * 0.18) {
      cands.push({ s: s, i: i })
    }
  })
  if (!cands.length) return null

  const tailMaxX = Math.max.apply(null, cands.map(function (c) { return c.s.bbox.maxX }))
  // 尾鳍必须真正伸出主体右缘，否则可能只是体侧花纹
  if (tailMaxX < body.bbox.maxX + vbW * 0.02) return null

  let minX = 1e9, minY = 1e9, maxY = -1e9
  cands.forEach(function (c) {
    if (c.s.bbox.minX < minX) minX = c.s.bbox.minX
    if (c.s.bbox.minY < minY) minY = c.s.bbox.minY
    if (c.s.bbox.maxY > maxY) maxY = c.s.bbox.maxY
  })
  cands.forEach(function (c) { c.s.isTail = true })
  return {
    idx: cands.map(function (c) { return c.i }),
    pivot: { x: minX, y: (minY + maxY) / 2 }
  }
}

function parseSvg(text) {
  const vb = /viewBox="([^"]*)"/.exec(text)
  let vbW = DEFAULT_VB_W
  let vbH = DEFAULT_VB_H
  if (vb) {
    const parts = vb[1].trim().split(/\s+/).map(Number)
    if (parts.length === 4) { vbW = parts[2]; vbH = parts[3] }
  }
  const base = {}
  const g = /<g([^>]*)>/.exec(text)
  if (g) Object.assign(base, parseAttrs(g[1]))

  const shapes = []
  const re = /<(path|circle)([^>]*?)\/?>/g
  let m = re.exec(text)
  while (m) {
    const tag = m[1]
    const merged = Object.assign({}, base, parseAttrs(m[2]))
    const fill = merged.fill || '#000000'
    const stroke = merged.stroke && merged.stroke !== 'none' ? merged.stroke : null
    const shape = {
      kind: tag,
      fill: fill === 'none' ? null : fill,
      stroke: stroke,
      sw: parseFloat(merged['stroke-width'] || '1'),
      opacity: parseFloat(merged.opacity || '1')
    }
    if (tag === 'path') {
      shape.cmds = parsePath(merged.d || '')
    } else {
      shape.cx = parseFloat(merged.cx || '0')
      shape.cy = parseFloat(merged.cy || '0')
      shape.r = parseFloat(merged.r || '0')
    }
    if (shape.cmds ? shape.cmds.length : shape.r > 0) {
      shape.bbox = shapeBbox(shape)
      shape.closed = isClosed(shape)
      if (shape.closed) shape.isTail = false
      shapes.push(shape)
    }
    m = re.exec(text)
  }
  // 尾鳍语义标记：判不出来就是 null，绘制时自然回退整鱼剪切
  const tail = detectTail(shapes, vbW, vbH)
  return { vbW: vbW, vbH: vbH, base: base, shapes: shapes, tail: tail }
}

// 读取全部鱼种图标（按图标路径去重，白条/鲦鱼共用一张图）
function loadArt() {
  if (artMap) return artMap
  artMap = {}
  const fs = wx.getFileSystemManager()
  const pathToArt = {}
  Object.keys(FISH_ICON_BY_NAME).forEach(function (name) {
    const icon = FISH_ICON_BY_NAME[name]
    if (!icon) return
    if (!pathToArt[icon]) {
      try {
        pathToArt[icon] = parseSvg(fs.readFileSync(icon, 'utf8'))
      } catch (e) {
        console.warn('[fishTank] 读取图失败', icon, e && (e.errMsg || e.message))
        pathToArt[icon] = null
      }
    }
    if (pathToArt[icon]) artMap[name] = pathToArt[icon]
  })
  return artMap
}

// 在已经变换好的坐标系里绘制一只鱼（viewBox 原点由调用方平移）
// opts: { tailAngle, shearK, shearPivotX }
//  - 识别到尾鳍：尾鳍单独绕尾椎旋转 tailAngle，其余部件做轻微体剪切
//  - 未识别到尾鳍：全部部件按原剪切近似，画面不变形、不丢件
function drawArt(ctx, art, alpha, opts) {
  if (!art || !art.shapes.length) return
  const a = alpha == null ? 1 : alpha
  const tail = art.tail
  const shearK = opts && opts.shearK ? opts.shearK : 0
  const shearPivotX = opts && opts.shearPivotX != null ? opts.shearPivotX : 0
  const tailAngle = opts && opts.tailAngle ? opts.tailAngle : 0
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  art.shapes.forEach(function (s) {
    ctx.save()
    if (tail && s.isTail) {
      if (tailAngle) {
        ctx.translate(tail.pivot.x, tail.pivot.y)
        ctx.rotate(tailAngle)
        ctx.translate(-tail.pivot.x, -tail.pivot.y)
      }
    } else if (shearK) {
      ctx.transform(1, shearK, 0, 1, 0, -shearPivotX * shearK)
    }
    ctx.globalAlpha = a * s.opacity
    ctx.beginPath()
    if (s.kind === 'circle') {
      ctx.arc(s.cx, s.cy, s.r, 0, Math.PI * 2)
    } else {
      followPath(ctx, s.cmds)
    }
    if (s.fill) {
      ctx.fillStyle = s.fill
      ctx.fill()
    }
    if (s.stroke) {
      ctx.strokeStyle = s.stroke
      ctx.lineWidth = s.sw
      ctx.stroke()
    }
    ctx.restore()
  })
  ctx.restore()
}

function getArt(art, name) {
  return (art && (art[name] || art['其他'])) || null
}

module.exports = {
  loadArt,
  drawArt,
  getArt,
  parseSvg,
  detectTail,
  shapeBbox
}
