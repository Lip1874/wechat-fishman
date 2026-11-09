const { call, getOpenId, removeFishCatch } = require('../../utils/api')
const { weatherEmoji } = require('../../utils/weather')
const { reverseGeocode } = require('../../utils/geo')
const { formatDistance } = require('../../utils/settings')
const { getFishIcon, FALLBACK_EMOJI } = require('../../config/fishImage')

// 收费类型 -> 标签颜色（与首页风格一致）
const FEE_CLASS_MAP = {
  '免费野钓': 'tag-green',
  '黑坑': 'tag-orange',
  '休闲收费塘': 'tag-blue',
  '禁钓': 'tag-red'
}

// ---- 编辑表单可选项（与新增钓点页保持一致，复用项目基础字典）----
const FISH_TIME_ARR = ['清晨', '上午', '中午', '下午', '傍晚', '夜间', '全天']
const WATER_LEVEL_ARR = ['平水', '涨水', '落水']
const WIND_WAVE_ARR = ['无风浪', '微风浪', '中风浪', '大风浪']
const STATUS_ARR = ['正常', '作废']
// 兜底默认选项（个人字典无数据时使用，与 addPoint 页一致）
const DEFAULT_WATER = ['江河', '水库', '河道', '塘', '湖泊', '溪流']
const DEFAULT_FISH = ['鲫鱼', '鲤鱼', '草鱼', '青鱼', '鲢鳙', '黑鱼', '翘嘴', '马口', '罗非', '鲶鱼', '黄颡鱼', '白条', '鳜鱼', '其他']

// 保存失败时的友好提示：云函数业务错误（带 code）透出服务端文案；
// 网络层异常（无 code）统一提示网络问题，绝不向用户抛出原始报错
function friendlyError(err) {
  if (!err) return '操作失败，请稍后重试'
  if (err.code) return err.message || '操作失败，请稍后重试'
  return '网络异常，请检查网络后重试'
}

// 位置展示：过长地址做中间省略，保证右侧「导航」箭头不被挤掉
function truncateMiddle(str, max) {
  const s = String(str || '')
  if (s.length <= max) return s
  const head = Math.ceil((max - 1) / 2)
  return s.slice(0, head) + '…' + s.slice(s.length - (max - 1 - head))
}

