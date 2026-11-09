// ============================================================
// 鱼种共享配置（addCatch / fishLog 共用，避免两处清单不一致）
// ------------------------------------------------------------
// 字段：
//   name      入库鱼名（保存记录时写这个）
//   fullName  学名 / 展示全称
//   bg/stroke 卡片底色与图标描边（沿用现有浅色体系）
//   desc/tip  处理做法与现场提示
//   pinyin    全拼（搜索用，无声调）
//   abbr      拼音首字母（搜索用）
//   aliases   常见别名（搜索用）
//   isTarget  是否对象鱼（分类切换用）
// ============================================================

const FISH_SPECIES = [
  {
    name: '鲫鱼', fullName: '鲫鱼', bg: '#fde4dc', stroke: '#a04830',
    desc: '常见做法：鲫鱼豆腐汤、红烧鲫鱼', tip: '底层杂食，喜泥底水草边，早晚窗口明显。',
    pinyin: 'jiyu', abbr: 'jy', aliases: ['鲫瓜', '鲫壳子'], isTarget: false
  },
  {
    name: '鲤鱼', fullName: '鲤鱼', bg: '#fde2b6', stroke: '#a06a18',
    desc: '常见做法：糖醋鲤鱼、红烧鲤鱼', tip: '底栖拱泥觅食，对甜香发酵饵偏好明显。',
    pinyin: 'liyu', abbr: 'ly', aliases: ['鲤拐子'], isTarget: false
  },
  {
    name: '草鱼', fullName: '草鱼', bg: '#e6f4d8', stroke: '#5a8a30',
    desc: '常见做法：酸菜鱼、水煮鱼', tip: '草食性，高温季节活性高，喜嫩草、玉米粒。',
    pinyin: 'caoyu', abbr: 'cy', aliases: ['鲩鱼', '草鲩'], isTarget: false
  },
  {
    name: '青鱼', fullName: '青鱼', bg: '#cfe7d9', stroke: '#3a7a5a',
    desc: '常见做法：红烧青鱼、熏鱼', tip: '喜食螺蛳、河蚌，个体大，耐力强。',
    pinyin: 'qingyu', abbr: 'qy', aliases: ['螺蛳青'], isTarget: false
  },
  {
    name: '鲢鳙', fullName: '鲢鳙', bg: '#dde6f8', stroke: '#3a5aa0',
    desc: '常见做法：剁椒鱼头、鱼头豆腐汤', tip: '滤食性，高温溶氧充足时疯狂追饵。',
    pinyin: 'lianyong', abbr: 'ly', aliases: ['花鲢', '胖头'], isTarget: false
  },
  {
    name: '黑鱼', fullName: '乌鳢', bg: '#cfd6dc', stroke: '#2a3a48',
    desc: '常见做法：酸菜鱼、水煮鱼', tip: '伏击型掠食鱼，喜重草区，雷强最佳目标。',
    pinyin: 'heiyu', abbr: 'hy', aliases: ['乌鳢'], isTarget: true
  },
  {
    name: '翘嘴', fullName: '翘嘴鲌', bg: '#e2eafc', stroke: '#506ac0',
    desc: '常见做法：清蒸翘嘴、红烧翘嘴、糟溜鱼片', tip: '中上层掠食，早晚窗口明显，对亮片反应快。',
    pinyin: 'qiaozui', abbr: 'qz', aliases: ['翘嘴鲌', '鲌鱼'], isTarget: true
  },
  {
    name: '马口', fullName: '马口鱼', bg: '#fae2c8', stroke: '#a05828',
    desc: '常见做法：香煎、油炸', tip: '溪流代表鱼种，对急流与小亮片反应快。',
    pinyin: 'makou', abbr: 'mk', aliases: ['马口鱼'], isTarget: true
  },
  {
    name: '罗非', fullName: '罗非鱼', bg: '#fce0cc', stroke: '#b06a30',
    desc: '常见做法：清蒸、红烧', tip: '喜暖，南方常见，对腥味饵接受度高。',
    pinyin: 'luofei', abbr: 'lf', aliases: ['非洲鲫鱼'], isTarget: false
  },
  {
    name: '鲶鱼', fullName: '鲶鱼', bg: '#e0dccc', stroke: '#807040',
    desc: '常见做法：鲶鱼炖茄子', tip: '夜行性，喜昏暗环境，对腥臭饵敏感。',
    pinyin: 'nianyu', abbr: 'ny', aliases: ['胡子鲶'], isTarget: false
  },
  {
    name: '黄颡鱼', fullName: '黄颡鱼', bg: '#fde8c4', stroke: '#b07818',
    desc: '常见做法：黄辣丁汤、红烧', tip: '底栖，喜浑水，夜钓命中率更高。',
    pinyin: 'huangsangyu', abbr: 'hsy', aliases: ['黄辣丁', '昂刺'], isTarget: false
  },
  {
    name: '白条', fullName: '白条鱼', bg: '#eef5e2', stroke: '#7a9650',
    desc: '常见做法：香煎白条、油炸白条', tip: '中上层小体型，对反光亮片敏感，适合轻型装备。',
    pinyin: 'baitiao', abbr: 'bt', aliases: ['餐条', '游条'], isTarget: false
  },
  {
    name: '鳜鱼', fullName: '鳜鱼', bg: '#f6e8d6', stroke: '#9a6028',
    desc: '常见做法：清蒸鳜鱼', tip: '伏击型，喜石堆、倒树等结构区。',
    pinyin: 'guiyu', abbr: 'gy', aliases: ['桂鱼', '季花鱼'], isTarget: true
  },
  {
    name: '鲈鱼', fullName: '鲈鱼', bg: '#dde9ee', stroke: '#406a8a',
    desc: '常见做法：清蒸鲈鱼', tip: '掠食性，对拟饵反应积极，窗口期明显。',
    pinyin: 'luyu', abbr: 'ly', aliases: ['海鲈', '加州鲈'], isTarget: true
  },
  {
    name: '鳊鱼', fullName: '鳊鱼', bg: '#e0eef8', stroke: '#30689a',
    desc: '常见做法：清蒸、红烧', tip: '中下层，喜食嫩草、浮游生物。',
    pinyin: 'bianyu', abbr: 'by', aliases: ['武昌鱼'], isTarget: false
  },
  {
    name: '鲦鱼', fullName: '鲦鱼', bg: '#eaf3dc', stroke: '#7a9a30',
    desc: '常见做法：香煎', tip: '群居中上层，俗称“餐条”，适合微物。',
    pinyin: 'tiaoyu', abbr: 'ty', aliases: ['穿条'], isTarget: false
  },
  {
    name: '红尾', fullName: '红尾鲴', bg: '#fadcdc', stroke: '#a04038',
    desc: '常见做法：红烧', tip: '流水型鱼种，对红虫、蚯蚓偏好强。',
    pinyin: 'hongwei', abbr: 'hw', aliases: ['红尾鲴'], isTarget: true
  },
  {
    name: '鳡鱼', fullName: '鳡鱼', bg: '#dadce0', stroke: '#4a4a52',
    desc: '常见做法：鱼丸、熏鱼', tip: '顶级掠食者，巡游水面，需大水面搜索。',
    pinyin: 'ganyu', abbr: 'gy', aliases: ['鳡条', '水老虎'], isTarget: true
  },
  {
    name: '鳙鱼', fullName: '鳙鱼', bg: '#dce4f0', stroke: '#3a508a',
    desc: '常见做法：剁椒鱼头、鱼头汤', tip: '滤食性，喜大水面中上层，高温活性高。',
    pinyin: 'yongyu', abbr: 'yy', aliases: ['胖头鱼'], isTarget: false
  },
  {
    name: '黄尾鲴', fullName: '黄尾鲴', bg: '#fde8c0', stroke: '#a07a18',
    desc: '常见做法：红烧、干煎', tip: '刮食藻类，喜流水与硬底，小钩细线。',
    pinyin: 'huangweigu', abbr: 'hwg', aliases: ['黄尾'], isTarget: false
  },
  {
    name: '蒙古鲌', fullName: '蒙古红鲌', bg: '#f6dce0', stroke: '#a04050',
    desc: '常见做法：清蒸、红烧', tip: '中上层掠食，喜开阔水面，对亮片敏感。',
    pinyin: 'menggubo', abbr: 'mgb', aliases: ['蒙古红鲌'], isTarget: true
  },
  {
    name: '鳑鲏', fullName: '鳑鲏', bg: '#dce8de', stroke: '#508060',
    desc: '常见做法：油炸、香煎', tip: '小体型，喜水草与缓流，细线小钩。',
    pinyin: 'pangpi', abbr: 'pp', aliases: ['四方皮'], isTarget: false
  },
  {
    name: '鲮鱼', fullName: '鲮鱼', bg: '#f2ecd2', stroke: '#7a6a30',
    desc: '常见做法：豆豉鲮鱼、香煎', tip: '南方常见，喜暖水与底层，对腥香饵接受度高。',
    pinyin: 'lingyu', abbr: 'ly', aliases: ['土鲮'], isTarget: false
  },
  {
    name: '青梢', fullName: '青梢红鲌', bg: '#cfe7d9', stroke: '#3a7a5a',
    desc: '常见做法：干烧、清蒸', tip: '翘嘴近缘种，喜流水与开阔水面，活性高。',
    pinyin: 'qingshao', abbr: 'qs', aliases: ['青梢红鲌'], isTarget: true
  },
  {
    name: '其他', fullName: '其他鱼种', bg: '#ece9e3', stroke: '#7a7060',
    desc: '未列出的鱼种', tip: '可在备注中补充具体鱼种与特征。',
    pinyin: 'qita', abbr: 'qt', aliases: ['未列出'], isTarget: false
  }
]

