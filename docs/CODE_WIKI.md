# Code Wiki — 钓点标点地图（wechat-fishman）

> 微信小程序云开发项目：面向钓友的钓点标点地图 + 团队共享 + 电子鱼护（渔获记录）+ 天气查询。
> 本文档由代码库分析生成，覆盖整体架构、模块职责、关键函数、数据模型、依赖关系与运行方式。

---

## 目录

1. [项目概述](#1-项目概述)
2. [技术栈与运行环境](#2-技术栈与运行环境)
3. [整体架构](#3-整体架构)
4. [目录结构](#4-目录结构)
5. [小程序端模块详解](#5-小程序端模块详解)
6. [云函数模块详解](#6-云函数模块详解)
7. [数据模型（云数据库集合）](#7-数据模型云数据库集合)
8. [登录与权限体系](#8-登录与权限体系)
9. [依赖关系](#9-依赖关系)
10. [运行与部署指南](#10-运行与部署指南)
11. [附录：编码约定与注意事项](#11-附录编码约定与注意事项)

---

## 1. 项目概述

**钓点标点地图** 是一款原生微信小程序（无第三方前端框架），基于**微信小程序云开发（CloudBase）**构建，无需自建服务器。核心能力：

| 能力 | 说明 | 主要承载页面 |
|------|------|--------------|
| 钓点标点 | 私有/团队钓点的增删改查、地图标注、图片、天气快照、作废归档 | index、mapPage、addPoint、detail |
| 团队协作 | 创建/加入团队、成员管理、公告、共享钓点、团队渔获汇总 | teamList、createTeam、teamDetail |
| 电子鱼护 | 渔获记录 CRUD、月度统计（出勤/放流率/周柱图/日历）、按钓点聚合 | fishLog、addCatch |
| 字典管理 | 鱼种、河道类型等个人选项字典（默认种子 + 自定义 + 拖拽排序） | dict、editDict |
| 天气服务 | 和风天气实况/24h 逐时/预警/钓鱼指数/紫外线 | getWeather 云函数 + index/detail |
| 个人中心 | 资料完善、统计、本地设置、离线草稿、诊断信息 | my、profile |

**设计要点**：游客可无登录浏览首页与地图；仅在新增标点、记录渔获等写操作时触发静默鉴权（不弹授权窗），符合微信审核要求。

---

## 2. 技术栈与运行环境

| 项 | 值 |
|----|----|
| 前端 | 微信小程序原生（JS + WXML + WXSS），基础库 `3.2.0`（private 配置为 `3.17.1`），无 npm 依赖 |
| 后端 | 微信云开发（CloudBase）云函数，`wx-server-sdk ~2.6.3`，Node 运行时 |
| AppID | `wx94171f60adb395c8`（见 [project.config.json](file:///Users/lip/微信小程序开发/wechat-fishman/project.config.json)） |
| 云环境 ID | `lip-d1gnihlmk7f339105`（见 [cloudbaserc.json](file:///Users/lip/微信小程序开发/wechat-fishman/cloudbaserc.json)；[app.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/app.js) 中 `ENV_ID` 留空 = 使用默认环境） |
| 外部服务① | 腾讯位置服务 WebService（逆地址解析，Key 硬编码于 [utils/geo.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/utils/geo.js)） |
| 外部服务② | 和风天气 API（Key/Host 存于云函数环境变量 `QWEATHER_KEY` / `QWEATHER_HOST`） |
| 开发工具 | 微信开发者工具（`compileType: miniprogram`，ES6/压缩/热重载已开启） |

---

## 3. 整体架构

```mermaid
flowchart LR
    subgraph MP["小程序端 miniprogram/"]
        PAGES["13 个页面<br/>index / mapPage / addPoint / detail ..."]
        UTILS["utils/ 统一层<br/>api.js · login.js · geo.js · draft.js · settings.js · weather.js"]
        APP["app.js<br/>wx.cloud.init + 登录预热"]
        PAGES --> UTILS
        APP --> UTILS
    end

    subgraph CF["云函数 cloudfunctions/（wx-server-sdk）"]
        LOGIN["loginService<br/>静默登录+建档"]
        USER["userService<br/>资料/统计/诊断"]
        DIAN["dianpointService<br/>钓点 CRUD/筛选"]
        TEAM["teamService<br/>团队管理"]
        FISH["fishLogService<br/>渔获记录/统计"]
        DICT["dictOperate<br/>字典选项"]
        WX["getOpenId<br/>身份探测"]
        WEATHER["getWeather<br/>和风天气代理"]
    end

    subgraph DB["云数据库集合"]
        T1[("user")]
        T2[("user_profile")]
        T3[("dianpoints")]
        T4[("team")]
        T5[("fish_records")]
        T6[("point_option")]
    end

    UTILS -->|"wx.cloud.callFunction"| CF
    LOGIN --> T1
    USER --> T2
    USER --> T5
    DIAN --> T3
    DIAN --> T4
    DIAN --> T2
    DIAN --> T5
    TEAM --> T4
    TEAM --> T3
    TEAM --> T2
    TEAM --> T5
    FISH --> T5
    DICT --> T6
    WEATHER -->|"HTTPS"| EXT["和风天气 API"]
    UTILS -->|"wx.request 逆地址解析"| LBS["腾讯位置服务"]
```

**架构特征**

- **前后端一体化仓库**：`miniprogramRoot` 与 `cloudfunctionRoot` 同仓库，开发者工具分别上传。
- **所有业务数据读写均走云函数**（不用前端直连数据库的权限模型），云函数内做身份校验与参数清洗。
- **统一响应契约**：云函数返回 `{ code, msg?, ...data }`，`code === 0` 为成功；[utils/api.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/utils/api.js) 的 `call()` 对非 0 统一抛出带 `code` 的 Error。
- **action 路由模式**：每个云函数是单入口多 action 的处理器（`event.action` switch 分发），避免函数数量爆炸。

---

## 4. 目录结构

```
wechat-fishman/
├── project.config.json          # 小程序项目配置（appid、编译选项）
├── project.private.config.json  # 本地私有配置（不入库的差异项）
├── cloudbaserc.json             # CloudBase CLI 配置（envId、AI agent）
├── uploadCloudFunction.sh       # quickstart 遗留部署脚本模板（未实际使用）
├── docs/
│   ├── 登录与数据权限方案.md     # 登录/权限设计文档
│   └── CODE_WIKI.md             # 本文档
├── miniprogram/                 # ====== 小程序端 ======
│   ├── app.js                   # 应用入口：云环境初始化 + 登录预热
│   ├── app.json                 # 页面注册、tabBar、定位权限声明
│   ├── app.wxss                 # 全局样式
│   ├── envList.js               # quickstart 遗留环境列表（空）
│   ├── sitemap.json
│   ├── images/                  # 图标与占位图资源
│   ├── components/
│   │   └── cloudTipModal/       # 云开发引导弹窗组件（quickstart 遗留）
│   ├── utils/                   # ★ 统一工具层（详见 §5.3）
│   │   ├── api.js               # 云函数调用封装 + 登录态 + 业务接口
│   │   ├── login.js             # 静默登录（openid 三级缓存）
│   │   ├── geo.js               # 腾讯位置服务逆地址解析
│   │   ├── weather.js           # 天气 icon→emoji、预警等级映射
│   │   ├── draft.js             # 离线草稿（storage）
│   │   └── settings.js          # 本地设置（通知/单位/鱼种偏好）
│   └── pages/                   # ★ 13 个页面（详见 §5.2）
├── cloudfunctions/              # ====== 云函数端 ======
│   ├── getOpenId/               # openid + 管理员探测
│   ├── loginService/            # 静默登录 + user 集合自动建档
│   ├── userService/             # 个人资料/统计/诊断
│   ├── dianpointService/        # 钓点全部读写（最复杂的云函数）
│   ├── teamService/             # 团队全部读写
│   ├── fishLogService/          # 渔获记录与统计
│   ├── dictOperate/             # 字典选项维护
│   └── getWeather/              # 和风天气聚合代理（无第三方依赖）
└── rules/                       # CloudBase AI 开发规则库（与业务无关）
```

---

## 5. 小程序端模块详解

### 5.1 应用入口 [app.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/app.js)

| 职责 | 说明 |
|------|------|
| 云环境初始化 | `wx.cloud.init`；`ENV_ID` 留空使用默认环境；低版本基础库弹窗提示 |
| 静默登录预热 | 启动即后台调用 `login.getOpenId()` 与 `api.getCachedUserProfile()`，不阻塞、不弹窗 |
| 全局状态 | `globalData`: `userLocation`（定位）、`openid`、`user`（loginService 建档记录）、`isNewUser`、`isAdmin`、`userProfile`（userService 资料）、`systemInfo` |

### 5.2 页面清单（[app.json](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/app.json)）

TabBar 三页：**首页**（index）/ **团队**（teamList）/ **我的**（my）。

| 页面 | 职责 | 关键方法与数据流 |
|------|------|------------------|
| **pages/index**（首页，1310 行，最复杂） | 钓点列表/地图双视图；分组（私有钓点、永不空军=已加入团队聚合）；筛选（收费/河道/鱼种/状态）、关键词搜索、分页；顶部天气卡片；处理团队邀请跳转参数 | `onLoad`：解析邀请参数、恢复筛选状态；`onShow`：初始化字典选项 → 定位 → `migratePrivate` 旧数据迁移 → 加载团队与 `groupCounts` 角标；`loadMapPoints`/`buildMapMarkers`：地图模式下调 `dianpointService.list({all:true})` 取前 100 条转 marker（作废钓点置灰）；下拉刷新、触底分页 |
| **pages/mapPage**（地图页） | 纯地图浏览，URL 参数决定数据范围：`mode=private/team/neverEmpty` + `teamId/teamIds` | `onLoad`：定位 + `dianpointService.list`；`markertap` → 跳转 detail |
| **pages/addPoint**（新增/编辑钓点） | 表单：名称、收费类型、河道类型（字典）、鱼种（字典多选）、水深/作钓时间/饵料/水位/风浪、图片上传、地图选点、实时天气快照；支持离线草稿 | `onLoad`：团队模式（`teamId`）判断、恢复草稿；`chooseLocation` 全屏地图选点（搜索/落标/回填经纬度）；`reverseGeocode` 回显地址；提交前 `api.ensureLogin()` → 必填校验 → 上传图片到云存储 → `dianpointService.save`；`onHide` 自动存草稿 |
| **pages/detail**（钓点详情，697 行） | 只读/编辑双模式；展示天气快照、距离、录入人；分享查看（`share=1` 临时只读）；作废/恢复；移动到团队；内联编辑复用 addPoint 字段逻辑 | `onLoad(id, share)` → `onShow` 调 `dianpointService.get`；编辑模式保存走 `dianpointService.save`（带 id）；操作栏按 `canEdit` 渲染 |
| **pages/teamList**（团队 tab） | 我的团队列表（创建+加入去重） | `onShow` → `teamService.getMyTeams`；跳转 createTeam / teamDetail |
| **pages/createTeam** | 创建团队 → 成功后提供分享邀请卡片 | `teamService.createTeam`；`onShareAppMessage` 携带 `teamId` |
| **pages/teamDetail**（257 行） | 团队详情：成员列表（昵称+头像回退）、公告编辑（仅创建人）、共享钓点卡片、团队渔获汇总（累计条数/放流/热门鱼种/最近 10 条） | `onShow` 并行调 `getTeamDetail` + `dianpointService.list(mode=team)` + `getTeamCatchSummary`；`removeMember`/`leaveTeam`/`dismissTeam` 二次确认；`onShareAppMessage` 生成加入邀请 |
| **pages/my**（我的 tab，470 行） | 用户卡片（头像/昵称/登录按钮）、三项统计（我的钓点/鱼护记录/活跃记录）、鱼情模型进度、云/本地同步开关、菜单（离线草稿、字典管理、诊断信息）、本地设置（通知/距离单位/鱼种偏好）、快速录入入口 | `onShow`：静默登录 → `api.getUserInfo`（聚合资料+统计+进度）→ `draft.refreshDraft` + `settings.loadSettings`；`handleLogin`：`wx.getUserProfile` 授权 → `persistLogin`（`userService.updateProfile`）；`toggleSyncMode` → `userService.updateSyncConfig`；诊断：`getDiagnosisInfo` + 粘贴分析 |
| **pages/profile**（个人资料） | 完善/修改昵称、头像（微信头像选择或相册）、备注 | 加载 `userService.getUserInfo`；`resolveAvatarUrl` 将 `cloud://` fileID 转临时 URL；保存时 `isTempFile` 判断 → `uploadAvatar` 上传云存储 → `userService.updateProfile` |
| **pages/fishLog**（电子鱼护，391 行） | 月度看板：总条数/出勤天数/放流率 + 6 周柱图 + 签到日历；按钓点聚合排行；记录列表（全部/本周/本月 × 保留/放流筛选）+ 分页；快速录入浮层 | `refreshAll` 并行 `getFishSummary(month)` + `getFishPointStats(month)` + `listFishCatches`；`buildCalendarCells` 本地构建日历；`onMonthShift` 切月；`onRecordDelete` → `removeFishCatch`；快捷录入 → `quickAddFishCatch` |
| **pages/addCatch**（记录渔获，298 行） | 表单：鱼种（字典选择）、数量、长度（步进器）、饵料（面板）、处理方式（保留/放流）、定位（当前定位/地图选点/我的钓点收藏）、备注；支持草稿 | `onLoad(options)`：可携带 `pointId/pointName` 预关联钓点；`fetchCurrentLocation` + `reverseGeocode`；提交 `saveFishCatch(payload)`；`onUnload` 存草稿 |
| **pages/dict**（字典管理） | 两个分类（fish_type 鱼种 / river_type 河道类型）的列表维护：拖拽排序、编辑、删除（默认项保护） | `onLoad(dictType)`；`sortBatch` 拖拽结束批量提交 `dictOperate.sortBatch`；非管理员只读 |
| **pages/dict/editDict** | 字典项新增/编辑表单（label 展示名 / value 存储值 / sort 排序号） | 提交 `dictOperate.add` / `dictOperate.update` |

### 5.3 工具层 utils/

| 模块 | 导出 | 职责与关键实现 |
|------|------|----------------|
| **[api.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/utils/api.js)** | `call, getOpenId, getAdminInfo, getCachedSystemInfo, getUserInfo, getUserStats, updateProfile, updateSyncConfig, getModelProgress, getDiagnosisInfo, resolveAvatarUrl, isTempFile, uploadAvatar, getCachedUserProfile, isLoggedIn, ensureLogin, listFishCatches, getFishSummary, getFishPointStats, saveFishCatch, removeFishCatch, quickAddFishCatch` | 前端**唯一**的云函数调用入口。① `call(name, data)`：统一契约校验，`code!==0` 抛 `Error{code}`；② `getOpenId`：globalData 缓存 → `getOpenId` 云函数，兼容未返回 `isAdmin` 的旧版（默认 true）；③ **登录态以“是否完善昵称”为准**：`isLoggedIn` 读 `globalData.userProfile.nickName`，未缓存则 `getCachedUserProfile()`（`userService.getUserInfo` 会自动创建 user_profile）；`ensureLogin()` 未登录时弹窗引导去 profile 页；④ 头像链路：`isTempFile` 识别微信临时路径 → `uploadAvatar` 按规则 `avatars/{openid尾号}-{ts}.jpg` 上传云存储 → `resolveAvatarUrl` 把 fileID 转 24h 临时 URL |
| **[login.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/utils/login.js)** | `getOpenId, ensureLogin, getCachedUser, logout, OPENID_STORAGE_KEY` | **静默鉴权**核心（与 api.js 的 ensureLogin 语义不同——这里只保证拿到 openid）。三级读取：`globalData` → `wx.storage('fishman_openid')` → `loginService(action=login)`；用 `fetching` 在途锁做并发去重；登录同时缓存 `user`/`isNewUser` 到 globalData |
| **[geo.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/utils/geo.js)** | `QQ_MAP_KEY, reverseGeocode(lat, lng)` | 腾讯位置服务 `/ws/geocoder/v1` 逆地址解析；**永不 reject**（失败 resolve `''`，展示层静默降级）；优先取 `formatted_addresses.recommend` 简略地址 |
| **[weather.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/utils/weather.js)** | `weatherEmoji(code), warnLevelText(color)` | 和风天气 icon code → emoji 映射表；预警颜色 → 中文等级。纯前端展示辅助 |
| **[draft.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/utils/draft.js)** | `saveDraft, getDraft, clearDraft, hasDrafts, listDrafts, clearAllDrafts` | 离线草稿：storage key `fishman_drafts`，按 type（`addPoint`/`addCatch`）存 `{...data, updateTime}`；驱动「我的-离线草稿」小红点与恢复/清空 |
| **[settings.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/utils/settings.js)** | `DEFAULT_SETTINGS, getSettings, updateSettings, formatDistance` | 本地设置（storage key `fishman_settings`）：`notify` 通知开关、`distanceUnit`（km/m）、`fishPref` 鱼种偏好；`formatDistance(km)` 按单位格式化（km 模式下 <1km 自动显示米） |

### 5.4 组件

- **components/cloudTipModal**：quickstart 遗留的云开发引导弹窗（`showTipProps` 属性 + 关闭事件），未参与核心业务。
- 无其他自定义组件；页面间复用通过 `app.wxss` 全局样式与 utils 层实现。

---

## 6. 云函数模块详解

所有云函数共享同一套骨架：`cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })` → `exports.main` 中 `switch(event.action)` 分发 → try/catch 捕获后返回 `{code:-1, msg}`（**绝不裸抛**）。身份来自 `cloud.getWXContext().OPENID`（微信侧注入，不可伪造）。

### 6.1 [getOpenId](file:///Users/lip/微信小程序开发/wechat-fishman/cloudfunctions/getOpenId/index.js)

最小函数。返回 `{ openid, isAdmin }`。`ADMIN_OPENIDS` 白名单为空 = 人人管理员（保持“人人可维护”现状）。前端在 `api.getOpenId()` 中缓存两个值。

### 6.2 [loginService](file:///Users/lip/微信小程序开发/wechat-fishman/cloudfunctions/loginService/index.js) — 静默登录

| action | 逻辑 |
|--------|------|
| `login`（默认） | 以 **openid 作为 `user` 集合 `_id` 主键** `doc(OPENID).get()`：不存在则自动建档（nickName/avatarUrl 留空，标记 `isNewUser`）；存在则仅刷新 `lastLoginTime`。返回 `{openid, isNewUser, user:{nickName, avatarUrl}}` |
| `getUser` | 读取 user 记录，不存在返回 `{user: null}`（前端兜底） |

> 注意：`user` 集合（loginService 建档）与 `user_profile` 集合（userService 资料中心）**是两个集合**，前者是登录存根，后者是业务资料。当前前端登录态判断实际以 `user_profile.nickName` 为准。

### 6.3 [userService](file:///Users/lip/微信小程序开发/wechat-fishman/cloudfunctions/userService/index.js) — 个人中心

| action | 逻辑 |
|--------|------|
| `getUserInfo` | **聚合接口**：`Promise.all` 并行取 profile + stats + modelProgress，一次返回资料、统计、进度、`isAdmin`、`syncMode`。「我的」页 onShow 的主数据源 |
| `getStats` | 分别 count 三集合（异常各自吞掉返回 0）：`dianpoints`（`_openid=me` 且 `teamId=''`）→ myPoints；`fish_records` → fishRecords；`active_records`（预留集合）→ activeRecords |
| `getProfile` / `updateProfile` | 读取/更新 `user_profile`（nickName≤50、avatarUrl≤500、remark≤50）；`getOrCreateProfile` 惰性建档（默认 `syncMode:'cloud'`） |
| `updateSyncConfig` | `mode` 仅允许 `cloud` / `local` |
| `getModelProgress` | 读 `user_profile.modelProgress`（0-100 clamp），预留计算型扩展 |
| `getDiagnosisInfo` | 拼接诊断信息：环境、openid 尾 6 位、客户端系统信息（前端 `getCachedSystemInfo()` 传入）、云状态。供「我的-诊断」展示 |

### 6.4 [dianpointService](file:///Users/lip/微信小程序开发/wechat-fishman/cloudfunctions/dianpointService/index.js) — 钓点核心（513 行）

**权限模型**（贯穿所有 action）：私有钓点 = `_openid === OPENID` 且 `teamId === ''`；团队钓点 = `team.memberOpenids` 包含 OPENID。归属 `teamId` 服务端裁剪，**不可通过编辑篡改**。

| action | 逻辑要点 |
|--------|----------|
| `list` | 四种数据范围：`private`（默认）/ `team`（单团队，校验成员）/ `teamAll` 与 `neverEmpty`（多团队聚合，按 `teamIds`）/ 地图页 `all:true` 一次取前 100 条。组合筛选（feeType/waterType/fish 数组包含/status）为 AND；关键词对 name/remark 做 **`escapeRegExp` 转义后的不敏感正则**；分页（pageSize≤100）+ `hiddenInvalidCount`（被默认过滤隐藏的作废数）；补充团队名、补全历史记录缺失的 `creatorName`、标记 `recentCatch`（近 7 天 `fish_records.pointId` 命中，失败静默降级） |
| `groupCounts` | 首页分组角标：privateCount（私有）+ neverEmptyCount（我加入的全部团队钓点聚合，团队上限 100） |
| `get` | 详情；`share=1` 允许分享卡片临时只读查看；返回 `canEdit` 供前端渲染操作栏 |
| `save` | 新增/编辑二合一。**新增前校验登录**（`getNickName` 有昵称才算登录）；必填（name/feeType/经纬度）；枚举校验（status∈{正常,作废}、waterLevel∈{平水,涨水,落水}、windWave 四档、depth 0.1-30、fishTime≤20、bait≤50、fishCaught 数组≤20）；编辑时服务端**二次校验权限**且 `teamId` 以库中原值为准；天气快照经 `cleanWeather` 白名单清洗（WEATHER_KEYS 11 字段 + fishing 两字段，字符串截断 50）后写入 |
| `remove` / `removeMany` | 删除/批量删除，逐条复用权限校验；批量返回 `{removed, failed}` |
| `updateStatus` | 作废/恢复（仅改 status） |
| `moveToTeam` | 仅**私有**钓点可移入本人所在团队 |
| `migratePrivate` | 旧集合 `fishing_point` → `dianpoints` 幂等迁移（_id 相同跳过），迁移后删源记录。首页 onShow 自动触发 |
| `repairOpenid` | 修复历史数据缺失 `_openid`（按 `createOpenid` 补齐，幂等）。云函数端 `add` 不会自动注入 `_openid`，新增时必须手动写入 |

### 6.5 [teamService](file:///Users/lip/微信小程序开发/wechat-fishman/cloudfunctions/teamService/index.js) — 团队

| action | 逻辑要点 |
|--------|----------|
| `createTeam` | 需已完善昵称（`checkLoggedIn`）；名称≤20；`memberOpenids:[创建者]` |
| `getMyTeams` | 创建的 ∪ 加入的（双查询按 _id 去重），返回 memberCount/isCreator |
| `getTeamDetail` | 仅成员可看；批量补全成员昵称/头像（user_profile，上限 100）；含 announcement、pointCount |
| `joinTeam` | 通过分享卡片加入；`_.push` 自动去重语义（先查重，已加入返回 `alreadyJoined`） |
| `removeMember` / `leaveTeam` | 读-过滤-写回精确移除（不用 SDK pull 指令，规避版本差异）；创建人不可被移除/不可退出 |
| `dismissTeam` | 仅创建人；**级联删除**团队下全部钓点（循环删除规避批量限制）后删团队 |
| `updateAnnouncement` | 仅创建人，≤200 字，允许清空 |
| `getTeamCatchSummary` | 团队渔获汇总：团队全部钓点 id → `fish_records.pointId ∈ ids` 聚合出 totalCount/releaseCount/topSpecies(Top8)/recentList(最近 10 条，补全记录人昵称) |

### 6.6 [fishLogService](file:///Users/lip/微信小程序开发/wechat-fishman/cloudfunctions/fishLogService/index.js) — 电子鱼护

集合 `fish_records`，仅可访问 `_openid === OPENID` 的私有记录。

| action | 逻辑要点 |
|--------|----------|
| `list` | 范围 `all` / `week`（当前自然周，周一起算）/ `month`（YYYY-MM）；放流筛选 `released`/`kept`；分页；返回值**日期统一序列化为毫秒时间戳**（`caughtAtMs` 等）便于前端直接 new Date |
| `summary` | 月度统计：总条数、出勤天数（按日期去重）、放流率、6 周柱图（`weekNoOfMonth` = ceil(日/7)，周口径与周区间 `buildWeekRanges` 以周一为周首、与月份区间相交裁剪） |
| `pointStats` | 按钓点聚合：pointId 分组（无关联归 `__no_point__` 且被过滤），返回 totalCount/releaseCount/recordCount/坐标，按总量倒序 |
| `save` | 新增/编辑。需登录；clamp 工具函数兜底数字边界（count 1-9999、weight/lengthCm 0-9999、location 经纬度合法域）；`caughtAt` 默认现在；冗余存储 `weekNo` |
| `remove` | 仅本人 |
| `quickAdd` | 快速录入：仅鱼种+数量，备注固定“快速记录”，时间=现在，默认保留 |

### 6.7 [dictOperate](file:///Users/lip/微信小程序开发/wechat-fishman/cloudfunctions/dictOperate/index.js) — 字典选项

集合 `point_option`，**每用户独立**（`_openid` 隔离，不共享）。

| action | 逻辑要点 |
|--------|----------|
| `list` | 按 `dictType` 升序返回本人选项；**首次访问自动播种** `SEED`：fish_type 14 种鱼、river_type 6 类水域（value=label 中文直存，保证存量钓点数据兼容）；兼容旧数据补标 `isDefault`（默认项不可改/删） |
| `add` / `update` / `delete` | 同分类下 value 唯一；只能操作本人记录；`isDefault=true` 的种子项禁止修改/删除 |
| `sortBatch` | movable-view 拖拽排序后整组提交，只重写 sort（0..n-1）；校验 ids 全部归属本人 |

### 6.8 [getWeather](file:///Users/lip/微信小程序开发/wechat-fishman/cloudfunctions/getWeather/index.js) — 天气代理

- **无第三方依赖**：Node 内置 `https` + `zlib`（自动解压 gzip），10s 超时。
- **密钥安全**：`QWEATHER_KEY` / `QWEATHER_HOST` 只存云函数环境变量；配置了 HOST 用新认证（`X-QW-Api-Key` 请求头），未配置走旧域名 `devapi.qweather.com` + query key。
- `type=now` 时 **5 路并行**请求：实况（`/weather/v1/current`）、24h 逐时（prob 降水概率 0-100）、灾害预警（清洗最多 3 条，severity→中文）、生活指数（type=4 钓鱼、5 紫外线）、GeoAPI 区县反查（place）。
- 风向 compass 英文代码 → 中文映射；401/403 错误给出可操作的排查提示文案。
- 任何异常返回 `{code!==0, msg}`，不抛出。

---

## 7. 数据模型（云数据库集合）

> 均为 NoSQL 文档集合。除 `active_records` 为预留外，其余均由云函数写入；**所有写操作仅走云函数**，不依赖前端数据库权限。

### 7.1 `user` — 登录存根（loginService 维护）

| 字段 | 说明 |
|------|------|
| `_id` | **= OPENID**（主键即身份） |
| nickName / avatarUrl | 登录建档时留空（实际资料在 user_profile） |
| createTime / updateTime / lastLoginTime | serverDate |

### 7.2 `user_profile` — 用户资料（userService / teamService / dianpointService 读取）

| 字段 | 说明 |
|------|------|
| `_openid` | 归属用户 |
| nickName | **全局登录判定依据**（空 = 未登录） |
| avatarUrl | 云存储 fileID 或网络 URL（≤500） |
| remark | 备注（≤50） |
| modelProgress | 鱼情模型进度 0-100（预留） |
| syncMode | `'cloud'` / `'local'` 同步模式 |
| createTime / updateTime | |

### 7.3 `dianpoints` — 钓点（核心集合）

| 字段 | 说明 |
|------|------|
| `_openid` | 创建者（私有查询依据；云函数 add 不自动注入，**必须手动写**） |
| `teamId` | `''`=私有；否则为团队 id（归属不可被编辑篡改） |
| createOpenid / creatorName | 创建者 openid / 昵称快照（历史数据可由云函数按 openid 补全） |
| name / feeType / waterType | 名称 / 收费类型 / 河道类型（中文直存，与字典 value 一致） |
| fish[] / fishCaught[] | 目标鱼种 / 钓获鱼种（≤20） |
| depth / fishTime / bait / waterLevel / windWave / park / remark | 水深(0.1-30m) / 作钓时间(≤20) / 饵料(≤50) / 水位枚举 / 风浪枚举 / 停车场 / 备注 |
| longitude / latitude | 坐标（必填） |
| images[] | 云存储 fileID 列表 |
| status | `'正常'` / `'作废'`（查询时兼容无 status 的历史数据视为正常） |
| weather | 天气快照（白名单清洗：place/icon/text/temp/feelsLike/windDir/windScale/windSpeed/humidity/pressure/vis/updateTime + fishing{category,text}） |
| createTime / updateTime | |

### 7.4 `team` — 团队

| 字段 | 说明 |
|------|------|
| teamName | ≤20 字 |
| creatorOpenid | 创建人（唯一特权持有者） |
| memberOpenids[] | 成员列表（含创建人；加入时查重 push） |
| announcement / announcementUpdateTime | 公告（≤200，仅创建人可改） |
| createTime | |

### 7.5 `fish_records` — 渔获记录（电子鱼护）

| 字段 | 说明 |
|------|------|
| `_openid` / createOpenid | 归属（仅本人可见） |
| fishName / count / weight / lengthCm | 鱼种(≤20) / 数量(1-9999) / 重量 kg / 长度 cm（后两者可空） |
| bait / remark | 饵料(≤50) / 备注(≤200) |
| isReleased | true=放流 / false=保留 |
| caughtAt | 钓获时间（Date，统计主轴） |
| weekNo | 冗余“当月第几周”（1-6，ceil(日/7)） |
| pointId / pointName / location | 关联钓点（名称快照）+ 可选坐标；`dianpoints.recentCatch` 与团队汇总均靠 `pointId` 关联 |
| createTime / updateTime | |

### 7.6 `point_option` — 个人字典

| 字段 | 说明 |
|------|------|
| dictType | `fish_type` / `river_type` |
| label / value | 展示名 / 存储值（种子两者相同，中文直存） |
| sort | 排序号（sortBatch 重写 0..n-1） |
| isDefault | 种子项标记（禁改禁删） |
| `_openid` | 归属（每人独立不共享） |

### 7.7 `subscriptions` — 订阅消息记录（notifyService 维护）

| 字段 | 说明 |
|------|------|
| `_openid` | 订阅人（消息推送的 `touser`） |
| `scene` | `'tripStart'` 行程开始提醒 / `'teamPoint'` 团队新钓点通知（云函数白名单校验） |
| `targetId` | 订阅对象：行程 `_id` 或团队 `_id`（≤64） |
| createTime / updateTime | serverDate |

- **一次性订阅**：消息发送成功后由 `consumeSubscription` 删除该记录，与微信侧授权次数语义一致。
- **幂等**：同 `_openid + scene + targetId` 已存在则只刷新 `updateTime`（视为再次授权）。
- 建议索引：`scene + targetId`、`_openid + scene + targetId`、`updateTime`。
- 模板 ID 未配置时**无任何写入**（安全降级，见 `miniprogram/config/subscribe.js`）。

### 7.8 其他

- `active_records`：userService.getStats 预留统计，尚无写入方。
- `fishing_point`：旧集合，`dianpointService.migratePrivate` 迁移后删除源记录。

---

## 8. 登录与权限体系

详细设计见 [docs/登录与数据权限方案.md](file:///Users/lip/微信小程序开发/wechat-fishman/docs/登录与数据权限方案.md)。

```
启动（app.js onLaunch）
  ├─ 预热① login.getOpenId()          → loginService.login → user 集合自动建档（静默）
  └─ 预热② api.getCachedUserProfile() → userService.getUserInfo → user_profile 惰性建档
      （二者均不弹窗、不阻塞；游客可浏览首页/地图）

写操作触发点（新增标点 / 记录渔获 / 创建团队 / 「我的」页）
  ├─ 前端闸门  api.ensureLogin()   —— 语义：是否完善昵称；未完善弹窗引导去 profile 页
  ├─ 前端闸门  login.ensureLogin() —— 语义：确保拿到 openid（静默，仅返回 Promise）
  └─ 服务端闸门 checkLoggedIn / getNickName —— 严谨实现：以 user_profile.nickName 非空为准
```

**两级“登录”语义辨析**（阅读代码时易混淆）：

- `utils/login.js` 的 `ensureLogin` = **静默拿到 openid**（身份存在性）。
- `utils/api.js` 的 `ensureLogin` = **完善昵称资料**（业务登录态，弹窗引导）。
- 云函数侧只认 `user_profile.nickName`（`checkLoggedIn`），前端状态仅供参考——服务端始终二次校验。

**数据权限矩阵**

| 资源 | 读 | 写 |
|------|----|----|
| 私有钓点 | 本人（+分享卡片 `share=1` 临时只读） | 本人 |
| 团队钓点 | 团队成员 | 团队成员 |
| 渔获记录 | 仅本人 | 仅本人（需登录） |
| 团队 | 成员可读详情 | 创建人：移除成员/公告/解散；成员：退出 |
| 字典 | 仅本人 | 仅本人（种子项只读） |
| 管理员 | `ADMIN_OPENIDS` 白名单（空=人人管理员），仅影响字典页只读态 | — |

---

## 9. 依赖关系

### 9.1 页面 → utils → 云函数 调用矩阵

| 页面 | 依赖 utils | 调用的云函数 action |
|------|-----------|---------------------|
| app.js | login, api | loginService.login、userService.getUserInfo（预热） |
| index | api, login, geo, weather, settings, draft | dianpointService.list/groupCounts/save/migratePrivate、teamService.getMyTeams、getWeather |
| mapPage | api, login | dianpointService.list |
| addPoint | api, login, geo, draft, settings | dianpointService.save、getWeather、dictOperate.list（鱼种/河道选项） |
| detail | api, login, geo, weather | dianpointService.get/save/updateStatus/remove/moveToTeam |
| dict / editDict | api | dictOperate.list/add/update/delete/sortBatch |
| teamList / createTeam | api, login | teamService.getMyTeams/createTeam |
| teamDetail | api, login | teamService.getTeamDetail/getTeamCatchSummary/removeMember/leaveTeam/dismissTeam/updateAnnouncement、dianpointService.list(mode=team) |
| my | api, login, draft, settings | userService.getUserInfo/updateProfile/updateSyncConfig/getDiagnosisInfo、fishLogService.quickAdd |
| profile | api | userService.getUserInfo/updateProfile + 云存储 uploadFile/getTempFileURL |
| fishLog | api, login, settings | fishLogService.list/summary/pointStats/remove |
| addCatch | api, login, geo, draft | fishLogService.save、dictOperate.list（鱼种） |

### 9.2 云函数 → 集合 依赖

| 云函数 | user | user_profile | dianpoints | team | fish_records | point_option | 外部 API |
|--------|:----:|:------------:|:----------:|:----:|:------------:|:------------:|----------|
| loginService | ✏️ | — | — | — | — | — | — |
| userService | — | ✏️ | 👁 | — | 👁 | — | — |
| dianpointService | — | 👁 | ✏️ | 👁 | 👁 | — | — |
| teamService | — | 👁 | ✏️ | ✏️ | 👁 | — | — |
| fishLogService | — | 👁 | — | — | ✏️ | — | — |
| dictOperate | — | — | — | — | — | ✏️ | — |
| getWeather | — | — | — | — | — | — | 和风天气 |
| getOpenId | — | — | — | — | — | — | — |

（✏️ 写 / 👁 读）

### 9.3 外部依赖

| 依赖 | 用途 | 密钥位置 | 风险点 |
|------|------|----------|--------|
| wx-server-sdk ~2.6.3 | 全部云函数 | — | 各函数独立 package.json，部署时需“云端安装依赖” |
| 和风天气 API v1 | 实况/逐时/预警/指数/区县 | 云函数环境变量 `QWEATHER_KEY`/`QWEATHER_HOST` | 未配置直接返回错误；2024 年后注册的 Key 必须配 HOST |
| 腾讯位置服务 WebService | 逆地址解析（展示用） | **硬编码**于 [utils/geo.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/utils/geo.js)（`QQ_MAP_KEY`） | 前端可见，需在小程序后台绑定域名白名单 `apis.map.qq.com`（项目已设 `urlCheck:false` 绕过校验） |
| `requiredPrivateInfos` | `getLocation` / `chooseLocation` | — | app.json 已声明 + `scope.userLocation` 用途说明 |

---

## 10. 运行与部署指南

### 10.1 本地开发

1. **导入项目**：微信开发者工具 → 导入本目录（appid 已配置于 project.config.json）。
2. **开通云开发**：工具顶部「云开发」按钮开通，确认环境 ID（当前 `lip-d1gnihlmk7f339105`；多环境时在 [app.js](file:///Users/lip/微信小程序开发/wechat-fishman/miniprogram/app.js) 的 `ENV_ID` 填写，未开通时云函数调用报 `-601034`）。
3. **创建数据库集合**（云开发控制台 → 数据库）：`user`、`user_profile`、`dianpoints`、`team`、`fish_records`、`point_option`、`trips`、`subscriptions`（可选预留 `active_records`）。集合权限保持默认（仅创建者可读写即可，实际读写均走云函数不受此限制）；`subscriptions` 另需建 `scene + targetId` 组合索引。
4. **部署云函数**：对 `cloudfunctions/` 下 8 个目录逐一右键「上传并部署：云端安装依赖」。或使用 CLI：
   ```bash
   # 需先 tcb login；envId 见 cloudbaserc.json
   for fn in getOpenId loginService userService dianpointService teamService fishLogService dictOperate getWeather; do
     tcb fn deploy $fn --env lip-d1gnihlmk7f339105 --dir cloudfunctions/$fn --remote-npm-install --force
   done
   ```
5. **配置 getWeather 环境变量**（云开发控制台 → 云函数 → getWeather → 配置）：
   - `QWEATHER_KEY`：和风天气 API Key（必填）
   - `QWEATHER_HOST`：独立 API Host（2024 年后注册的账号必填，见和风控制台 → 设置）
6. **编译预览**：工具内编译；定位权限在首次调用时弹出（app.json 已声明用途）。

### 10.2 常用入口与数据初始化

- 字典无需预置：`dictOperate.list` 首次访问自动播种默认鱼种/河道。
- 旧数据迁移：首页 onShow 自动调用 `dianpointService.migratePrivate`（幂等）。
- 历史脏数据修复：可手动调用 `dianpointService.repairOpenid` 补齐 `_openid`。

### 10.3 发布

- 工具右上「上传」→ 小程序后台提交审核（版本号/备注自拟）。
- `.env.local`（`AI_DEFAULT_AGENT`/`ENV_ID`）与 `cloudbaserc.json` 的 ai 段仅服务于 CloudBase AI 辅助工具链，与业务运行无关。

---

## 11. 附录：编码约定与注意事项

1. **统一响应契约**：云函数必须返回 `{code, ...}`（0 成功），失败附 `msg`；前端 `api.call` 统一抛错。新增 action 请沿用骨架（switch + try/catch + `console.error` 带上下文）。
2. **服务端永远二次校验**：身份来自 `getWXContext().OPENID`（不可伪造）；私有=openid 比对，团队=memberOpenids 包含；编辑不得篡改 `teamId` 归属。
3. **手动写入 `_openid`**：云函数端 `collection.add` 不会自动注入 `_openid`，所有新增必须显式写入（见 dianpointService.save 注释），否则私有查询查不到（历史坑，已有 `repairOpenid` 修复工具）。
4. **参数清洗**：字符串一律 trim + 截断；枚举走白名单常量（`STATUS_OPTIONS` 等）；数字用 clamp；正则关键词先 `escapeRegExp`。
5. **防泄露**：和风 Key/Host 只放云函数环境变量，严禁写入前端或仓库；腾讯地图 Key 为前端 Key 属预期内。
6. **getApp() 时序**：app.js onLaunch 会 require utils 模块，此时 `getApp()` 可能未就绪——utils 内一律在使用处实时调用 `getAppInstance()`，禁止模块顶层缓存。
7. **中文直存**：字典 value、钓点的 waterType/fish 等均直接存中文（value=label），保证存量数据与筛选/回显兼容；改字典不会级联改历史钓点数据。
8. **静默降级**：非关键增强（逆地址解析、天气、recentCatch 标记、统计补全）失败一律 resolve 空值/吞异常，绝不阻塞主流程。
9. **quickstart 遗留物**：`components/cloudTipModal`、`envList.js`、`uploadCloudFunction.sh`、部分 images（env-select.png 等）为模板遗留，未参与业务，可安全忽略。
10. **命名提示**：`dianpoints`（点=点标）、`dianpointService` 为历史命名，指“钓点标点”；`fish_records` 为渔获；`user` 与 `user_profile` 分工见 §7。
