// 收费类型 -> 标签颜色（与首页/详情风格一致）
const FEE_CLASS_MAP = {
  '免费野钓': 'fee-green',
  '黑坑': 'fee-orange',
  '休闲收费塘': 'fee-blue',
  '禁钓': 'fee-red'
}

const { call, getOpenId, ensureLogin, resolveAvatarUrl } = require('../../utils/api')
const { requestSubscribe, isSubscribeReady } = require('../../utils/subscribe')
const { setScope } = require('../../utils/scope')

Page({
  data: {
    teamId: '',
    team: null,              // 团队基础信息（含公告/成员/钓点数）
    memberList: [],          // 成员展示列表（昵称/角色/是否我）
    points: [],              // 共享钓点清单
    displayPoints: [],       // 收起态只展示前 3 条（不渲染第 4 条及以后）
    pointsTotal: 0,          // 团队钓点真实总数（team.pointCount，避免 100 条上限导致计数偏小）
    pointsLoading: true,
    pointsExpanded: false,   // 钓点区形态：false=横滑卡片，true=完整竖列表
    pointsHasMore: false,    // 一次拉取到达 100 条上限时，展开态可继续加载
    pointsLoadingMore: false,
    catchSummary: null,      // 团队渔获汇总
    catchLoading: true,
    announcementEditing: false,
    announcementDraft: '',
    loading: true,
    loadError: '',
    notifyReady: false       // 新钓点通知订阅模板是否已配置（未配置时隐藏按钮）
  },

  onLoad(options) {
    const id = options.id || ''
    this.teamId = id
    this.setData({ notifyReady: isSubscribeReady('teamPoint') })
    if (!id) {
      wx.showToast({ title: '缺少团队ID', icon: 'none' })
      setTimeout(() => wx.navigateBack(), 800)
      return
    }
    getOpenId().then(openid => {
      this.myOpenid = openid
      this.renderDetail()
    }).catch(() => {})
  },

  // 每次显示刷新：从新增/编辑钓点、钓点详情返回后，钓点清单/团队信息/渔获汇总自动同步
  onShow() {
    if (!this.teamId) return
    this.loadDetail()
    this.loadPoints()
    this.loadCatchSummary()
  },

  // 团队详情（含公告/成员/钓点数）
  loadDetail() {
    return call('teamService', { action: 'getTeamDetail', teamId: this.teamId })
      .then(res => {
        this.detailData = res.team
        this.renderDetail()
      })
      .catch(err => {
        this.setData({ loading: false, loadError: err.message || '加载失败' })
        wx.showToast({ title: err.message || '加载失败', icon: 'none' })
      })
  },

  // 渲染团队信息 + 成员列表（openid 异步到达后重新渲染"我"标记）
  renderDetail() {
    const team = this.detailData
    if (!team) return
    const myOpenid = this.myOpenid || ''
    const memberList = (team.memberProfiles || []).map(m => ({
      openid: m.openid,
      name: m.nickName || '钓友' + m.openid.slice(-6),
      short: m.openid.slice(-6),
      // 昵称未完善时前端只能展示尾号，明确标记出来并引导去设置资料
      hasNickName: !!(m.nickName && String(m.nickName).trim()),
      avatarUrl: m.avatarUrl || '',
      avatarDisplayUrl: '', // cloud:// fileID 异步转换后的临时 HTTPS URL
      isCreator: m.openid === team.creatorOpenid,
      isSelf: myOpenid === m.openid
    }))
    const hasEmptyProfile = memberList.some(m => !m.hasNickName)
    // 钓点总数以服务端 count 为准：列表一次最多拉 100 条，展示计数不能被上限截断
    const pointsTotal = Number(team.pointCount) || this.data.points.length
    this.setData({ team, memberList, hasEmptyProfile, pointsTotal, loading: false, loadError: '' })
    this.resolveMemberAvatars(memberList)
  },

  // 批量转换成员头像：cloud:// fileID -> 临时 HTTPS URL（已入库的是网络地址则原样展示）
  resolveMemberAvatars(memberList) {
    const need = memberList.filter(m => m.avatarUrl && !m.avatarDisplayUrl)
    if (!need.length) return
    Promise.all(need.map(m => resolveAvatarUrl(m.avatarUrl).then(url => {
      m.avatarDisplayUrl = url
    })))
      .then(() => this.setData({ memberList }))
      .catch(() => {})
  },

  // 共享钓点清单（服务端校验成员权限；首屏 all=true 一次取前 100 条含作废）
  loadPoints() {
    call('dianpointService', { action: 'list', mode: 'team', teamId: this.teamId, all: true, status: '全部' })
      .then(res => {
        const raw = res.list || []
        this.applyPoints(raw, true)
        this.setData({ pointsLoading: false })
      })
      .catch(err => {
        this.setData({ pointsLoading: false })
        wx.showToast({ title: err.message || '加载钓点失败', icon: 'none' })
      })
  },

  // 列表项补展示字段（横滑卡片与竖列表共用同一份数据）
  normalizePoint(p) {
    const fishes = Array.isArray(p.fish) ? p.fish : []
    return {
      ...p,
      invalid: p.status === '作废',
      cover: (p.images && p.images.length) ? p.images[0] : '',
      feeClass: FEE_CLASS_MAP[p.feeType] || 'tag-gray',
      fishPreview: fishes.slice(0, 3),
      fishMore: fishes.length > 3 ? fishes.length - 3 : 0,
      cardFish: fishes.slice(0, 2),
      cardFishMore: fishes.length > 2 ? fishes.length - 2 : 0,
      fishCount: fishes.length,
      creatorShort: p.creatorName || (p.createOpenid ? p.createOpenid.slice(-6) : '')
    }
  },

  applyPoints(rawList, reset) {
    const mapped = (rawList || []).map(p => this.normalizePoint(p))
    const points = reset ? mapped : this.data.points.concat(mapped)
    const teamCount = (this.data.team && Number(this.data.team.pointCount)) || 0
    // 单次 all 拉取上限 100：达到上限说明可能还有更多，展开态给出「加载更多」
    this.setData({
      points,
      displayPoints: points.slice(0, 3),
      pointsTotal: Math.max(teamCount, points.length),
      pointsHasMore: rawList.length >= 100
    })
  },

  togglePointsExpand() {
    this.setData({ pointsExpanded: !this.data.pointsExpanded })
  },

  // 展开态继续分页加载（按 createTime 倒序，与首屏 all 的顺序一致）
  loadMorePoints() {
    if (this.data.pointsLoadingMore || !this.data.pointsHasMore) return
    const nextPage = Math.floor(this.data.points.length / 100) + 1
    this.setData({ pointsLoadingMore: true })
    call('dianpointService', {
      action: 'list',
      mode: 'team',
      teamId: this.teamId,
      status: '全部',
      page: nextPage,
      pageSize: 100
    })
      .then(res => {
        this.applyPoints(res.list || [], false)
        this.setData({ pointsLoadingMore: false })
      })
      .catch(err => {
        this.setData({ pointsLoadingMore: false })
        wx.showToast({ title: err.message || '加载失败', icon: 'none' })
      })
  },

  // 团队渔获汇总（聚合团队钓点关联的鱼获记录）
  loadCatchSummary() {
    call('teamService', { action: 'getTeamCatchSummary', teamId: this.teamId })
      .then(res => {
        const recentList = (res.recentList || []).map(r => ({
          ...r,
          caughtAtLabel: r.caughtAtMs ? this.formatDate(r.caughtAtMs) : ''
        }))
        this.setData({ catchSummary: { ...res, recentList }, catchLoading: false })
      })
      .catch(() => {
        this.setData({ catchLoading: false })
      })
  },

  formatDate(ms) {
    const d = new Date(ms)
    const p = n => (n < 10 ? '0' + n : '' + n)
    return `${p(d.getMonth() + 1)}-${p(d.getDate())}`
  },

  // ---- 团队公告 ----
  onEditAnnouncement() {
    const team = this.data.team
    if (!team || !team.isCreator) return
    this.setData({ announcementDraft: team.announcement || '', announcementEditing: true })
  },
  onAnnouncementInput(e) {
    this.setData({ announcementDraft: e.detail.value })
  },
  onSaveAnnouncement() {
    const text = (this.data.announcementDraft || '').trim()
    wx.showLoading({ title: '保存中' })
    call('teamService', { action: 'updateAnnouncement', teamId: this.teamId, announcement: text })
      .then(() => {
        wx.hideLoading()
        wx.showToast({ title: '公告已更新' })
        this.setData({ announcementEditing: false })
        return this.loadDetail()
      })
      .catch(err => {
        wx.hideLoading()
        wx.showToast({ title: err.message || '保存失败', icon: 'none' })
      })
  },
  onCloseAnnouncement() {
    this.setData({ announcementEditing: false })
  },

  // ---- 成员管理 ----
  removeMember(e) {
    const memberOpenid = e.currentTarget.dataset.openid
    wx.showModal({
      title: '移除成员',
      content: '确定移除该成员吗？移除后将无法查看团队钓点',
      confirmColor: '#e64340',
      success: res => {
        if (!res.confirm) return
        wx.showLoading({ title: '移除中' })
        call('teamService', { action: 'removeMember', teamId: this.teamId, memberOpenid })
          .then(() => {
            wx.hideLoading()
            wx.showToast({ title: '已移除' })
            this.loadDetail()
          })
          .catch(err => {
            wx.hideLoading()
            wx.showToast({ title: err.message || '移除失败', icon: 'none' })
          })
      }
    })
  },
  leaveTeam() {
    wx.showModal({
      title: '退出团队',
      content: '确定退出该团队吗？退出后将无法查看团队钓点',
      confirmColor: '#e64340',
      success: res => {
        if (!res.confirm) return
        wx.showLoading({ title: '退出中' })
        call('teamService', { action: 'leaveTeam', teamId: this.teamId })
          .then(() => {
            wx.hideLoading()
            wx.showToast({ title: '已退出' })
            setTimeout(() => wx.navigateBack(), 600)
          })
          .catch(err => {
            wx.hideLoading()
            wx.showToast({ title: err.message || '退出失败', icon: 'none' })
          })
      }
    })
  },
  dismissTeam() {
    wx.showModal({
      title: '解散团队',
      content: '解散后该团队下全部钓点将被删除且不可恢复，确定继续吗？',
      confirmText: '解散',
      confirmColor: '#e64340',
      success: res => {
        if (!res.confirm) return
        wx.showLoading({ title: '解散中' })
        call('teamService', { action: 'dismissTeam', teamId: this.teamId })
          .then(() => {
            wx.hideLoading()
            wx.showToast({ title: '已解散' })
            setTimeout(() => wx.navigateBack(), 600)
          })
          .catch(err => {
            wx.hideLoading()
            wx.showToast({ title: err.message || '解散失败', icon: 'none' })
          })
      }
    })
  },

  // 记录邀请分享目标团队（配合 button open-type="share"）
  setShareTeam() {
    this.shareTeam = this.data.team
  },
  onShareAppMessage() {
    if (this.shareTeam) {
      return {
        title: `「${this.shareTeam.teamName}」邀请你加入团队，一起维护钓点库`,
        path: `/pages/index/index?joinTeam=${this.shareTeam._id}`
      }
    }
    return { title: '钓点小助手', path: '/pages/index/index' }
  },

  // ---- 共享钓点 ----
  goPointDetail(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: `/pages/detail/detail?id=${id}` })
  },
  goAddPoint() {
    ensureLogin().then(ok => {
      if (!ok) return
      wx.navigateTo({ url: `/pages/addPoint/addPoint?mode=team&teamId=${this.teamId}` })
    })
  },
  // 订阅「团队新增钓点」通知（模板未配置时按钮不展示）
  async onSubscribeTeamPoint() {
    const ok = await requestSubscribe('teamPoint', this.teamId)
    if (ok) {
      wx.showToast({ title: '已订阅新钓点通知', icon: 'success' })
    }
  },
  // 回首页「永不空军」范围：写全局 scope 后正常返回，不再用 URL 参数静默改写
  goHomeTeam() {
    setScope({ type: 'teams', teamId: '' })
    wx.switchTab({ url: '/pages/index/index' })
  }
})
