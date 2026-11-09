// ============================================================
// 鱼缸里的鱼种运动参数（鱼体图形来自 images/fish/*.svg，同一图源）
// ------------------------------------------------------------
// name 与 config/fish.js 的 FISH_SPECIES 对齐；未列出的鱼种回退「其他」
// len    体长（逻辑像素，会再乘以景深缩放）
// speed  基础游速（不同鱼种游速不同）
// top    后备色（信息卡缩略图加载失败时用作色点）
// ============================================================

const SPECIES = {
  鲫鱼: { len: 54, speed: 0.80, top: '#6d7b52' },
  鲤鱼: { len: 68, speed: 0.75, top: '#8a6d3a' },
  草鱼: { len: 88, speed: 1.00, top: '#5b7a44' },
  青鱼: { len: 84, speed: 0.85, top: '#3d5a52' },
  鲢鳙: { len: 80, speed: 0.90, top: '#63758a' },
  黑鱼: { len: 82, speed: 0.55, top: '#2f3b34' },
  翘嘴: { len: 76, speed: 1.10, top: '#8ca4b2' },
  马口: { len: 48, speed: 1.25, top: '#8b7f5c' },
  罗非: { len: 58, speed: 0.80, top: '#5f6e63' },
  鲶鱼: { len: 78, speed: 0.60, top: '#4a4a42' },
  黄颡鱼: { len: 54, speed: 0.60, top: '#8a723e' },
  白条: { len: 42, speed: 1.40, top: '#95a67e' },
  鳜鱼: { len: 62, speed: 0.65, top: '#8c7a48' },
  鲈鱼: { len: 64, speed: 0.90, top: '#5f7358' },
  鳊鱼: { len: 58, speed: 0.85, top: '#8fa4b4' },
  鲦鱼: { len: 40, speed: 1.35, top: '#9aa88c' },
  红尾: { len: 56, speed: 1.00, top: '#8f9aa2' },
  鳡鱼: { len: 90, speed: 1.15, top: '#7c8587' },
  鳙鱼: { len: 80, speed: 0.85, top: '#4f5f70' },
  黄尾鲴: { len: 54, speed: 0.95, top: '#9c8c52' },
  蒙古鲌: { len: 70, speed: 1.05, top: '#a58a8e' },
  鳑鲏: { len: 36, speed: 1.00, top: '#70869c' },
  鲮鱼: { len: 52, speed: 0.85, top: '#7d8160' },
  青梢: { len: 62, speed: 1.00, top: '#5f8080' },
  其他: { len: 56, speed: 0.80, top: '#7d8584' }
}

function getSpecies(name) {
  return SPECIES[name] || SPECIES['其他']
}

module.exports = {
  SPECIES,
  getSpecies
}
