// 订阅消息封装：requestSubscribeMessage 授权 + 上报云函数记录
// 模板未配置时安全降级：不弹授权框，返回 false，由调用方在界面提示
const TEMPLATES = require('../config/subscribe')
const { call } = require('./api')

// 检查某场景模板是否已配置
function isSubscribeReady(scene) {
  return !!TEMPLATES[scene]
}

// 请求订阅授权并记录到服务端
// scene: 'tripStart' | 'teamPoint'；targetId: 行程ID 或 团队ID
// 返回 Promise<boolean>：true=已授权并记录；false=未配置/用户拒绝/失败
function requestSubscribe(scene, targetId) {
  const tmplId = TEMPLATES[scene]
  if (!tmplId || !targetId) return Promise.resolve(false)
  return new Promise(resolve => {
    wx.requestSubscribeMessage({
      tmplIds: [tmplId],
      success: res => {
        // 用户点了「允许」才算授权成功；「取消」/「拒绝」均为未授权
        if (res[tmplId] !== 'accept') return resolve(false)
        call('notifyService', { action: 'recordSubscription', scene, targetId })
          .then(() => resolve(true))
          .catch(() => resolve(false))
      },
      fail: () => resolve(false)
    })
  })
}

module.exports = { isSubscribeReady, requestSubscribe }
