const { call } = require('../../utils/api')

const STATUS_STYLE = {
  planned: { text: '计划中', cls: 'status-planned' },
  ongoing: { text: '进行中', cls: 'status-ongoing' },
  completed: { text: '已完成', cls: 'status-completed' },
  cancelled: { text: '已取消', cls: 'status-cancelled' }
}

Page({
  data: {
    tripId: '',
    trip: null,
    loading: true,
    // 权限
    isMember: false,
    isCreator: false,
    currentUserOpenid: '',
    // 派生
    statusText: '',
    statusClass: '',
    memberList: [],
    pointList: [],
    creatorName: ''
  },

  onLoad(options) {
    this.tripId = options.tripId || options.id || ''
    if (this.tripId) {
      this.fetchDetail()
      call('getOpenId').then(openid => {
        this.setData({ currentUserOpenid: openid || '' })
      }).catch(() => {})
    }
  },

  onShow() {
    if (this.tripId) this.fetchDetail()
  },

  fetchDetail() {
    this.setData({ loading: true })
    call('tripService', {
      action: 'getTripDetail',
      data: { tripId: this.tripId }
    }).then(res => {
      const trip = res.trip || res.data || res || null
      if (!trip) {
        wx.showToast({ title: '行程不存在', icon: 'none' })
        setTimeout(() => wx.navigateBack(), 1000)
        return
      }
      const statusInfo = STATUS_STYLE[trip.status] || STATUS_STYLE.planned
      const memberList = (trip.members || []).map(m => ({
        _id: m._id || m.openid || m.id,
        openid: m.openid || '',
        nickName: m.nickName || m.name || '未命名',
        avatarUrl: m.avatarUrl || m.avatar || '',
        status: m.status || 'confirmed',
        isCreator: !!m.isCreator || m.role === 'creator',
        // WXML 不支持 .slice() 等方法调用，首字母在 JS 里预计算
        _initial: (m.nickName || m.name || 'U').toString().trim().charAt(0) || 'U'
      }))
      const pointList = (trip.points || trip.pointIds || []).map((p, i) => ({
        _id: p._id || p.id || p.pointId || (typeof p === 'string' ? p : ''),
        name: p.name || p.pointName || (typeof p === 'string' ? '' : ''),
        latitude: p.latitude || (typeof p === 'object' ? p.lat : 0) || 0,
        longitude: p.longitude || (typeof p === 'object' ? p.lng : 0) || 0,
        feeType: p.feeType || '',
        key: i
      }))
      this.setData({
        trip,
        loading: false,
        statusText: statusInfo.text,
        statusClass: statusInfo.cls,
        memberList,
        pointList,
        creatorName: trip.creatorName || trip.ownerName || (trip.creatorOpenid ? trip.creatorOpenid.slice(-6) : '')
      })
      // 算 isMember / isCreator（等 openid 回来后更新）
      const myOpenid = this.data.currentUserOpenid
      if (myOpenid) this.updateMemberFlags(myOpenid)
    }).catch(err => {
      console.error('加载行程详情失败', err)
      this.setData({ loading: false })
      wx.showToast({ title: err.message || '加载失败', icon: 'none' })
    })
  },

  // openid 拿到后更新成员身份
  updateMemberFlags(openid) {
    if (!openid) return
    const { trip, memberList } = this.data
    const isCreator = (trip && (trip.creatorOpenid === openid || trip.creatorId === openid)) ||
      memberList.some(m => m.openid === openid && m.isCreator)
    const isMember = isCreator || memberList.some(m => m.openid === openid || m._id === openid)
    this.setData({ isCreator, isMember })
  },

  onPointTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: `/pages/detail/detail?id=${id}` })
  },

  onPointNav(e) {
    const { lat, lng, name } = e.currentTarget.dataset
    if (!lat || !lng) {
      wx.showToast({ title: '该钓点无坐标', icon: 'none' })
      return
    }
    wx.openLocation({
      latitude: Number(lat),
      longitude: Number(lng),
      name: name || '钓点',
      scale: 14
    })
  },

  // 加入行程（非成员）
  onJoinTrip() {
    wx.showModal({
      title: '加入行程',
      content: '确认加入此行程？加入后将收到行程提醒。',
      success: (r) => {
        if (!r.confirm) return
        wx.showLoading({ title: '加入中', mask: true })
        call('tripService', { action: 'joinTrip', data: { tripId: this.tripId } })
          .then(() => {
            wx.hideLoading()
            wx.showToast({ title: '已加入', icon: 'success' })
            this.fetchDetail()
          })
          .catch(err => {
            wx.hideLoading()
            wx.showToast({ title: err.message || '加入失败', icon: 'none' })
          })
      }
    })
  },

  // 退出行程（成员非创建者）
  onLeaveTrip() {
    wx.showModal({
      title: '退出行程',
      content: '确认退出此行程？',
      confirmColor: '#ff4d4f',
      success: (r) => {
        if (!r.confirm) return
        wx.showLoading({ title: '退出中', mask: true })
        call('tripService', { action: 'leaveTrip', data: { tripId: this.tripId } })
          .then(() => {
            wx.hideLoading()
            wx.showToast({ title: '已退出', icon: 'success' })
            setTimeout(() => wx.navigateBack(), 600)
          })
          .catch(err => {
            wx.hideLoading()
            wx.showToast({ title: err.message || '退出失败', icon: 'none' })
          })
      }
    })
  },

  // 编辑行程（创建者）
  onEditTrip() {
    // 跳转到 createTrip，带编辑参数（此处简化为重新创建，实际可扩展 editTrip 接口）
    const trip = this.data.trip
    if (!trip) return
    const pointIds = this.data.pointList.map(p => p._id).join(',')
    const qs = [
      `id=${this.tripId}`,
      `name=${encodeURIComponent(trip.name || '')}`,
      `date=${trip.date || ''}`,
      `time=${trip.time || ''}`,
      pointIds ? `pointIds=${pointIds}` : ''
    ].filter(Boolean).join('&')
    wx.navigateTo({ url: `/pages/createTrip/createTrip?edit=1&${qs}` })
  },

  // 解散行程（创建者）
  onDismissTrip() {
    wx.showModal({
      title: '解散行程',
      content: '确认解散此行程？解散后所有成员将不再看到此行程。',
      confirmColor: '#ff4d4f',
      confirmText: '解散',
      success: (r) => {
        if (!r.confirm) return
        wx.showLoading({ title: '解散中', mask: true })
        call('tripService', { action: 'dismissTrip', data: { tripId: this.tripId } })
          .then(() => {
            wx.hideLoading()
            wx.showToast({ title: '已解散', icon: 'success' })
            setTimeout(() => wx.navigateBack(), 600)
          })
          .catch(err => {
            wx.hideLoading()
            wx.showToast({ title: err.message || '解散失败', icon: 'none' })
          })
      }
    })
  },

  // 分享
  onShareAppMessage() {
    const trip = this.data.trip || {}
    return {
      title: `${trip.name || '钓鱼行程'} - 一起出发吧！`,
      path: `/pages/tripDetail/tripDetail?tripId=${this.tripId}`
    }
  },

  onShareTimeline() {
    const trip = this.data.trip || {}
    return {
      title: trip.name || '钓鱼行程'
    }
  }
})
