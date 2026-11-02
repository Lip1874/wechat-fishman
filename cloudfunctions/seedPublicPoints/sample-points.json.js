// 公开池种子数据：全部为「示例数据」，名称与备注中均明确标注非真实钓点。
// 仅用于演示「发现」分组的展示与交互，不代表任何真实钓点信息。
// 真实公开钓点需由用户提供或授权数据源后另行导入（见部署说明）。
module.exports = [
  {
    name: '示例钓点A（演示数据·非真实钓点）',
    feeType: '免费野钓',
    waterType: '水库',
    fish: ['鲫鱼', '鲤鱼'],
    fishCaught: [],
    depth: '',
    fishTime: '全天',
    bait: '',
    waterLevel: '平水',
    windWave: '微风浪',
    park: '未知',
    remark: '本记录为功能演示用示例数据，非真实钓点信息，请勿前往。',
    latitude: 39.9042,
    longitude: 116.4074,
    images: []
  },
  {
    name: '示例钓点B（演示数据·非真实钓点）',
    feeType: '休闲收费塘',
    waterType: '塘',
    fish: ['草鱼', '鲢鳙'],
    fishCaught: [],
    depth: '2',
    fishTime: '上午',
    bait: '玉米粒',
    waterLevel: '平水',
    windWave: '无风浪',
    park: '方便',
    remark: '本记录为功能演示用示例数据，非真实钓点信息，请勿前往。',
    latitude: 39.9842,
    longitude: 116.3074,
    images: []
  }
]
