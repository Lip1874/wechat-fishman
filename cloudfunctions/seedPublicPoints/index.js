// ============================================================
// seedPublicPoints —— 公开钓点池种子数据导入云函数
// ------------------------------------------------------------
// 用途：向 dianpoints 集合导入「发现」分组的示例数据（sample-points.json.js）。
// 安全约束：
//   1. 仅导入显式标注为示例的数据（isSample=true，名称/备注均注明非真实钓点）
//   2. 幂等：按 name+latitude 检查，已存在则跳过，可重复执行
//   3. 公开池写操作只允许走云函数，前端无直接写权限
// 真实钓点数据接入前，需要用户提供或授权的信息清单：
//   - 钓点名称、精确经纬度（WGS84 或 GCJ-02，需注明坐标系）
//   - 收费类型（免费野钓/黑坑/休闲收费塘/禁钓）、水域类型、目标鱼种
//   - 数据来源授权（自有采集 / 合作方授权 / 公开可商用数据集）
//   - 若含实拍图片：图片版权授权与云存储 fileID
// 调用方式：微信开发者工具 → 云函数 seedPublicPoints → 右键「上传并部署」→ 云端测试
// ============================================================
const cloud = require('wx-server-sdk')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

const db = cloud.database()
const samples = require('./sample-points.json.js')

exports.main = async () => {
  let added = 0
  let skipped = 0
  for (const s of samples) {
    // 幂等：同名同坐标的记录已存在则跳过
    const exist = await db.collection('dianpoints')
      .where({ name: s.name, latitude: s.latitude })
      .limit(1)
      .get()
      .catch(() => ({ data: [] }))
    if (exist.data && exist.data.length) {
      skipped++
      continue
    }
    await db.collection('dianpoints').add({
      data: {
        ...s,
        visibility: 'public',   // 进入公开池（「发现」分组）
        isSample: true,         // 显式标注示例数据，前端展示「示例」标记
        teamId: '',
        status: '正常',
        // 公开池种子不属于任何真实用户：_openid/createOpenid 写固定占位值，
        // 私有/团队查询不会匹配到（私有查 _openid=本人，团队查 teamId）
        _openid: 'SEED_PUBLIC',
        createOpenid: 'SEED_PUBLIC',
        creatorName: '示例数据',
        createTime: db.serverDate(),
        updateTime: db.serverDate()
      }
    })
    added++
  }
  return { code: 0, added, skipped, msg: `导入完成：新增 ${added} 条，跳过 ${skipped} 条（已存在）` }
}
