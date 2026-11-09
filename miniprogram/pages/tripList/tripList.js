const { call } = require('../../utils/api')

const STATUS_TABS = [
  { key: '', label: '全部' },
  { key: 'planned', label: '计划中' },
  { key: 'ongoing', label: '进行中' },
  { key: 'completed', label: '已完成' }
]

const STATUS_STYLE = {
  planned: { text: '计划中', cls: 'status-planned' },
  ongoing: { text: '进行中', cls: 'status-ongoing' },
  completed: { text: '已完成', cls: 'status-completed' },
  cancelled: { text: '已取消', cls: 'status-cancelled' }
}

Page({
  data: {
    tabs: STATUS_TABS,
    activeTab: '',
    list: [],
    loading: true,
    loadingMore: false,
    hasMore: true,
    page: 1,
    pageSize: 10,
    showBackTop: false
  },

  onShow() {
    // onShow 在 onLoad 之后必定触发，统一在这里加载，避免首次进入发两次请求。
    // 从 createTrip/tripDetail 返回时也靠这里刷新列表
    this.loadList(true)
  },

  onPullDownRefresh() {
    this.loadList(true).then(() => {
      wx.stopPullDownRefresh()
    }).catch(() => wx.stopPullDownRefresh())
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loadingMore && !this.data.loading) {
      this.loadList(false)
    }
  },

  onPageScroll(e) {
    this.setData({ showBackTop: e.scrollTop > 400 })
  },

  onBackTop() {
    wx.pageScrollTo({ scrollTop: 0, duration: 300 })
  },

  onTabChange(e) {
    const tab = e.currentTarget.dataset.tab
    if (tab === this.data.activeTab) return
    this.setData({ activeTab: tab })
    this.loadList(true)
  },

  goCreate() {
    wx.navigateTo({ url: '/pages/createTrip/createTrip' })
  },

  onTripTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    wx.navigateTo({ url: `/pages/tripDetail/tripDetail?tripId=${id}` })
  },

  loadList(reset) {
    if (this._loading) return Promise.resolve()
    const nextPage = reset ? 1 : this.data.page + 1
    this._loading = true
    if (reset) this.setData({ loading: true })
    else this.setData({ loadingMore: true })

    return call('tripService', {
      action: 'getMyTrips',
      data: {
        status: this.data.activeTab,
        page: nextPage,
        pageSize: this.data.pageSize
      }
    }).then(res => {
      const rawList = res.list || res.trips || []
      const list = rawList.map((t, i) => {
        const statusInfo = STATUS_STYLE[t.status] || STATUS_STYLE.planned
        // 处理钓点信息
        const pointCount = (t.points || t.pointIds || []).length
        // 处理成员头像
        const members = (t.members || []).map(m => ({
          _id: m._id || m.openid || m.id,
          nickName: m.nickName || m.name || m.nickname || '',
          avatarUrl: m.avatarUrl || m.avatar || '',
          status: m.status || '',
          // WXML 不支持 .slice() 等方法调用，首字母在 JS 里预计算
          _initial: (m.nickName || m.name || m.nickname || 'U').toString().trim().charAt(0) || 'U'
        }))
        return {
          ...t,
          _key: t._id || String(i),
          statusText: statusInfo.text,
          statusClass: statusInfo.cls,
          pointCount,
          members,
          memberAvatars: members.slice(0, 4),
          memberMore: members.length > 4 ? members.length - 4 : 0
        }
      })
      this.setData({
        list: reset ? list : this.data.list.concat(list),
        page: res.page || nextPage,
        hasMore: !!res.hasMore && list.length > 0,
        loading: false,
        loadingMore: false
      })
      this._loading = false
    }).catch(err => {
      console.error('加载行程失败', err)
      wx.showToast({ title: err.message || '加载失败', icon: 'none' })
      this.setData({ loading: false, loadingMore: false })
      this._loading = false
    })
  }
})
