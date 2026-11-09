// ============================================================
// 鱼种图标映射（自绘 SVG 插画，文件在 /images/fish/{pinyin}.svg）
// ------------------------------------------------------------
// 说明：
//   - 白条与鲦鱼为同一种鱼（餐条/穿条），鲦鱼复用 baitiao.svg
//   - 「鲢鳙」按鲢绘制（银白小头），「鳙鱼」单独绘制（大头斑驳）
//   - 「其他」使用通用兜底图 qita.svg
//   - 缺图时回退 emoji，页面用 wx:if 判断 icon 是否为空
// ============================================================
const ICON_DIR = '/images/fish'
const FALLBACK_EMOJI = '🐟'

const FISH_PINYIN = {
  '鲫鱼': 'jiyu',
  '鲤鱼': 'liyu',
  '草鱼': 'caoyu',
  '青鱼': 'qingyu',
  '鲢鳙': 'lianyong',
  '黑鱼': 'heiyu',
  '翘嘴': 'qiaozui',
  '马口': 'makou',
  '罗非': 'luofei',
  '鲶鱼': 'nianyu',
  '黄颡鱼': 'huangsangyu',
  '白条': 'baitiao',
  '鳜鱼': 'guiyu',
  '鲈鱼': 'luyu',
  '鳊鱼': 'bianyu',
  '鲦鱼': 'baitiao',
  '红尾': 'hongwei',
  '鳡鱼': 'ganyu',
  '鳙鱼': 'yongyu',
  '黄尾鲴': 'huangweigu',
  '蒙古鲌': 'menggubo',
  '鳑鲏': 'pangpi',
  '鲮鱼': 'lingyu',
  '青梢': 'qingshao',
  '其他': 'qita'
}

const FISH_ICON_BY_NAME = {}
Object.keys(FISH_PINYIN).forEach(name => {
  FISH_ICON_BY_NAME[name] = ICON_DIR + '/' + FISH_PINYIN[name] + '.svg'
})

function getFishIcon(name) {
  return FISH_ICON_BY_NAME[name] || ''
}

function getFishEmoji() {
  return FALLBACK_EMOJI
}

// 给鱼种对象补上 icon（有图）与 iconEmoji（无图时的文字兜底）
function decorateFish(fish) {
  if (!fish) return null
  const icon = getFishIcon(fish.name)
  return Object.assign({}, fish, {
    icon,
    iconEmoji: icon ? '' : FALLBACK_EMOJI
  })
}

module.exports = {
  FISH_PINYIN,
  FISH_ICON_BY_NAME,
  FALLBACK_EMOJI,
  getFishIcon,
  getFishEmoji,
  decorateFish
}