// 默认常钓（方向 B：常钓置顶；后续如需用户自定义可改存本地）
const DEFAULT_FAVORITES = ['鲫鱼', '鲤鱼', '翘嘴', '草鱼', '鲈鱼']

// 浮层分类切换（淡水=全部，对象鱼=掠食性鱼种）
const FISH_CATEGORIES = [
  { key: 'all', label: '全部' },
  { key: 'fav', label: '常钓' },
  { key: 'target', label: '对象鱼' },
  { key: 'recent', label: '最近' }
]

function findFish(name) {
  if (!name) return null
  return FISH_SPECIES.find(f => f.name === name) || null
}

function normalizeQuery(q) {
  return String(q || '').toLowerCase().replace(/\s+/g, '')
}

// 搜索：名称 / 全称 / 全拼 / 首字母 / 别名
function searchFish(keyword) {
  const q = normalizeQuery(keyword)
  if (!q) return FISH_SPECIES.slice()
  return FISH_SPECIES.filter(f => {
    const hay = [
      f.name,
      f.fullName,
      f.pinyin,
      f.abbr,
      (f.aliases || []).join('')
    ].join('').toLowerCase()
    return hay.indexOf(q) > -1
  })
}

function fishByNames(names) {
  const arr = names || []
  return arr.map(findFish).filter(Boolean)
}

module.exports = {
  FISH_SPECIES,
  DEFAULT_FAVORITES,
  FISH_CATEGORIES,
  findFish,
  searchFish,
  fishByNames,
  normalizeQuery
}
