// ============================================================
// 记录渔获（方向 B：表单常驻 + 底部半屏选鱼浮层）
// ------------------------------------------------------------
// - 常钓置顶 / 4 列网格 / 全部·常钓·对象鱼·最近 分类
// - 最近用过的鱼种：近 30 天本地缓存，按使用频次取 top5
// - 长按鱼种 = 直接记 1 条放流快记
// - 支持部分放流（releasedCount）
// - 照片最多 6 张、选填；先落库，再并行上传，失败留本地草稿可重试
// ============================================================
const {
  saveFishCatch,
  quickAddFishCatch,
  attachFishPhotos,
  getFishCatchDetail,
  getOpenId,
  ensureLogin
} = require('../../utils/api')
const { saveDraft, getDraft, clearDraft } = require('../../utils/draft')
const {
  FISH_SPECIES,
  DEFAULT_FAVORITES,
  FISH_CATEGORIES,
  findFish,
  searchFish,
  fishByNames
} = require('../../config/fish')
const { decorateFish } = require('../../config/fishImage')

const PHOTO_MAX = 6
const RECENT_KEY = 'fishman_recent_fish'
const RECENT_DAYS = 30
// 照片上传失败单独存本地，不混入离线表单草稿（避免“离线草稿”入口出现空条目）
const PENDING_PHOTOS_KEY = 'fishman_pending_photos'

function readPendingPhotos() {
  try {
    const v = wx.getStorageSync(PENDING_PHOTOS_KEY)
    return v && typeof v === 'object' ? v : null
  } catch (e) {
    return null
  }
}
function writePendingPhotos(data) {
  try {
    wx.setStorageSync(PENDING_PHOTOS_KEY, Object.assign({}, data, { updateTime: Date.now() }))
  } catch (e) { /* 忽略写入失败 */ }
}
function clearPendingPhotos() {
  try { wx.removeStorageSync(PENDING_PHOTOS_KEY) } catch (e) { /* 忽略 */ }
}

const BAIT_OPTIONS = [
  '卷尾软饵', '蚯蚓', '红虫', '玉米粒', '商品饵',
  '米诺', '亮片', 'VIB', '铅头钩', '波爬', '其他'
]

// 安全解码 URL 参数：跳转方用 encodeURIComponent 编码中文（钓点名/地址），
// onLoad 拿到的是编码串，需要还原，非法编码时原样返回
function decodeQueryValue(v) {
  if (!v) return ''
  const s = String(v)
  try {
    return decodeURIComponent(s)
  } catch (e) {
    return s
  }
}

function clampInt(raw, min, max) {
  const n = parseInt(raw, 10)
  if (isNaN(n)) return min
  return Math.min(Math.max(n, min), max)
}