Page({
  data: {
    info: null,
    current: 0,
    distance: '',                // 距离我的位置
    locText: '',                 // 位置胶囊展示文案（中间省略）
    metaChips: [],               // 辅助信息胶囊（默认展示前 4 个）
    metaMoreCount: 0,            // 剩余未展示的胶囊数量
    metaExpanded: false,         // 辅助信息是否展开
    weather: null,               // 钓点点位实况天气
    weatherAddr: '',             // 逆地址解析出的钓点具体地址
    weatherStatus: 'loading',    // loading=加载中 ok=正常 error=接口异常 nopos=无坐标
    weatherError: '',            // 接口异常时的具体原因（便于排查）
    // ---- 编辑状态 ----
    isEdit: false,               // 是否处于编辑模式
    saving: false,               // 保存中标记（防重复提交）
    feeTypeArr: ['免费野钓', '黑坑', '休闲收费塘', '禁钓'],
    feeTypeIdx: 0,
    waterTypeArr: [],            // 河道/水域类型字典 [{label,value}]
    waterTypeIdx: -1,
    fishArr: [],                 // 鱼种字典
    fishOptions: [],             // 带选中态的面板选项 [{label,value,checked}]
    fishSelected: [],            // 已选目标鱼种
    fishTimeArr: FISH_TIME_ARR,
    fishTimeIdx: -1,
    waterLevelArr: WATER_LEVEL_ARR,
    waterLevelIdx: -1,
    windWaveArr: WIND_WAVE_ARR,
    windWaveIdx: -1,
    statusArr: STATUS_ARR,
    statusIdx: 0,
    showFishPanel: false,        // 鱼种多选面板是否显示
    panelOptions: [],            // 当前鱼种面板展示的选项
    panelCount: 0,               // 当前面板已选数量
    tempImages: [],              // 编辑中的图片（云端 fileID 或本地临时路径）
    mapMarkers: [],
    catchStats: null,            // 该钓点最近渔获 + 鱼种统计（dianpointService.catchStats）
    catchSheetOpen: false,       // 单条渔获弹层
    catchActive: null,           // 当前弹层展示的记录
    form: {
      name: '',
      feeType: '',
      waterType: '',
      fishStr: '',
      depth: '',
      fishTime: '',
      bait: '',
      waterLevel: '',
      windWave: '',
      status: '正常',
      park: '',
      remark: '',
      longitude: '',
      latitude: '',
      images: []
    }
  },
  onLoad(options) {
    this.pointId = options.id;
    this.share = options.share === '1';
    wx.showShareMenu({ withShareTicket: false });
    this.getUserLocation();
  },
  // 每次页面显示时刷新（首次进入、从其他页返回都会重新拉取）
  // 编辑模式下不重载，避免覆盖用户未保存的修改
  onShow() {
    if (this.pointId && !this.data.isEdit) this.loadDetail();
  },
  // 通过云函数加载详情（云函数校验私有本人/团队成员，分享模式可临时查看）
  async loadDetail() {
    try {
      const res = await call('dianpointService', { action: 'get', id: this.pointId, share: this.share });
      const p = res.point;
      // 记录「展示用临时链接 -> 云存储 fileID」映射：编辑保存时写回 fileID，
      // 否则临时链接会被当成图片地址入库，过期后图片全部失效
      const urlList = Array.isArray(p.images) ? p.images : [];
      const idList = Array.isArray(p.imageFileIds) ? p.imageFileIds : [];
      this._imgUrlToFileId = {};
      urlList.forEach((u, i) => { if (idList[i]) this._imgUrlToFileId[u] = idList[i] });
      // 兼容历史数据：status 缺省视为正常
      const invalid = p.status === '作废';
      this.setData({
        info: {
          ...p,
          invalid,
          fishCaught: p.fishCaught || [],
          weatherSnap: p.weather || null,
          weatherSnapEmoji: (p.weather && p.weather.icon) ? weatherEmoji(p.weather.icon) : '🌤',
          tagClass: FEE_CLASS_MAP[p.feeType] || 'tag-green',
          creatorShort: p.creatorName || (p.createOpenid ? p.createOpenid.slice(-6) : '')
        },
        current: 0
      });
      this.buildMetaChips(p);
      this.refreshLocText();
      this.calcDistanceToUser();
      // 使用钓点自身经纬度获取实况天气（不获取手机定位）
      this.loadPointWeather(p);
      // 加载该钓点的最近渔获与鱼种统计（失败静默，不影响详情展示）
      this.loadCatchStats();
      // 私有钓点可编辑时，预加载我的团队（供「移到团队」使用）
      if (p.canEdit && !p.teamId) this.loadMyTeams();
    } catch (err) {
      console.error("加载钓点失败", err);
      wx.showToast({ title: err.message || "钓点不存在或已删除", icon: "none" });
      if (this._quietLoad) {
        // 保存成功后的静默刷新：失败仅提示，不自动返回（避免刷新抖动）
        this._quietLoad = false;
      } else {
        setTimeout(() => wx.navigateBack(), 800);
      }
    }
  },
  // 使用钓点保存的经纬度获取实况天气（失败仅降级展示，不影响备注/鱼种等查看）
  loadPointWeather(p) {
    if (p.latitude && p.longitude) {
      this.fetchWeather(p.latitude, p.longitude);
    } else {
      this.setData({ weatherStatus: 'nopos' });
    }
  },
  // 调用 getWeather 云函数拉取实况天气
  fetchWeather(lat, lng) {
    if (!lat || !lng) return;
    // 逆地址解析钓点坐标 -> 具体地址（仅展示用，失败静默降级到和风反查的区县名）
    reverseGeocode(lat, lng).then(addr => {
      if (addr) {
        this.setData({ weatherAddr: addr });
        this.refreshLocText();
      }
    }).catch(() => { });
    call('getWeather', { lat, lon: lng, type: 'now' })
      .then(res => {
        if (!res.weather) throw new Error('无天气数据');
        this.setData({
          weather: Object.assign({}, res.weather, { emoji: weatherEmoji(res.weather.icon) }),
          weatherStatus: 'ok'
        });
      })
      .catch(err => {
        console.error('获取钓点天气失败', err);
        this.setData({
          weatherStatus: 'error',
          weatherError: (err && err.message) || '天气暂时不可用'
        });
      });
  },
  // 手动刷新钓点位天气（仍使用钓点自身坐标）
  onRefreshWeather() {
    const p = this.data.info;
    if (!p) return;
    this.setData({ weatherStatus: 'loading' });
    this.loadPointWeather(p);
  },
  // 加载我的团队列表（移到团队时选择用）
  loadMyTeams() {
    call('teamService', { action: 'getMyTeams' })
      .then(res => { this.myTeams = res.teams || [] })
      .catch(() => { this.myTeams = [] })
  },
  // 把私有钓点移动到团队
  moveToTeam() {
    const p = this.data.info;
    if (!p || p.teamId) return;
    if (!this.myTeams) {
      this.myTeams = [];
      this.loadMyTeams();
    }
    if (!this.myTeams.length) {
      wx.showModal({
        title: '暂无团队',
        content: '请先创建或加入一个团队，再移动钓点',
        confirmText: '去团队',
        success: (r) => { if (r.confirm) wx.switchTab({ url: '/pages/teamList/teamList' }) }
      });
      return;
    }
    wx.showActionSheet({
      itemList: this.myTeams.slice(0, 6).map(t => t.teamName),
      success: (res) => {
        const team = this.myTeams[res.tapIndex];
        if (team) this.confirmMove(team);
      }
    })
  },
  // 二次确认后执行移动
  confirmMove(team) {
    const p = this.data.info;
    wx.showModal({
      title: '移动到团队',
      content: `将「${p.name}」移动到「${team.teamName}」？`,
      confirmText: '移动',
      success: (r) => {
        if (!r.confirm) return;
        wx.showLoading({ title: '移动中' });
        call('dianpointService', { action: 'moveToTeam', id: this.pointId, teamId: team._id })
          .then(() => {
            wx.hideLoading();
            wx.showToast({ title: '已移动到团队' });
            // 跳回列表页并刷新（首页 onShow 会自动重新拉取）
            setTimeout(() => wx.reLaunch({ url: '/pages/index/index' }), 1000);
          })
          .catch(err => {
            wx.hideLoading();
            wx.showToast({ title: err.message || '移动失败', icon: 'none' });
          })
      }
    })
  },
  // 获取当前定位（用于展示与我的距离）
  getUserLocation() {
    wx.getLocation({
      type: 'gcj02',
      success: res => {
        this.userLat = res.latitude;
        this.userLng = res.longitude;
        this.calcDistanceToUser();
      },
      fail: () => {
        // 定位失败则不展示距离
      }
    })
  },
  // 计算并展示"距离我的位置"
  calcDistanceToUser() {
    const info = this.data.info;
    if (!info || !info.latitude || this.userLat === undefined) return;
    const R = 6371;
    const rad = d => d * Math.PI / 180;
    const dLat = rad(info.latitude - this.userLat);
    const dLng = rad(info.longitude - this.userLng);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(this.userLat)) * Math.cos(rad(info.latitude)) * Math.sin(dLng / 2) ** 2;
    const d = R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    this.setData({ distance: formatDistance(d) }, () => this.refreshLocText());
  },
  // 轮播滑动时同步当前索引
  onSwiperChange(e) {
    this.setData({ current: e.detail.current });
  },
  // 上一张
  prevImg() {
    const len = this.data.info.images.length;
    this.setData({ current: (this.data.current - 1 + len) % len });
  },
  // 下一张
  nextImg() {
    const len = this.data.info.images.length;
    this.setData({ current: (this.data.current + 1) % len });
  },
  previewImg(e) {
    const src = e.target.dataset.src;
    wx.previewImage({
      urls: this.data.info.images,
      current: src
    })
  },
  openNav() {
    const p = this.data.info;
    wx.openLocation({
      latitude: p.latitude,
      longitude: p.longitude,
      name: p.name,
      address: p.placeName || p.address || '',
      scale: 14
    })
  },
  // 组装辅助信息胶囊（仅展示层，不改数据字段）
  buildMetaChips(info) {
    const i = info || {}
    const chips = []
    if (i.park) chips.push('停车 ' + i.park)
    if (i.depth) chips.push('水深 ' + i.depth + 'm')
    if (i.waterLevel) chips.push('水位 ' + i.waterLevel)
    if (i.windWave) chips.push('风浪 ' + i.windWave)
    if (i.bait) chips.push('饵 ' + i.bait)
    if (i.fish && i.fish.length) chips.push('鱼种 ' + i.fish.join('/'))
    if (i.fishTime) chips.push('作钓 ' + i.fishTime)
    this._allMetaChips = chips
    this.applyMetaChips()
  },
  // 折叠态最多展示前 4 个胶囊，其余收进「更多」
  applyMetaChips() {
    const all = this._allMetaChips || []
    const limit = 4
    const expanded = !!this.data.metaExpanded
    this.setData({
      metaChips: expanded ? all : all.slice(0, limit),
      metaMoreCount: all.length > limit ? all.length - limit : 0
    })
  },
  // 展开/收起辅助信息
  toggleMeta() {
    this.setData({ metaExpanded: !this.data.metaExpanded }, () => this.applyMetaChips())
  },
  // 位置胶囊文案：地点名 + 详细地址（优先新字段，缺失时走老兜底链）+ 距离
  refreshLocText() {
    const p = this.data.info || {}
    const snap = p.weatherSnap || {}
    const picked = p.placeName && p.address ? p.placeName + ' ' + p.address : (p.placeName || p.address || '')
    const place = picked || snap.place || this.data.weatherAddr ||
      (p.latitude && p.longitude ? p.latitude + ', ' + p.longitude : '位置未填写')
    const text = truncateMiddle(place, 18)
    const distance = this.data.distance
    this.setData({ locText: distance ? text + ' · 距我 ' + distance : text })
  },

  // AI 钓点分析入口
  goPointAnalysis() {
    const p = this.data.info;
    if (!p) return
    const name = encodeURIComponent(p.name || '')
    wx.navigateTo({
      url: `/pages/pointAnalysis/pointAnalysis?pointId=${this.pointId}&pointName=${name}`
    })
  },

  // 记录渔获入口：携带 pointId 跳转记渔获页，实现鱼获↔钓点闭环
  goAddCatch() {
    const p = this.data.info;
    if (!p) return
    const name = encodeURIComponent(p.name || '')
    const lat = p.latitude ? `&latitude=${p.latitude}` : ''
    const lng = p.longitude ? `&longitude=${p.longitude}` : ''
    wx.navigateTo({
      url: `/pages/addCatch/addCatch?pointId=${this.pointId}&pointName=${name}${lat}${lng}`
    })
  },

  // 加载该钓点的渔获统计（最近90天）：最近渔获列表 + 鱼种计数
  async loadCatchStats() {
    try {
      const res = await call('dianpointService', { action: 'catchStats', id: this.pointId })
      const recent = (res.recent || []).map(r => {
        const count = Number(r.count) || 0
        const released = Math.max(0, Math.min(count, Number(r.releasedCount) || 0))
        const photos = Array.isArray(r.photos) ? r.photos.filter(Boolean).slice(0, 3) : []
        let caughtAtText = ''
        let caughtAtFullText = ''
        if (r.caughtAtMs) {
          const d = new Date(r.caughtAtMs)
          const pad = n => (n < 10 ? '0' + n : '' + n)
          caughtAtText = `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
          caughtAtFullText = `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`
        }
        const icon = getFishIcon(r.fishName)
        let releaseLabel = '带走'
        if (count > 0 && released >= count) releaseLabel = '放流'
        else if (released > 0) releaseLabel = '部分放流'
        return {
          ...r,
          count,
          releasedCount: released,
          keepCount: Math.max(0, count - released),
          photos,
          photoMore: Math.max(0, photos.length - 1),
          releaseLabel,
          tagClass: released > 0 ? 'catch-tag-release' : 'catch-tag-keep',
          caughtAtText,
          caughtAtFullText,
          icon,
          iconEmoji: icon ? '' : FALLBACK_EMOJI
        }
      })
      this.setData({
        catchStats: {
          totalCount: res.totalCount || 0,
          releaseCount: res.releaseCount || 0,
          recordCount: res.recordCount || 0,
          species: res.species || [],
          recent
        }
      })
    } catch (err) {
      console.warn('加载渔获统计失败', err)
      this.setData({ catchStats: null })
    }
  },

  // 打开单条渔获弹层（不新增页面，展示该次全部字段）
  openCatchSheet(e) {
    const idx = e.currentTarget.dataset.index
    const rec = this.data.catchStats && this.data.catchStats.recent[idx]
    if (!rec) return
    this.setData({ catchSheetOpen: true, catchActive: rec })
  },
  closeCatchSheet() {
    this.setData({ catchSheetOpen: false })
  },
  // 弹层照片全屏预览（云 fileID 先换临时链接，previewImage 不认 cloud://）
  previewCatchPhoto(e) {
    const current = e.currentTarget.dataset.current || ''
    const photos = (this.data.catchActive && this.data.catchActive.photos) || []
    if (!photos.length) return
    const hasCloud = photos.some(p => p.indexOf('cloud://') === 0)
    if (!hasCloud) {
      wx.previewImage({ current: current || photos[0], urls: photos })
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
        const urls = photos.map(p => map[p] || p)
        wx.previewImage({ current: map[current] || urls[0], urls })
      })
      .catch(() => {
        wx.hideLoading()
        wx.previewImage({ current: current || photos[0], urls: photos })
      })
  },
  // 弹层底部：查看该钓点全部渔获（fishLog 按 pointId 过滤，仅本人记录）
  goPointFishLogs() {
    const p = this.data.info || {}
    const name = encodeURIComponent(p.name || '')
    this.setData({ catchSheetOpen: false })
    wx.navigateTo({
      url: `/pages/fishLog/fishLog?pointId=${this.pointId}&pointName=${name}`
    })
  },
  // 弹层底部：编辑该条记录（复用 addCatch 表单）
  editCatch() {
    const rec = this.data.catchActive
    if (!rec || !rec.isMine) return
    this.setData({ catchSheetOpen: false })
    wx.navigateTo({ url: `/pages/addCatch/addCatch?id=${rec._id}&edit=1` })
  },
  // 弹层底部：删除该条记录（前端先判归属，服务端 remove 再次校验）
  deleteCatch() {
    const rec = this.data.catchActive
    if (!rec || !rec.isMine) return
    wx.showModal({
      title: '删除渔获',
      content: `确认删除「${rec.fishName} ×${rec.count}」这条记录？照片会一并清理`,
      confirmText: '删除',
      confirmColor: '#e64340',
      success: r => {
        if (!r.confirm) return
        wx.showLoading({ title: '删除中', mask: true })
        removeFishCatch(rec._id)
          .then(() => {
            wx.hideLoading()
            this.setData({ catchSheetOpen: false, catchActive: null })
            wx.showToast({ title: '已删除', icon: 'success' })
            this.loadCatchStats()
          })
          .catch(err => {
            wx.hideLoading()
            wx.showToast({ title: (err && err.message) || '删除失败', icon: 'none' })
          })
      }
    })
  },

  // ================= 内联编辑 =================
  // 进入编辑模式：从详情数据快照出表单，切换所有可修改字段为可输入/可选择状态
  startEdit() {
    const p = this.data.info;
    if (!p || !p.canEdit) return;
    // 数据快照：取消编辑时据此恢复原始详情数据
    this._origin = Object.assign({}, p);
    const fishArr = (p.fish || []).slice();
    const form = {
      name: p.name || '',
      feeType: p.feeType || '',
      waterType: p.waterType || '',
      fishStr: fishArr.join(','),
      depth: p.depth || '',
      fishTime: p.fishTime || '',
      bait: p.bait || '',
      waterLevel: p.waterLevel || '',
      windWave: p.windWave || '',
      status: p.status || '正常',
      park: p.park || '',
      remark: p.remark || '',
      longitude: p.longitude || '',
      latitude: p.latitude || '',
      placeName: p.placeName || '',
      address: p.address || '',
      images: p.images || []
    };
    const feeTypeIdx = this.data.feeTypeArr.indexOf(p.feeType);
    const waterTypeIdx = p.waterType ? this.data.waterTypeArr.findIndex(i => i.value === p.waterType) : -1;
    const fishTimeIdx = FISH_TIME_ARR.indexOf(p.fishTime || '');
    const waterLevelIdx = WATER_LEVEL_ARR.indexOf(p.waterLevel || '');
    const windWaveIdx = WIND_WAVE_ARR.indexOf(p.windWave || '');
    const statusIdx = STATUS_ARR.indexOf(p.status || '正常');
    this.setData({
      isEdit: true,
      form,
      feeTypeIdx: feeTypeIdx >= 0 ? feeTypeIdx : 0,
      waterTypeIdx: waterTypeIdx >= 0 ? waterTypeIdx : -1,
      fishTimeIdx: fishTimeIdx >= 0 ? fishTimeIdx : -1,
      waterLevelIdx: waterLevelIdx >= 0 ? waterLevelIdx : -1,
      windWaveIdx: windWaveIdx >= 0 ? windWaveIdx : -1,
      statusIdx: statusIdx >= 0 ? statusIdx : 0,
      fishSelected: fishArr,
      tempImages: (p.images || []).slice(),
      mapMarkers: p.latitude ? [{ id: 0, latitude: p.latitude, longitude: p.longitude, width: 32, height: 32 }] : []
    });
    this.syncFishOptions();
    // 懒加载河道类型/鱼种字典（point_option），加载完成后自动回填选中索引
    this.initOptions();
    wx.setNavigationBarTitle({ title: '编辑钓点' });
    // 回到顶部，便于用户从第一项开始修改
    setTimeout(() => wx.pageScrollTo({ scrollTop: 0, duration: 250 }), 100);
  },
  // 取消编辑：恢复只读详情（info 未被修改，直接退出编辑态即可）
  cancelEdit() {
    if (this.data.saving) return;
    wx.showModal({
      title: '放弃编辑',
      content: '确定放弃本次修改吗？未保存的改动将丢失',
      confirmText: '放弃',
      cancelText: '继续编辑',
      success: (r) => {
        if (r.confirm) this.exitEdit();
      }
    })
  },
  // 退出编辑态：清理编辑相关状态，标题恢复
  exitEdit() {
    this._origin = null;
    this.setData({
      isEdit: false,
      saving: false,
      showFishPanel: false
    });
    wx.setNavigationBarTitle({ title: '钓点详情' });
  },
  // 保存修改：必填校验 -> 上传图片 -> 调用云函数更新 -> 成功切回只读并刷新
  async saveEdit() {
    if (this.data.saving) return;
    const f = this.data.form;
    // 必填项校验（与服务端一致，避免无谓请求）
    if (!f.name) return wx.showToast({ title: '请填写钓点名称', icon: 'none' });
    if (!f.feeType) return wx.showToast({ title: '请选择收费类型', icon: 'none' });
    if (!f.longitude || !f.latitude) return wx.showToast({ title: '请选择钓点位置', icon: 'none' });
    // 水深范围校验，防止手误填离谱数字
    if (f.depth) {
      const d = parseFloat(f.depth);
      if (isNaN(d) || d <= 0 || d > 30) {
        return wx.showToast({ title: '水深需在 0.1-30 米之间', icon: 'none' });
      }
    }

    this.setData({ saving: true });
    wx.showLoading({ title: '保存中', mask: true });
    try {
      const imgIds = await this.uploadImages();
      const fishArr = f.fishStr.split(/[,，]/).filter(s => s.trim());
      // 钓获鱼种/天气快照详情页不展示编辑控件，原样保留不覆盖
      const origin = this._origin || this.data.info || {};
      const payload = {
        name: f.name,
        feeType: f.feeType,
        waterType: f.waterType,
        fish: fishArr,
        fishCaught: origin.fishCaught || [],
        depth: f.depth,
        fishTime: f.fishTime,
        bait: f.bait,
        waterLevel: f.waterLevel,
        windWave: f.windWave,
        park: f.park,
        remark: f.remark,
        longitude: f.longitude,
        latitude: f.latitude,
        // 位置文案：未改位置时沿用原值，避免编辑其他字段把已存地点名/地址冲掉
        placeName: f.placeName !== undefined ? f.placeName : (origin.placeName || ''),
        address: f.address !== undefined ? f.address : (origin.address || ''),
        images: imgIds,
        status: f.status || '正常'
      };
      await call('dianpointService', {
        action: 'save',
        id: this.pointId,
        mode: origin.teamId ? 'team' : 'private',
        teamId: origin.teamId || '',
        data: payload
      });
      wx.hideLoading();
      this.setData({ saving: false });
      wx.showToast({ title: '保存成功' });
      // 切回只读详情状态并重新拉取最新数据（静默刷新，失败不回退页面）
      this.exitEdit();
      this._quietLoad = true;
      setTimeout(() => this.loadDetail(), 600);
    } catch (err) {
      wx.hideLoading();
      this.setData({ saving: false });
      console.error('保存钓点失败', err);
      wx.showToast({ title: friendlyError(err), icon: 'none' });
    }
  },
  // ---- 表单输入 ----
  onInput(e) {
    const key = e.target.dataset.key;
    const form = this.data.form;
    form[key] = e.detail.value;
    this.setData({ form });
  },
  // 收费类型标签选择
  onTagTap(e) {
    const idx = e.currentTarget.dataset.index;
    const val = this.data.feeTypeArr[idx];
    if (!val) return;
    const form = this.data.form;
    form.feeType = val;
    this.setData({ form, feeTypeIdx: idx });
  },
  // 河道/水域类型下拉（picker 显示 label，存储 value）
  onWaterTypePicker(e) {
    const idx = e.detail.value;
    const item = this.data.waterTypeArr[idx];
    if (!item) return;
    const form = this.data.form;
    form.waterType = item.value;
    this.setData({ form, waterTypeIdx: idx });
  },
  // 作钓时间选择
  onFishTimePicker(e) {
    const idx = e.detail.value;
    const val = this.data.fishTimeArr[idx];
    if (!val) return;
    const form = this.data.form;
    form.fishTime = val;
    this.setData({ form, fishTimeIdx: idx });
  },
  // 水位选择
  onWaterLevelPicker(e) {
    const idx = e.detail.value;
    const val = this.data.waterLevelArr[idx];
    if (!val) return;
    const form = this.data.form;
    form.waterLevel = val;
    this.setData({ form, waterLevelIdx: idx });
  },
  // 风浪选择
  onWindWavePicker(e) {
    const idx = e.detail.value;
    const val = this.data.windWaveArr[idx];
    if (!val) return;
    const form = this.data.form;
    form.windWave = val;
    this.setData({ form, windWaveIdx: idx });
  },
  // 钓点状态选择（正常/作废）
  onStatusTap(e) {
    const idx = e.currentTarget.dataset.index;
    const val = this.data.statusArr[idx];
    if (!val) return;
    const form = this.data.form;
    form.status = val;
    this.setData({ form, statusIdx: idx });
  },
  // ---- 鱼种多选面板 ----
  openFishPanel() {
    this.setData({ showFishPanel: true, panelOptions: this.data.fishOptions, panelCount: this.data.fishSelected.length });
  },
  closeFishPanel() {
    this.setData({ showFishPanel: false });
  },
  // 根据已选数组生成面板选项（label 展示、value 存储）
  buildFishOptions(selected) {
    return this.data.fishArr.map(item => ({
      label: item.label,
      value: item.value,
      checked: selected.indexOf(item.value) > -1
    }));
  },
  // 刷新鱼种面板的选中态
  syncFishOptions() {
    const fishOptions = this.buildFishOptions(this.data.fishSelected);
    this.setData({ fishOptions, panelOptions: fishOptions, panelCount: this.data.fishSelected.length });
  },
  onFishToggle(e) {
    const val = e.currentTarget.dataset.value;
    const selected = this.data.fishSelected.slice();
    const pos = selected.indexOf(val);
    if (pos >= 0) selected.splice(pos, 1);
    else selected.push(val);
    const fishOptions = this.buildFishOptions(selected);
    this.setData({ fishSelected: selected, fishOptions, panelOptions: fishOptions, panelCount: selected.length });
  },
  confirmFish() {
    const form = this.data.form;
    form.fishStr = this.data.fishSelected.join(',');
    this.setData({ form, showFishPanel: false });
  },
  removeFish(e) {
    const idx = e.currentTarget.dataset.index;
    const selected = this.data.fishSelected.slice();
    selected.splice(idx, 1);
    const form = this.data.form;
    form.fishStr = selected.join(',');
    const fishOptions = this.buildFishOptions(selected);
    this.setData({ fishSelected: selected, fishOptions, panelOptions: fishOptions, form });
  },
  // 从数据库加载「自己名下」的下拉选项（point_option 集合，dictType 区分 river_type/fish_type）
  // 前端只读：point_option 权限为「所有用户可读」；进入编辑时懒加载
  async initOptions() {
    try {
      const openid = await getOpenId();
      const db = wx.cloud.database();
      const res = await db.collection('point_option').where({ _openid: openid }).orderBy('sort', 'asc').limit(100).get();
      this.applyOptions(res.data);
    } catch (err) {
      console.error('读取下拉选项失败', err);
      this.applyOptions([]);
    }
  },
  applyOptions(list) {
    const waterTypeArr = [], fishArr = [];
    list.forEach(i => {
      // 兼容新旧数据：新结构 dictType；旧结构 category(waterType/fish)
      const type = i.dictType || (i.category === 'waterType' ? 'river_type' : i.category === 'fish' ? 'fish_type' : '');
      const label = i.label || i.value || '';
      const value = i.value || label;
      if (!label) return;
      if (type === 'river_type') waterTypeArr.push({ label, value });
      else if (type === 'fish_type') fishArr.push({ label, value });
    });
    // 名下无个人数据时使用默认兜底
    const water = waterTypeArr.length ? waterTypeArr : DEFAULT_WATER.map(v => ({ label: v, value: v }));
    const fish = fishArr.length ? fishArr : DEFAULT_FISH.map(v => ({ label: v, value: v }));
    // 基于最终 fish 列表构建面板选项（不能依赖 this.data.fishArr，setData 尚未生效）
    const fishOptions = fish.map(item => ({
      label: item.label,
      value: item.value,
      checked: this.data.fishSelected.indexOf(item.value) > -1
    }));
    // 字典加载完成后，回填当前表单河道类型的选中索引（编辑模式下保证 picker 定位正确）
    const wtIdx = this.data.form.waterType
      ? water.findIndex(i => i.value === this.data.form.waterType)
      : -1;
    this.setData({
      waterTypeArr: water,
      fishArr: fish,
      fishOptions,
      waterTypeIdx: wtIdx >= 0 ? wtIdx : -1
    });
  },
  // ---- 地图选点（编辑坐标）：与新增钓点一致，使用微信原生 wx.chooseLocation ----
  selectMapPoint() {
    if (typeof wx.chooseLocation !== 'function') {
      wx.showModal({
        title: '地图选点不可用',
        content: '当前微信版本不支持地图选点，请升级微信后重试。',
        showCancel: false,
        confirmText: '知道了'
      });
      return;
    }
    const { form } = this.data;
    const opts = {};
    // 已有坐标时以该点为中心打开；首次选点交给微信按当前定位打开
    if (form.latitude && form.longitude) {
      opts.latitude = Number(form.latitude);
      opts.longitude = Number(form.longitude);
    }
    wx.chooseLocation(Object.assign(opts, {
      success: (res) => {
        const lat = Number(res && res.latitude);
        const lng = Number(res && res.longitude);
        // 部分版本取消也走 success 且无有效坐标：静默忽略
        if (!isFinite(lat) || !isFinite(lng) || (!res.name && !res.address)) return;
        this.applyPickedLocation(res, lat, lng);
      },
      fail: (err) => {
        const msg = (err && err.errMsg) || '';
        // 用户取消不提示
        if (/cancel/i.test(msg)) return;
        // 权限类失败：与新增钓点/首页同一套引导
        if (/auth|authorize|deny|permission/i.test(msg)) {
          wx.showModal({
            title: '无法打开地图选点',
            content: '需要位置权限才能在地图选点，请前往设置开启位置权限。',
            confirmText: '去设置',
            cancelText: '取消',
            success: (r) => { if (r.confirm) wx.openSetting(); }
          });
          return;
        }
        wx.showModal({
          title: '地图选点暂不可用',
          content: '请检查网络后重试，稍后可再次点击「重新选点」。',
          showCancel: false,
          confirmText: '知道了'
        });
      }
    }));
  },
  // 回填选点结果：经纬度 + 地点名 + 详细地址；地址缺失时走逆地理，最终回退天气接口的区县名
  applyPickedLocation(res, lat, lng) {
    const form = this.data.form;
    form.latitude = lat;
    form.longitude = lng;
    form.placeName = res.name || '';
    form.address = res.address || '';
    this.setData({
      form,
      mapMarkers: [{ id: 0, latitude: lat, longitude: lng, width: 32, height: 32 }]
    });
    if (form.address) return;
    // 兜底 1：腾讯逆地理
    reverseGeocode(lat, lng).then(addr => {
      const f = this.data.form;
      if (addr && !f.address) {
        f.address = addr;
        this.setData({ form: f });
      } else if (!addr) {
        this.fillAddressFromWeather(lat, lng);
      }
    }).catch(() => this.fillAddressFromWeather(lat, lng));
  },
  // 兜底 2：天气接口返回的区县名（仅补地址文案，不覆盖该钓点已保存的天气快照）
  fillAddressFromWeather(lat, lng) {
    call('getWeather', { lat, lon: lng, type: 'now' })
      .then(res => {
        const w = res && res.weather;
        const f = this.data.form;
        if (w && w.place && !f.address) {
          f.address = w.place;
          this.setData({ form: f });
        }
      })
      .catch(() => {});
  },
  // ---- 实拍图片编辑 ----
  chooseEditImg() {
    wx.chooseMedia({
      count: 6 - this.data.tempImages.length,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: res => {
        const paths = res.tempFiles.map(i => i.tempFilePath);
        this.setData({ tempImages: [...this.data.tempImages, ...paths] });
      }
    })
  },
  removeEditImg(e) {
    const idx = e.currentTarget.dataset.index;
    const tempImages = this.data.tempImages.slice();
    tempImages.splice(idx, 1);
    this.setData({ tempImages });
  },
  previewEditImg(e) {
    const url = e.currentTarget.dataset.url;
    wx.previewImage({ current: url, urls: this.data.tempImages });
  },
  // 上传图片到云存储（已上传过的图片直接复用原始 fileID）
  async uploadImages() {
    const temp = this.data.tempImages;
    const uploadUrls = [];
    for (const path of temp) {
      if (path.indexOf('cloud://') === 0) {
        uploadUrls.push(path);
        continue;
      }
      // 详情接口展示的是临时 HTTPS 链接，保存时必须写回原始 fileID，
      // 否则临时链接会入库并在过期后失效，且 uploadFile 也不接受网络路径
      const originId = this._imgUrlToFileId && this._imgUrlToFileId[path];
      if (originId) {
        uploadUrls.push(originId);
        continue;
      }
      const suffix = path.split('.').pop();
      const cloudPath = `fishing_img/${Date.now()}_${Math.random()}.${suffix}`;
      const up = await wx.cloud.uploadFile({ cloudPath, filePath: path });
      uploadUrls.push(up.fileID);
    }
    return uploadUrls;
  },
  // 钓点分享：单条钓点临时分享（好友通过 share=1 可临时查看，不可编辑）
  onShareAppMessage() {
    const p = this.data.info;
    return {
      title: `钓点分享：${p ? p.name : '一个不错的钓点'}`,
      path: `/pages/detail/detail?id=${this.pointId}&share=1`
    }
  }
})
