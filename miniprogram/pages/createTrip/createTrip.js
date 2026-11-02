const { call, ensureLogin } = require('../../utils/api')

// 获取今天的日期字符串 yyyy-MM-dd
function getTodayStr() {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// 获取当前时间 HH:mm
function getNowTime() {
  const d = new Date()
  const h = String(d.getHours()).padStart(2, '0')
  const m = String(d.getMinutes()).padStart(2, '0')
  return `${h}:${m}`
}

// 首字母（WXML 不支持 .slice() 等方法调用，需在 JS 里预计算）
function initialOf(name) {
  return (name || 'U').toString().trim().slice(0, 1) || 'U'
}

// 给候选钓点打上 checked 标记（WXML 不支持 .some(箭头函数)）
function markChecked(points, selectedPoints) {
  const ids = (selectedPoints || []).map(p => p._id)
  return (points || []).map(p => Object.assign({}, p, { checked: ids.indexOf(p._id) > -1 }))
}

Page({
  data: {
    form: {
      name: '',
      date: '',
      time: '',
      remark: ''
    },
    minDate: '',
    // 钓点选择
    selectedPoints: [],      // [{_id, name, feeType}]
    pointPickerOpen: false,
    myPoints: [],            // 从我的钓点加载
    myPointsLoading: false,
    // 成员
    members: [],             // [{nickName, avatarUrl}]
    teams: [],               // 我的团队，用于选成员
    selectedMemberKeys: [],  // 已选成员的 openid/_id
    memberPickerOpen: false,
    // 按钮态
    submitting: false,
    aiLoading: false,
    // 表单提示
    showNameTip: false,
    showPointTip: false
  },

  onLoad(options) {
    ensureLogin().catch(() => {})
    const today = getTodayStr()
    this.setData({
      minDate: today,
      'form.date': today,
      'form.time': getNowTime()
    })
    // 编辑模式：从行程详情「编辑」进入，提交时走 updateTrip
    if (options.edit === '1' && options.id) {
      this.isEdit = true
      this.editId = options.id
      wx.setNavigationBarTitle({ title: '编辑行程' })
    }
    // 从 AI 建议 / 地图页跳转时的预填
    if (options.name) this.setData({ 'form.name': decodeURIComponent(options.name) })
    if (options.date) this.setData({ 'form.date': options.date })
    if (options.time) this.setData({ 'form.time': options.time })
    if (options.note) this.setData({ 'form.remark': decodeURIComponent(options.note) })
    if (options.pointIds) {
      const ids = options.pointIds.split(',').filter(Boolean)
      if (ids.length) {
        this.pendingPointIds = ids
        // 等加载完我的钓点后回填
      }
    }
    // 加载钓点和团队
    this.loadMyPoints()
    this.loadTeams()
  },

  // 加载我的钓点（用于选择）
  loadMyPoints() {
    this.setData({ myPointsLoading: true })
    call('dianpointService', { action: 'list', mode: 'private', all: true, status: '全部' })
      .then(res => {
        const rawPoints = res.list || []
        let selectedPoints = this.data.selectedPoints
        // 预填 pointIds
        if (this.pendingPointIds && this.pendingPointIds.length) {
          const preSelected = rawPoints.filter(p => this.pendingPointIds.indexOf(p._id) > -1)
          if (preSelected.length) {
            selectedPoints = preSelected.map(p => ({
              _id: p._id, name: p.name, feeType: p.feeType
            }))
          }
          this.pendingPointIds = null
        }
        this.setData({
          selectedPoints,
          myPoints: markChecked(rawPoints, selectedPoints),
          myPointsLoading: false
        })
      })
      .catch(() => {
        this.setData({ myPointsLoading: false })
      })
  },

  // 加载我的团队（用于选成员）
  loadTeams() {
    call('teamService', { action: 'getMyTeams' })
      .then(res => {
        const teams = (res.teams || []).map(t => ({
          _id: t._id,
          teamName: t.teamName,
          members: (t.members || []).map(m => Object.assign({}, m, {
            _key: m._id || m.openid || '',
            _initial: initialOf(m.nickName || m.name)
          }))
        }))
        this.setData({ teams })
      })
      .catch(() => {})
  },

  // 输入处理
  onNameInput(e) {
    let v = e.detail.value || ''
    if (v.length > 30) v = v.slice(0, 30)
    this.setData({ 'form.name': v, showNameTip: v.length >= 30 })
  },
  onDateChange(e) {
    this.setData({ 'form.date': e.detail.value })
  },
  onTimeChange(e) {
    this.setData({ 'form.time': e.detail.value })
  },
  onRemarkInput(e) {
    let v = e.detail.value || ''
    if (v.length > 200) v = v.slice(0, 200)
    this.setData({ 'form.remark': v })
  },

  // 打开钓点选择面板
  openPointPicker() {
    if (!this.data.myPoints.length && !this.data.myPointsLoading) {
      this.loadMyPoints()
    }
    this.setData({ pointPickerOpen: true })
  },
  closePointPicker() {
    this.setData({ pointPickerOpen: false })
  },
  // 切换钓点选中
  onPointToggle(e) {
    const id = e.currentTarget.dataset.id
    const p = this.data.myPoints.find(x => x._id === id)
    if (!p) return
    const selected = this.data.selectedPoints.slice()
    const idx = selected.findIndex(s => s._id === id)
    if (idx > -1) selected.splice(idx, 1)
    else selected.push({ _id: p._id, name: p.name, feeType: p.feeType })
    this.setData({
      selectedPoints,
      myPoints: markChecked(this.data.myPoints, selected),
      showPointTip: false
    })
  },
  // 移除已选钓点
  onRemovePoint(e) {
    const id = e.currentTarget.dataset.id
    const selected = this.data.selectedPoints
      .slice()
      .filter(s => s._id !== id)
      .map(s => ({ _id: s._id, name: s.name, feeType: s.feeType }))
    this.setData({
      selectedPoints: selected,
      myPoints: markChecked(this.data.myPoints, selected)
    })
  },
  isPointSelected(id) {
    return this.data.selectedPoints.some(s => s._id === id)
  },

  // 切换成员选中
  onMemberToggle(e) {
    const idx = Number(e.currentTarget.dataset.index || 0)
    const group = Number(e.currentTarget.dataset.group || 0)
    const member = ((this.data.teams[group] || {}).members || [])[idx]
    if (!member) return
    const key = member._key || member._id || member.openid || member.nickName
    const keys = this.data.selectedMemberKeys.slice()
    const pos = keys.indexOf(key)
    let members = this.data.members.slice()
    if (pos > -1) {
      // 取消选中
      keys.splice(pos, 1)
      const mIdx = members.findIndex(m => (m._key || m._id || m.openid || m.nickName) === key)
      if (mIdx > -1) members.splice(mIdx, 1)
    } else {
      // 选中
      keys.push(key)
      members.push(Object.assign({}, member, {
        _key: key,
        _initial: initialOf(member.nickName || member.name)
      }))
    }
    // 同步候选成员面板的勾选态
    const teams = this.data.teams.map(t => Object.assign({}, t, {
      members: (t.members || []).map(m => Object.assign({}, m, {
        checked: keys.indexOf(m._key || m._id || m.openid || '') > -1
      }))
    }))
    this.setData({ selectedMemberKeys: keys, members, teams })
  },

  // 打开成员选择面板
  openMemberPicker() {
    this.setData({ memberPickerOpen: true })
  },
  closeMemberPicker() {
    this.setData({ memberPickerOpen: false })
  },

  // AI 智能推荐：填充表单
  onAiSuggest() {
    if (this.data.aiLoading) return
    this.setData({ aiLoading: true })
    wx.showLoading({ title: 'AI 生成中', mask: true })
    wx.getLocation({
      type: 'gcj02',
      success: (locRes) => {
        this.doAiSuggest(locRes.latitude, locRes.longitude)
      },
      fail: () => {
        wx.hideLoading()
        this.setData({ aiLoading: false })
        wx.showToast({ title: '需要定位权限', icon: 'none' })
      }
    })
  },

  doAiSuggest(lat, lng) {
    call('tripService', {
      action: 'suggestTrip',
      data: { location: { latitude: lat, longitude: lng } }
    }).then(res => {
      wx.hideLoading()
      this.setData({ aiLoading: false })
      // 后端返回 { code: 0, tripName, pointIds, aiRationale, targetFish, baitSuggestion }
      const patch = {}
      if (res.tripName) patch['form.name'] = res.tripName
      if (Object.keys(patch).length) {
        this.setData(patch)
      }
      // 钓点预填
      if (res.pointIds && res.pointIds.length) {
        this.pendingPointIds = res.pointIds
        if (this.data.myPoints.length) {
          const pre = this.data.myPoints.filter(p => res.pointIds.indexOf(p._id) > -1)
          if (pre.length) {
            const selectedPoints = pre.map(p => ({ _id: p._id, name: p.name, feeType: p.feeType }))
            this.setData({
              selectedPoints,
              myPoints: markChecked(this.data.myPoints, selectedPoints)
            })
          }
        }
      }
      wx.showToast({ title: 'AI 已自动填充', icon: 'success' })
    }).catch(err => {
      wx.hideLoading()
      this.setData({ aiLoading: false })
      wx.showToast({ title: err.message || 'AI 推荐失败', icon: 'none' })
    })
  },

  // 表单校验并提交
  onSubmit() {
    if (this.data.submitting) return
    const { name, date, time, remark } = this.data.form
    if (!name || !name.trim()) {
      wx.showToast({ title: '请填写行程名称', icon: 'none' })
      return
    }
    if (!date) {
      wx.showToast({ title: '请选择日期', icon: 'none' })
      return
    }
    if (!this.data.selectedPoints.length) {
      wx.showToast({ title: '请添加至少一个钓点', icon: 'none' })
      return
    }
    const pointIds = this.data.selectedPoints.map(p => p._id)
    this.setData({ submitting: true })

    // 编辑模式：更新已有行程
    if (this.isEdit && this.editId) {
      wx.showLoading({ title: '保存中', mask: true })
      call('tripService', {
        action: 'updateTrip',
        data: {
          tripId: this.editId,
          tripName: name.trim(),
          tripDate: date,
          tripTime: time,
          note: remark.trim(),
          pointIds
        }
      }).then(() => {
        wx.hideLoading()
        this.setData({ submitting: false })
        wx.showToast({ title: '已保存', icon: 'success' })
        setTimeout(() => wx.navigateBack(), 800)
      }).catch(err => {
        wx.hideLoading()
        this.setData({ submitting: false })
        wx.showToast({ title: err.message || '保存失败', icon: 'none' })
      })
      return
    }

    wx.showLoading({ title: '创建中', mask: true })
    call('tripService', {
      action: 'createTrip',
      data: {
        tripName: name.trim(),
        tripDate: date,
        tripTime: time,
        note: remark.trim(),
        pointIds,
        memberOpenids: this.data.members
          .map(m => m._key || m._id || m.openid)
          .filter(Boolean)
      }
    }).then(res => {
      wx.hideLoading()
      this.setData({ submitting: false })
      wx.showToast({ title: '创建成功', icon: 'success' })
      setTimeout(() => {
        const tripId = res.tripId || res.id || res._id
        if (tripId) {
          wx.redirectTo({ url: `/pages/tripDetail/tripDetail?tripId=${tripId}` })
        } else {
          wx.navigateBack()
        }
      }, 800)
    }).catch(err => {
      wx.hideLoading()
      this.setData({ submitting: false })
      wx.showToast({ title: err.message || '创建失败', icon: 'none' })
    })
  },

  noop() {}
})