Page({
  data: {
    // 选鱼
    fishOptions: FISH_SPECIES,
    fishIdx: -1,
    selectedFish: null,
    showFishSheet: false,
    fishSearchMode: false,
    fishKeyword: '',
    fishCat: 'all',
    fishCategories: FISH_CATEGORIES,
    fishList: FISH_SPECIES,
    favFish: fishByNames(DEFAULT_FAVORITES),
    recentFish: [],
    // 数量 / 放流
    count: 1,
    mode: 'rel',
    releasedCount: 1,
    keptCount: 0,
    // 长度
    lengthCm: '',
    // 饵料
    baitOptions: BAIT_OPTIONS,
    baitName: '',
    // 照片（本地临时路径；重试草稿里也允许 cloud:// fileID）
    photos: [],
    photoCount: 0,
    maxPhotos: PHOTO_MAX,
    // 位置
    recordLocation: true,
    locationName: '',
    locationAddress: '',
    location: null,
    pointId: '',
    // 时间
    caughtAtMs: null,
    // 快记
    quickCount: 0,
    // 照片失败待重试
    pendingPhotoCount: 0,
    pendingPhotoRecordId: '',
    // 提交
    submitting: false,
    // 编辑模式（从钓点详情弹层「编辑」进入）
    editing: false,
    editingId: ''
  },

  onLoad(options) {
    this.setData({ caughtAtMs: Date.now() })
    if (options) {
      options.pointName = decodeQueryValue(options.pointName)
      options.address = decodeQueryValue(options.address)
      options.preFish = decodeQueryValue(options.preFish)
    }

    // 编辑模式：回填已有记录，不恢复草稿、不自动定位
    const editingId = options && options.id ? String(options.id) : ''
    if (editingId) {
      this.setData({ editing: true, editingId })
      wx.setNavigationBarTitle({ title: '编辑渔获' })
      this.loadRecentFish()
      this.refreshFishList('all', '')
      this.loadRecordForEdit(editingId)
      return
    }

    // 从钓点详情等入口带过来的预选鱼种
    if (options && options.preFish) {
      const fish = findFish(options.preFish)
      if (fish) {
        this.setData({
          selectedFish: decorateFish(fish),
          fishIdx: FISH_SPECIES.findIndex(f => f.name === fish.name)
        })
      }
    }

    // 从地图选点 / 钓点详情带回的位置
    if (options && options.pointName) {
      this.setData({
        locationName: options.pointName,
        locationAddress: options.address || '',
        location: options.latitude && options.longitude
          ? { latitude: Number(options.latitude), longitude: Number(options.longitude) }
          : null
      })
    } else {
      this.fetchCurrentLocation(true)
    }

    if (options && options.pointId) {
      this.setData({ pointId: String(options.pointId) })
      if (options.pointName) this._fromPointName = String(options.pointName)
    }

    this.loadRecentFish()
    this.refreshFishList('all', '')
    this.restoreDraft()
    this.loadPendingPhotos()
  },

  onUnload() {
    if (this.data.editing) return
    this.saveDraftNow()
  },

  // 编辑模式：拉取记录并回填表单（仅本人可读，服务端已校验）
  async loadRecordForEdit(id) {
    wx.showLoading({ title: '加载记录', mask: true })
    try {
      const res = await getFishCatchDetail(id)
      const r = (res && res.record) || {}
      const fish = r.fishName ? decorateFish(findFish(r.fishName)) : null
      const count = clampInt(r.count, 1, 999, 1)
      const released = clampInt(r.releasedCount, 0, count, 0)
      let mode = 'keep'
      if (count > 0 && released >= count) mode = 'rel'
      else if (released > 0) mode = 'part'
      const location = r.location && typeof r.location.latitude === 'number' ? r.location : null
      const photos = Array.isArray(r.photos) ? r.photos.slice(0, PHOTO_MAX) : []
      // 编辑时保留未在本页修改的字段，避免保存时被空值冲掉
      this._fromPointName = r.pointName || ''
      this._originRemark = r.remark || ''
      this._originWeight = typeof r.weight === 'number' ? r.weight : ''
      this.setData({
        fishIdx: fish ? FISH_SPECIES.findIndex(f => f.name === fish.name) : -1,
        selectedFish: fish,
        count,
        mode,
        releasedCount: released,
        keptCount: count - released,
        lengthCm: typeof r.lengthCm === 'number' ? String(r.lengthCm) : '',
        baitName: r.bait || '',
        photos,
        photoCount: photos.length,
        recordLocation: !!location || !!r.pointId,
        locationName: r.pointName || (location ? '当前位置' : ''),
        location,
        pointId: r.pointId || '',
        caughtAtMs: r.caughtAtMs || Date.now()
      })
      wx.hideLoading()
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: (err && err.message) || '记录加载失败', icon: 'none' })
      setTimeout(() => wx.navigateBack(), 600)
    }
  },

  // ===== 离线草稿 =====
  saveDraftNow() {
    if (this.data.editing) return
    if (this._submitted) { clearDraft('addCatch'); return }
    const {
      selectedFish, count, lengthCm, baitName, mode, releasedCount, photos,
      recordLocation, locationName, locationAddress, location, caughtAtMs, pointId
    } = this.data
    const hasContent = !!selectedFish || (photos && photos.length) || Number(count) > 1 ||
      !!lengthCm || !!baitName || !!locationName
    if (!hasContent) { clearDraft('addCatch'); return }
    saveDraft('addCatch', {
      fishName: selectedFish ? selectedFish.name : '',
      count,
      lengthCm,
      baitName,
      mode,
      releasedCount,
      photos: photos || [],
      recordLocation,
      locationName,
      locationAddress,
      location,
      caughtAtMs,
      pointId
    })
  },

  restoreDraft() {
    const draft = getDraft('addCatch')
    if (!draft) return
    const fish = draft.fishName ? decorateFish(findFish(draft.fishName)) : null
    const count = clampInt(draft.count, 1, 999, 1)
    const mode = draft.mode === 'keep' || draft.mode === 'part' ? draft.mode : 'rel'
    let releasedCount = clampInt(draft.releasedCount, 0, count, mode === 'rel' ? count : 0)
    if (mode === 'rel') releasedCount = count
    if (mode === 'keep') releasedCount = 0
    this.setData({
      fishIdx: fish ? FISH_SPECIES.findIndex(f => f.name === fish.name) : -1,
      selectedFish: fish,
      count,
      mode,
      releasedCount,
      keptCount: count - releasedCount,
      lengthCm: draft.lengthCm || '',
      baitName: draft.baitName || '',
      photos: Array.isArray(draft.photos) ? draft.photos.slice(0, PHOTO_MAX) : [],
      photoCount: Array.isArray(draft.photos) ? Math.min(draft.photos.length, PHOTO_MAX) : 0,
      recordLocation: typeof draft.recordLocation === 'boolean' ? draft.recordLocation : true,
      locationName: draft.locationName || '',
      locationAddress: draft.locationAddress || '',
      location: draft.location || null,
      caughtAtMs: draft.caughtAtMs || Date.now(),
      pointId: draft.pointId || this.data.pointId || ''
    })
  },

  // ===== 选鱼浮层 =====
  openFishSheet() {
    this.setData({ showFishSheet: true })
    this.refreshFishList(this.data.fishCat, '')
  },
  closeFishSheet() {
    this.setData({ showFishSheet: false, fishSearchMode: false, fishKeyword: '' })
    this.refreshFishList(this.data.fishCat, '')
  },
  onFishCatTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    this.setData({ fishCat: key })
    this.refreshFishList(key, '')
  },
  openFishSearch() {
    this.setData({ fishSearchMode: true, fishKeyword: '' })
    this.refreshFishList('all', '')
  },
  closeFishSearch() {
    this.setData({ fishSearchMode: false, fishKeyword: '' })
    this.refreshFishList(this.data.fishCat, '')
  },
  onFishSearchInput(e) {
    const keyword = e.detail.value || ''
    this.setData({ fishKeyword: keyword })
    this.refreshFishList('all', keyword)
  },
  onFishSearchClear() {
    this.setData({ fishKeyword: '' })
    this.refreshFishList('all', '')
  },

  refreshFishList(cat, keyword) {
    const favSet = {}
    DEFAULT_FAVORITES.forEach(n => { favSet[n] = true })
    let list = []
    if (keyword) {
      list = searchFish(keyword)
    } else if (cat === 'fav') {
      list = fishByNames(DEFAULT_FAVORITES)
    } else if (cat === 'target') {
      list = FISH_SPECIES.filter(f => f.isTarget)
    } else if (cat === 'recent') {
      list = this.data.recentFish.slice()
    } else {
      list = FISH_SPECIES.slice()
    }
    list = list.map(f => Object.assign(decorateFish(f), { isFav: !!favSet[f.name] }))
    this.setData({ fishList: list })
  },

  onFishTap(e) {
    if (this._longPressed) { this._longPressed = false; return }
    const name = e.currentTarget.dataset.name
    this.selectFish(name)
  },
  onFavFishTap(e) {
    if (this._longPressed) { this._longPressed = false; return }
    this.selectFish(e.currentTarget.dataset.name)
  },

  selectFish(name) {
    const fish = findFish(name)
    if (!fish) return
    const count = Number(this.data.count) || 1
    const mode = this.data.mode
    let releasedCount = clampInt(this.data.releasedCount, 0, count)
    if (mode === 'rel') releasedCount = count
    if (mode === 'keep') releasedCount = 0
    if (mode === 'part' && releasedCount >= count) releasedCount = count - 1
    this.setData({
      selectedFish: decorateFish(fish),
      fishIdx: FISH_SPECIES.findIndex(f => f.name === fish.name),
      showFishSheet: false,
      fishSearchMode: false,
      fishKeyword: '',
      releasedCount,
      keptCount: count - releasedCount
    })
    this.refreshFishList(this.data.fishCat, '')
  },

  // 长按鱼种：1 条放流快记（不入完整表单）
  onFishLongPress(e) {
    const name = e.currentTarget.dataset.name
    this._longPressed = true
    setTimeout(() => { this._longPressed = false }, 400)
    this.quickRecord(name)
  },

  async quickRecord(name) {
    if (this._quickSubmitting) return
    const fish = findFish(name)
    if (!fish) return
    const loggedIn = await ensureLogin()
    if (!loggedIn) return

    const finalLocation = this.data.recordLocation && this.data.location &&
      typeof this.data.location.latitude === 'number' ? this.data.location : null
    let finalPointName = ''
    if (this.data.pointId) finalPointName = this._fromPointName || this.data.locationName || ''
    else if (this.data.recordLocation) finalPointName = this.data.locationName || ''

    this._quickSubmitting = true
    wx.showLoading({ title: '快记中', mask: true })
    try {
      await quickAddFishCatch(fish.name, 1, {
        isReleased: true,
        releasedCount: 1,
        pointId: this.data.pointId || '',
        pointName: finalPointName,
        location: finalLocation,
        caughtAt: this.data.caughtAtMs
      })
      wx.hideLoading()
      this.rememberFish(fish.name)
      this.setData({ quickCount: this.data.quickCount + 1 })
      wx.showToast({ title: `已快记 ${fish.name} ×1（放流）`, icon: 'none' })
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: (err && err.message) || '快记失败', icon: 'none' })
    } finally {
      this._quickSubmitting = false
    }
  },

  // ===== 最近用过的鱼种（近 30 天 top5，本地缓存） =====
  loadRecentFish() {
    try {
      const raw = wx.getStorageSync(RECENT_KEY)
      const now = Date.now()
      const list = (Array.isArray(raw) ? raw : [])
        .filter(x => x && x.name && Number(x.ts) && now - Number(x.ts) <= RECENT_DAYS * 86400000)
      const map = {}
      list.forEach(x => {
        if (!map[x.name]) map[x.name] = { name: x.name, count: 0, last: 0 }
        map[x.name].count++
        map[x.name].last = Math.max(map[x.name].last, Number(x.ts))
      })
      const top = Object.values(map)
        .sort((a, b) => b.count - a.count || b.last - a.last)
        .slice(0, 5)
        .map(x => findFish(x.name))
        .filter(Boolean)
      this.setData({ recentFish: top })
    } catch (e) {
      this.setData({ recentFish: [] })
    }
  },

  rememberFish(name) {
    if (!name) return
    try {
      const now = Date.now()
      const raw = wx.getStorageSync(RECENT_KEY)
      const list = (Array.isArray(raw) ? raw : [])
        .filter(x => x && x.name && Number(x.ts) && now - Number(x.ts) <= RECENT_DAYS * 86400000)
        .filter(x => x.name !== name)
      const next = [{ name, ts: now }].concat(list).slice(0, 50)
      wx.setStorageSync(RECENT_KEY, next)
    } catch (e) { /* 忽略缓存失败 */ }
    this.loadRecentFish()
  },

  // ===== 数量 / 放流 =====
  onCountChange(e) {
    const op = e.currentTarget.dataset.op
    let count = Number(this.data.count) || 1
    if (op === 'minus') count = Math.max(1, count - 1)
    else if (op === 'plus') count = Math.min(999, count + 1)
    let releasedCount = this.data.releasedCount
    if (this.data.mode === 'rel') releasedCount = count
    if (this.data.mode === 'keep') releasedCount = 0
    if (this.data.mode === 'part') releasedCount = Math.min(releasedCount, count)
    this.setData({ count, releasedCount, keptCount: count - releasedCount })
  },

  onModeTap(e) {
    const mode = e.currentTarget.dataset.mode
    if (!mode) return
    const count = Number(this.data.count) || 1
    let releasedCount = this.data.releasedCount
    if (mode === 'rel') releasedCount = count
    else if (mode === 'keep') releasedCount = 0
    else if (mode === 'part' && (releasedCount <= 0 || releasedCount >= count)) releasedCount = 1
    this.setData({ mode, releasedCount, keptCount: count - releasedCount })
  },

  onReleasedChange(e) {
    const op = e.currentTarget.dataset.op
    const count = Number(this.data.count) || 1
    let releasedCount = Number(this.data.releasedCount) || 0
    if (op === 'minus') releasedCount = Math.max(0, releasedCount - 1)
    else if (op === 'plus') releasedCount = Math.min(count, releasedCount + 1)
    this.setData({ releasedCount, keptCount: count - releasedCount })
  },

  // ===== 长度 / 饵料 =====
  onLengthInput(e) {
    this.setData({ lengthCm: e.detail.value })
  },
  onLengthStep(e) {
    const op = e.currentTarget.dataset.op
    let v = parseFloat(this.data.lengthCm)
    if (isNaN(v)) v = 0
    if (op === 'minus') v = Math.max(0, Math.round((v - 1) * 10) / 10)
    else if (op === 'plus') v = Math.min(999, Math.round((v + 1) * 10) / 10)
    this.setData({ lengthCm: v > 0 ? String(v) : '' })
  },
  onBaitTap(e) {
    const name = e.currentTarget.dataset.name
    this.setData({ baitName: this.data.baitName === name ? '' : name })
  },

  // ===== 照片 =====
  onAddPhoto() {
    const remain = PHOTO_MAX - this.data.photos.length
    if (remain <= 0) {
      wx.showToast({ title: '最多 6 张照片', icon: 'none' })
      return
    }
    wx.showActionSheet({
      itemList: ['拍摄 1 张', `从相册选择（最多 ${remain} 张）`],
      success: res => {
        if (res.tapIndex === 0) this.pickPhotos('camera')
        else if (res.tapIndex === 1) this.pickPhotos('album')
      }
    })
  },

  pickPhotos(sourceType) {
    const remain = PHOTO_MAX - this.data.photos.length
    if (remain <= 0) return
    wx.chooseMedia({
      count: sourceType === 'camera' ? 1 : remain,
      mediaType: ['image'],
      sourceType: [sourceType],
      sizeType: ['compressed'],
      success: res => {
        const paths = (res.tempFiles || []).map(i => i.tempFilePath).filter(Boolean)
        const next = this.data.photos.concat(paths).slice(0, PHOTO_MAX)
        this.setData({ photos: next, photoCount: next.length })
      },
      fail: err => {
        if (err && err.errMsg && err.errMsg.indexOf('cancel') > -1) return
        wx.showToast({ title: '选择照片失败', icon: 'none' })
      }
    })
  },

  onPhotoRemove(e) {
    const index = e.currentTarget.dataset.index
    const photos = this.data.photos.slice()
    photos.splice(index, 1)
    this.setData({ photos, photoCount: photos.length })
  },

  onPhotoPreview(e) {
    const current = e.currentTarget.dataset.path
    if (!current) return
    const photos = this.data.photos || []
    // 编辑模式可能包含云 fileID，previewImage 需要临时链接
    if (!photos.some(p => p.indexOf('cloud://') === 0)) {
      wx.previewImage({ current, urls: photos })
      return
    }
    wx.showLoading({ title: '加载照片', mask: true })
    wx.cloud.getTempFileURL({ fileList: photos })
      .then(res => {
        wx.hideLoading()
        const map = {}
        ;(res.fileList || []).forEach(i => {
          if (i.fileID && i.tempFileURL) map[i.fileID] = i.tempFileURL
        })
        wx.previewImage({ current: map[current] || current, urls: photos.map(p => map[p] || p) })
      })
      .catch(() => {
        wx.hideLoading()
        wx.previewImage({ current, urls: photos })
      })
  },

  // ===== 照片失败重试（上次保存后上传失败的照片） =====
  loadPendingPhotos() {
    const pending = readPendingPhotos()
    if (!pending || !pending.recordId) return
    const failed = Array.isArray(pending.failedPaths) ? pending.failedPaths.length : 0
    const syncCount = pending.attachPending && Array.isArray(pending.photos) ? pending.photos.length : 0
    const count = failed || syncCount
    if (count) {
      this.setData({
        pendingPhotoCount: count,
        pendingPhotoRecordId: pending.recordId
      })
    }
  },

  async onRetryPendingPhotos() {
    if (this._retryingPhotos) return
    const pending = readPendingPhotos()
    if (!pending || !pending.recordId) {
      this.setData({ pendingPhotoCount: 0, pendingPhotoRecordId: '' })
      return
    }
    const loggedIn = await ensureLogin()
    if (!loggedIn) return

    this._retryingPhotos = true
    wx.showLoading({ title: '重试上传', mask: true })
    try {
      const recordId = pending.recordId
      const remotePhotos = Array.isArray(pending.photos) ? pending.photos.slice() : []
      const failedPaths = Array.isArray(pending.failedPaths) ? pending.failedPaths.slice() : []
      let failed = []
      let uploaded = []
      let attachFailed = false

      if (failedPaths.length) {
        const openid = await getOpenId()
        const results = await Promise.allSettled(
          failedPaths.map((path, i) => this.uploadPhoto(openid, recordId, path, i))
        )
        results.forEach((r, i) => {
          if (r.status === 'fulfilled' && r.value) uploaded.push(r.value)
          else failed.push(failedPaths[i])
        })
      }

      const allPhotos = remotePhotos.concat(uploaded).slice(0, PHOTO_MAX)
      if (allPhotos.length) {
        try {
          await attachFishPhotos(recordId, allPhotos)
        } catch (e) {
          attachFailed = true
        }
      }

      wx.hideLoading()
      if (failed.length || attachFailed) {
        writePendingPhotos({
          recordId,
          photos: allPhotos,
          failedPaths: failed,
          attachPending: attachFailed
        })
        this.setData({
          pendingPhotoCount: failed.length || allPhotos.length,
          pendingPhotoRecordId: recordId
        })
        wx.showToast({ title: '仍有照片未同步，可稍后再试', icon: 'none' })
      } else {
        clearPendingPhotos()
        this.setData({ pendingPhotoCount: 0, pendingPhotoRecordId: '' })
        wx.showToast({ title: '照片已同步', icon: 'success' })
      }
    } catch (err) {
      wx.hideLoading()
      wx.showToast({ title: (err && err.message) || '重试失败', icon: 'none' })
    } finally {
      this._retryingPhotos = false
    }
  },

  // ===== 位置（沿用原逻辑） =====
  onLocationToggle(e) {
    const recordLocation = !!e.detail.value
    this.setData({ recordLocation })
    if (recordLocation && !this.data.location) {
      this.fetchCurrentLocation(true)
    }
  },

  fetchCurrentLocation(silent = false) {
    wx.getLocation({
      type: 'gcj02',
      success: res => {
        const location = { latitude: res.latitude, longitude: res.longitude }
        this.setData({
          location,
          locationName: '当前位置',
          locationAddress: `${res.latitude.toFixed(4)}, ${res.longitude.toFixed(4)}`
        })
      },
      fail: () => {
        if (!silent) wx.showToast({ title: '需要定位权限', icon: 'none' })
      }
    })
  },

  onCurrentLocation() {
    this.fetchCurrentLocation(false)
  },

  onMapPicker() {
    wx.chooseLocation({
      success: res => {
        this.setData({
          locationName: res.name || '地图选点',
          locationAddress: res.address || '',
          location: { latitude: res.latitude, longitude: res.longitude }
        })
      },
      fail: err => {
        if (err.errMsg && err.errMsg.indexOf('cancel') > -1) return
        wx.showToast({ title: '选点失败', icon: 'none' })
      }
    })
  },

  onMyFavorites() {
    wx.showToast({ title: '我的收藏功能开发中', icon: 'none' })
  },

  // ===== 上传单张照片 =====
  uploadPhoto(openid, recordId, filePath, index) {
    const cloudPath = `fish_catch/${openid || 'anonymous'}/${recordId}/${Date.now()}_${index}.jpg`
    return wx.cloud.uploadFile({ cloudPath, filePath }).then(res => res.fileID)
  },

  // ===== 提交 =====
  async submit() {
    if (this.data.submitting) return
    const loggedIn = await ensureLogin()
    if (!loggedIn) return

    const {
      selectedFish, count, lengthCm, mode, releasedCount, baitName,
      recordLocation, location, locationName, caughtAtMs, pointId, photos
    } = this.data
    if (!selectedFish) return wx.showToast({ title: '请选择鱼种', icon: 'none' })
    const total = Number(count) || 0
    if (total < 1) return wx.showToast({ title: '数量至少为 1', icon: 'none' })

    let released = mode === 'rel' ? total : mode === 'keep' ? 0 : clampInt(releasedCount, 0, total)
    const isReleased = released > 0

    let finalLocation = null
    let finalPointName = ''
    if (recordLocation && location && typeof location.latitude === 'number') {
      finalLocation = location
      finalPointName = locationName || ''
    }
    if (pointId) finalPointName = this._fromPointName || finalPointName || locationName || ''

    const isEditing = !!this.data.editingId
    const remotePhotos = (photos || []).filter(p => p.indexOf('cloud://') === 0).slice(0, PHOTO_MAX)
    const payload = {
      fishName: selectedFish.name,
      count: total,
      // 编辑时保留原重量/备注；新增时为空
      weight: isEditing ? this._originWeight : '',
      lengthCm: lengthCm === '' ? null : lengthCm,
      isReleased,
      releasedCount: released,
      photos: isEditing ? remotePhotos : [],
      caughtAt: caughtAtMs,
      pointId: pointId || '',
      pointName: finalPointName,
      bait: baitName,
      remark: isEditing ? (this._originRemark || '') : '',
      location: finalLocation
    }

    this.setData({ submitting: true })
    wx.showLoading({ title: '保存中', mask: true })

    try {
      const saved = isEditing
        ? await saveFishCatch(payload, this.data.editingId)
        : await saveFishCatch(payload)
      const recordId = saved._id
      const localPaths = (photos || []).filter(p => p.indexOf('cloud://') !== 0)
      let failedPaths = []
      let uploaded = []
      let attachFailed = false

      if (localPaths.length) {
        const openid = await getOpenId()
        const results = await Promise.allSettled(
          localPaths.map((path, i) => this.uploadPhoto(openid, recordId, path, i))
        )
        results.forEach((r, i) => {
          if (r.status === 'fulfilled' && r.value) uploaded.push(r.value)
          else failedPaths.push(localPaths[i])
        })
      }

      const allPhotos = remotePhotos.concat(uploaded).slice(0, PHOTO_MAX)
      if (allPhotos.length) {
        try {
          await attachFishPhotos(recordId, allPhotos)
        } catch (e) {
          attachFailed = true
        }
      }

      wx.hideLoading()
      this._submitted = true
      clearDraft('addCatch')
      this.rememberFish(selectedFish.name)

      if (failedPaths.length || attachFailed) {
        writePendingPhotos({
          recordId,
          photos: allPhotos,
          failedPaths,
          attachPending: attachFailed
        })
        wx.showToast({
          title: failedPaths.length
            ? `已保存，${failedPaths.length} 张照片待重试`
            : '已保存，照片待同步',
          icon: 'none'
        })
      } else {
        wx.showToast({ title: isEditing ? '已保存修改' : '已加入本次出勤', icon: 'success' })
      }
      setTimeout(() => wx.navigateBack(), 900)
    } catch (err) {
      wx.hideLoading()
      this.setData({ submitting: false })
      wx.showToast({ title: (err && err.message) || '记录失败', icon: 'none' })
    }
  }
})
