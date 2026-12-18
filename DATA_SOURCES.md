# DATA_SOURCES.md — 数据源合规台账

> 维护约定：任何新增数据源接入前，先在本表登记（官方 URL / 许可证或条款 / 密钥要求 / 归因文案）再写代码；归因文案指 UI credit 区实际展示的字符串（`ge-credit-extra` 或 Cesium credit）。
> 各源保留原核实日期；核实日期表示该源当时的接入依据，不代表重新审计全部许可。当前实现与可复现校验入口以 [AGENTS.md](AGENTS.md) 和项目脚本为准。
> 主版本地球底图的中国要素由阿里云 DataV GeoAtlas 官方行政区划口径重建，其余国家维持 Natural Earth 110m；逐源证据见 [MAP-COMPLIANCE-NOTES.md](MAP-COMPLIANCE-NOTES.md)。
> 数据源许可边界与待人工核实事项见 [LICENSE-NOTES.md](LICENSE-NOTES.md)。

## 中国全境与历史事件（2026-12-15 核实）

所有新增数据均为构建期获取的版本化资料，访问页面不需要向这些服务发送请求或申请密钥。城市代表点用于检索、聚焦与气象网格查询，不能代表行政区域平均值或精确边界。

| 来源 | 权利说明与展示归因 | 用途 |
|---|---|---|
| [cn-division 2026.0.1](https://github.com/kk-418/cn-division/tree/88f2021ea21769bdb95d93699d8a625fcd9165ef) / [国家地名信息库](https://dmfw.mca.gov.cn/) | cn-division 项目 MIT，保留许可证。行政区划名称和代码按目录版本记录 | 内地省级、地级及省直辖单位，合并直辖市分组 |
| [GeoNames](https://www.geonames.org/) · [数据说明](https://download.geonames.org/export/dump/readme.txt) | © GeoNames · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · 挑选、核对、舍入代表点 | WGS84 地名点与别名，行政层级按本项目名录 |
| [Wikidata](https://www.wikidata.org/wiki/Q34800) · [新疆政府公告](https://www.xinjiang.gov.cn/xinjiang/tzgg/202604/3691350b13064945947d8f78933ccb3e.shtml) | [CC0](https://www.wikidata.org/wiki/Wikidata:Licensing) 结构化数据，P625 坐标转十进制度，保留 Q 编号 | GeoNames 缺少明确对应点的新疆新设市等，核对政府驻地 |
| [香港民政事务](https://www.gov.hk/sc/about/abouthk/factsheets/docs/district-governance.pdf) · [澳门统计暨普查局](https://www.dsec.gov.mo/) · [地区县市名录](https://link.motc.gov.tw/mainData/projectIndex) | 地名事实核对，仅列名称与来源 | 香港各区、澳门地理分区、台湾地区县市，不引入新边界 |
| [Open-Meteo Historical Weather API](https://open-meteo.com/en/docs/historical-weather-api) | [CC BY 4.0](https://open-meteo.com/en/terms)，免费端点限非商业用途。显示 Open-Meteo · ERA5 / ECMWF IFS，注明加工和网格坐标 | 分开请求 ERA5 再分析及 IFS 模型资料，裁取、对齐到 UTC 逐小时。两者经同一服务分发，均非站点实测 |
| [日本气象厅 RSMC Tokyo](https://www.jma.go.jp/jma/jma-eng/jma-center/rsmc-hp-pub-eg/besttrack.html) | [Public Data License 1.0](https://www.jma.go.jp/jma/en/copyright.html)，显示 JMA · RSMC Tokyo，注明裁切与单位换算 | 最佳路径 2411、1919，保留原始定点时间与中心气压 |
| [应急管理部](https://www.mem.gov.cn/xw/bndt/202201/t20220121_407135.shtml) · [北京市政府](https://www.beijing.gov.cn/fuwu/bmfw/sy/jrts/202306/t20230623_3143448.html) · [中国气象局](https://www.cma.gov.cn/zfxxgk/gknr/qxbg/202503/W020250302606211127018.pdf) · [国资委时间记录](https://wap.sasac.gov.cn/n2588020/n2877938/n2879597/n30275940/c31624590/content.html) · [日本气象厅](https://www.data.jma.go.jp/stats/data/bosai/report/2019/20191012/20191012.html) | 对照公开记录中的时间和数值，列明机构及原文链接，未转载报告、图片及地图 | 定位历史关键时刻，单列站点记录和事件事实 |
| [NOAA NCEI · ETOPO1](https://doi.org/10.7289/V5C8276M) · [2009 原始数据](https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO1/data/ice_surface/grid_registered/binary/) | Amante & Eakins (2009)，[NOAA 公有领域说明](https://www.ncei.noaa.gov/sites/default/files/2023-01/Frequently%20Asked%20Questions.pdf)，免密钥。界面署名 NOAA · ETOPO1 | 2026-12-16 核实。地形高程与水深降采样后着色，仅作地理参照，沿用原有海岸和边界几何，不参与风险计算 |
| [uPlot 1.6.32](https://github.com/leeoniya/uPlot/tree/1.6.32) | MIT，随代码保留许可 | 本地历史时序图，预览版内联 |

## 一、展台核心（天气 / 汇率）

| 数据源 | 官方 URL | 许可证 / 条款 | 免密钥 | 需注册 | 用途 | 归因文案 | 核实日期 |
|---|---|---|---|---|---|---|---|
| Open-Meteo Forecast API | https://open-meteo.com/ | https://open-meteo.com/en/license （CC BY 4.0，非商用/商用均免费需署名） | 是 | 否（高频商用需注册拿 key，本项目未用） | 八城展签实时天气（`/api/weather`，本地代理与 Supabase Edge Function 共用 core） | 展签页脚 "天气 Open-Meteo（CC BY 4.0）"（屏显为全角括号，逐字符照抄） | 2026-10-04 |
| ExchangeRate-API（open 端点） | https://www.exchangerate-api.com/ | open.er-api.com 免费端点，开放使用 | 是 | 否 | 汇率主源（`/api/rates`） | 展签汇率区标注数据来源 | 2026-10-04 |
| Frankfurter（ECB 参考汇率） | https://frankfurter.dev/ | 开源（源码 BSD-3）；数据 © European Central Bank | 是 | 否 | 汇率兜底源 | 展签汇率区标注数据来源 | 2026-10-04 |

## 二、上帝视角 · 零密钥图层

| 数据源 | 官方 URL | 许可证 / 条款 | 免密钥 | 需注册 | 用途 | 归因文案 | 核实日期 |
|---|---|---|---|---|---|---|---|
| CelesTrak GP/TLE | https://celestrak.org/ | 站点使用条款（数据免费公开，批量请求需 UA 自报身份） | 是 | 否 | 卫星图层（六组 TLE + starlink 选装），SGP4 浏览器递推 | 底图 credit 区随 Cesium 显示 | 2026-10-04 |
| Launch Library 2（The Space Devs） | https://thespacedevs.com/llapi | 数据 CC BY-SA 4.0（多方引用口径，以官方 FAQ 为准）；匿名 15 req/h 限速，本地代理 15min 缓存 + 限速兜底 | 是 | 否 | 火箭发射层（即将发射，按状态着色，`/api/launches`） | `Launches: Launch Library 2 / The Space Devs (CC BY-SA 4.0)`（`ge-credit-extra` 随层开关出现/移除） | 2026-10-06 |
| USGS Earthquakes Feed | https://earthquake.usgs.gov/ | 美国政府公有领域（public domain） | 是 | 否 | 地震图层（全天摘要 GeoJSON） | —（公有领域，无强制署名） | 2026-10-04 |
| NOAA NHC CurrentStorms | https://www.nhc.noaa.gov/ | 美国政府公有领域 | 是 | 否 | 气旋图层（活跃风暴点位/移动矢量） | — | 2026-10-04 |
| NOAA nowCOAST WMS | https://nowcoast.noaa.gov/ | 美国政府公有领域 | 是 | 否 | 气旋官方预报轨迹与锥形预报叠加、气象雷达反射率叠加（浏览器直连） | — | 2026-10-04 |
| NASA GIBS WMS | https://worldview.earthdata.nasa.gov/ （Worldview 浏览入口；页面实际请求 `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi`） | NASA 开放数据（公有领域） | 是 | 否 | 近期卫星影像层（VIIRS NOAA-21 每日真彩，日期控件最近 7 天） | `NASA EOSDIS GIBS`（imagery provider credit） | 2026-12-01 |
| NIFC WFIGS 当前过火周界 | https://data-nifc.opendata.arcgis.com/ | 美国政府开放数据 | 是 | 否 | 火线周界层（美国境内，ArcGIS FeatureServer 视野懒加载；实际端点 services3.arcgis.com，同一数据集） | —（政府开放数据） | 2026-10-04 |
| OSRM on FOSSGIS | https://fossgis.de/ （服务由 FOSSGIS e.V. 运营；API 实际端点 routing.openstreetmap.de） | 实例使用政策（≤1 req/s）；底层数据 ODbL 1.0 | 是 | 否 | 导航路线层（car/bike/foot 三方式，本地代理节流 + 缓存） | 路线信息条标注 `路线数据 © OpenStreetMap 贡献者（ODbL 1.0）/ FOSSGIS` | 2026-10-04 |
| Open-Meteo Forecast（风场网格） | https://open-meteo.com/ | CC BY 4.0 | 是 | 否 | 风场粒子层（7×7 视野网格 10m 风，浏览器直连批量请求） | `Wind: Open-Meteo (CC BY 4.0)`（`ge-credit-extra` 随层开关） | 2026-10-04 |

## 三、上帝视角 · OSM/ODbL 派生数据（署名不可移除）

| 数据源 | 官方 URL | 许可证 / 条款 | 免密钥 | 需注册 | 用途 | 归因文案 | 核实日期 |
|---|---|---|---|---|---|---|---|
| OpenStreetMap（ODbL 1.0） | https://www.openstreetmap.org/copyright | ODbL 1.0（https://opendatacommons.org/licenses/odbl/1-0/） | 是 | 否 | 数据中心层（快照内 4,351 处；NDJSON 为 pinned 快照，实际取自 gods-eye-view 仓库 `aa16b7c3` 的 jsDelivr 路径，不是 OSM API 直连） | 点位详情 `· OpenStreetMap（ODbL 1.0）` | 2026-12-01 |
| OpenInfra Map / OSM 派生大坝 | https://openinframap.org/ | ODbL 1.0（派生自 OSM） | 是 | 否 | 大坝层（快照内 704 处；GeoJSON 同样寄存于 gods-eye-view 仓库 `aa16b7c3`，经 jsDelivr 获取；点数以快照为准） | 点位详情 `· OpenInfra Map / OpenStreetMap（ODbL 1.0）` | 2026-12-01 |

## 四、上帝视角 · 政府开放交通数据

| 数据源 | 官方 URL | 许可证 / 条款 | 免密钥 | 需注册 | 用途 | 归因文案 | 核实日期 |
|---|---|---|---|---|---|---|---|
| MBTA GTFS-RT（波士顿） | https://www.mbta.com/developer | 政府开放数据 | 是 | 否（Entur 要求自报 `ET-Client-Name`，代理以同名请求头 `earth-exhibit-local` 发送，与图层通用 UA 分列） | 公共交通层 · 7 城 `.pb` 车辆位置透传 | `GTFS-RT: MBTA · CapMetro · Metro Transit · HSL · OVapi · Entur · TransLink (CC0 / CC BY 4.0 / Apache-2.0)`（`ge-credit-extra` 随层开关） | 2026-10-04 |
| CapMetro GTFS-RT（奥斯汀） | https://www.capmetro.org/ （官方站点；实际取数端点为 `data.texas.gov` 上的公开数据集） | 政府开放数据 | 是 | 否 | 同上 | 同上 | 2026-12-01 |
| Metro Transit GTFS-RT（明尼阿波利斯） | https://www.metrotransit.org/developers | 政府开放数据 | 是 | 否 | 同上 | 同上 | 2026-10-04 |
| HSL GTFS-RT（赫尔辛基） | https://www.hsl.fi/en/hsl-journey-planner-developers | 政府开放数据（CC BY 4.0 口径） | 是 | 否 | 同上 | 同上 | 2026-10-04 |
| OVapi GTFS-RT（荷兰） | https://gtfs.ovapi.nl/ | 开放数据 | 是 | 否 | 同上 | 同上 | 2026-10-04 |
| Entur GTFS-RT（挪威） | https://developer.entur.org/ （官方站点；实际端点 `https://api.entur.io/realtime/v1/gtfs-rt/vehicle-positions`） | 开放数据（要求 `ET-Client-Name` 自报） | 是 | 否 | 同上 | 同上 | 2026-12-01 |
| TransLink GTFS-RT（昆士兰） | https://gtfsrt.api.translink.com.au/ | 政府开放数据 | 是 | 否 | 同上 | 同上 | 2026-10-04 |
| Blue Bikes GBFS（波士顿） | https://gbfs.bluebikes.com/gbfs/gbfs.json | GBFS 开放数据 | 是 | 否 | 共享单车层（gbfs.json 自动发现 + 站点信息/状态合并） | `GBFS: Blue Bikes (Lyft) · BIKETOWN (Lyft)`（`ge-credit-extra` 随层开关） | 2026-10-04 |
| BIKETOWN GBFS（波特兰） | https://gbfs.biketownpdx.com/gbfs/gbfs.json | GBFS 开放数据 | 是 | 否 | 同上 | 同上 | 2026-10-04 |

## 五、密钥图层（密钥仅由用户浏览器持有）

| 数据源 | 官方 URL | 许可证 / 条款 | 免密钥 | 需注册 | 用途 | 归因文案 | 核实日期 |
|---|---|---|---|---|---|---|---|
| NASA FIRMS（VIIRS SNPP 活跃火灾 + MAP_KEY 配额） | https://firms.modaps.eosdis.nasa.gov/api/area/ | NASA 开放数据；MAP_KEY 免费申请、限速 | 否（MAP_KEY 10–30 位数字，保存即经 `/api/firms/status` 校验） | 是（邮箱自助注册即得） | 活跃火灾层（bbox area CSV，视野懒加载） | —（NASA 开放数据） | 2026-10-04 |
| OpenAI Realtime API（语音问答） | https://platform.openai.com/docs/guides/realtime （文档入口；实际调用域为 `api.openai.com`：`/v1/realtime/client_secrets` 由 `serve.mjs` 代理换取临时令牌，`/v1/realtime/calls` 由浏览器直连；语音模型受服务端白名单约束） | OpenAI 商业服务条款 | 否（sk- 密钥，经 `/api/voice/token` 换短期临时令牌后 WebRTC 直连） | 是（用户自有账号；密钥仅经 x-ge-key 发往本机代理） | 面板"语音问答"（`GE_VOICE_TOOLS` 注册 21 个工具） | —（服务条款随账号） | 2026-12-01 |

## 六、底图与代码依赖

| 数据源 | 官方 URL | 许可证 / 条款 | 免密钥 | 需注册 | 用途 | 归因文案 | 核实日期 |
|---|---|---|---|---|---|---|---|
| 自然资源部标准地图服务网（合规基准） | http://bzdt.ch.mnr.gov.cn | 官方标准地图发布渠道（地图管理条例） | 是 | 否 | 主版本三维地球底图的唯一合规基准来源：中国边界（含台湾省、藏南、南海诸岛、钓鱼岛、港澳）依据其官方标准地图口径整理核对；审图号待人工核实后补录 | `index.html` 内 GeoJSON 装载处的来源注记（只记数据集名，不含 URL）+ MAP-COMPLIANCE-NOTES.md 与本台账留档 | 2026-12-01 |
| 浙江省标准地图服务平台（合规基准） | https://zhejiang.tianditu.gov.cn/standard | 浙江省自然资源主管部门官方标准地图发布渠道 | 是 | 否 | 同上（省级合规基准登记；本项目无浙江省级地图产出，登记备查） | 同上 | 2026-10-08 |
| Natural Earth 110m Admin-0 | https://www.naturalearthdata.com/ | 公有领域（public domain） | 是 | 否 | 主版本三维地球陆地网格与海岸/国界轮廓（`index.html` `data-geo` 合计 176 个要素，含中国单一要素，即除中国外 175 个要素） | —（公有领域免强制署名；来源只写在 `index.html` 的 GeoJSON 装载注记与本台账——`data-geo` 脚本块本身没有上方注释） | 2026-12-01 |
| DataV GeoAtlas areas_v3（官方行政区划数据衍生） | https://geo.datav.aliyun.com/areas_v3/bound/100000.json | 阿里云 DataV 托管的官方行政区划数据衍生集（中国边界口径含台湾省、藏南、南海诸岛、钓鱼岛、港澳） | 是 | 否 | 中国要素替换源（构建期经 `work/fix-china-boundary.mjs` 合规断言后内联，含台湾并入、藏南入华、印度剔藏南、南海诸岛/钓鱼岛补全） | `index.html` GeoJSON 装载注记记明 DataV GeoAtlas areas_v3（无 URL；审图号待人工核实） | 2026-12-01 |
| Esri World Imagery | https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9 （条目页；实际瓦片端点 `server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`） | Esri Master Agreement（零密钥影像底图口径，禁止遮盖 credit） | 是 | 否 | 上帝视角 Cesium 影像底图（不使用 Cesium ion；影像无行政界线与注记） | Cesium credit 容器屏显 Esri 署名（不可移除） | 2026-12-01 |
| Three.js 0.185.0（本地 vendor 主路径 / jsDelivr 回退镜像） | https://threejs.org/ | MIT | 是 | 否 | Three.js 舞台渲染（`import('three')` importmap 锁定版本，本地 `vendor/three/0.185.0/` 为主路径） | —（MIT 免强制署名，importmap 版本锁定即来源声明） | 2026-10-04 |
| Cesium 1.124.0 | https://cesium.com/platform/cesiumjs/ | Apache-2.0 | 是 | 否 | 上帝视角影像地球引擎（本地 vendor `vendor/cesium/1.124.0/` 懒加载，jsDelivr 仅回退） | Cesium credit 容器屏显 | 2026-10-04 |
| satellite.js 6.0.2 | https://github.com/shashwatak/satellite-js | MIT | 是 | 否 | SGP4 递推 / 过境预报 | — | 2026-10-04 |
| pbf 3.3.0 | https://github.com/mapbox/pbf | MIT（Mapbox） | 是 | 否 | GTFS-RT `.pb` 浏览器端解码 | — | 2026-10-04 |
| i18next 27.2.7 | https://www.i18next.com/ | MIT | 是 | 否 | 六语言资源初始化、回退与插值；UMD 本地路径 `vendor/i18next/27.2.7/i18next.min.js`，许可证随附于 `vendor/i18next/27.2.7/LICENSE` | 随本地依赖保留版本与 MIT 许可证文件 | 2026-11-27 |
| jsDelivr CDN | https://www.jsdelivr.com/ | CDN 服务条款 | 是 | 否 | 数据中心/大坝 pinned 快照的分发网络（快照寄存于 gods-eye-view 仓库）、本地库的同版本 CDN 回退镜像（主路径为 `vendor/`） | — | 2026-12-01 |
| npm registry / npmmirror（构建期） | https://registry.npmjs.org/ ；兜底镜像 https://registry.npmmirror.com/ | npm 使用条款；包体仍按各自开源许可 | 是 | 否 | `work/fetch-vendor.mjs` 构建期解出 Cesium、i18next tarball 落地 `vendor/`；校验 registry SRI 与 tarball SHA-256 | 随 `vendor/VENDORS.md` 与 `vendor/vendor-lock.json` 记录 | 2026-12-01 |
| gods-eye-view（上游项目） | https://github.com/bilawalsidhu/gods-eye-view （pin `aa16b7c3` / v0.2.1） | MIT License © Bilal Sidhu | 是 | 否 | 上帝视角核心逻辑移植来源 | `index.html` GE 区段头部与 `serve.mjs` 头部署名注释（不可移除） | 2026-10-04 |

## 七、气候风险数据工具箱（/api/climate/*）

> 工具箱为后端代理，归因文案经统一风险契约的 `sources[]` 字段随响应下发，前端接入时须屏显。
> 密钥类源（NASA FIRMS / WAQI）密钥仅由服务端环境变量持有（`CLIMATE_FIRMS_MAP_KEY` / `CLIMATE_WAQI_TOKEN`，经 serve.mjs 的 .env 加载器注入），不提供"用户自行填 key"的绕过入口；未配置时对应子源整体跳过，路由仍可用。
> 上游不可达统一返回 `source_unreachable`（"数据源当前不可达"）语义，无假数据；stale 缓存兜底仅在 2×TTL 内且显式标注 `stale:true`。

| 数据源 | 官方 URL | 许可证 / 条款 | 免密钥 | 需注册 | 用途 | 归因文案 | 核实日期 |
|---|---|---|---|---|---|---|---|
| Open-Meteo Forecast | https://open-meteo.com/ | CC BY 4.0 | 是 | 否 | 极端温度工具主源（当前温 + 今日最高/最低，`/api/climate/heat`） | 契约 `sources[]` 下发 | 2026-10-05 |
| 7Timer!（civillight） | https://www.7timer.info/ | CSP 开放使用（基于 NOAA GFS），南京信息工程大学托管 | 是 | 否 | 极端温度工具备源（中国境内可达，仅日最高/最低温，精度降级已在 threshold 标注） | 契约 `sources[]` 下发 | 2026-10-05 |
| Open-Meteo Air Quality | https://open-meteo.com/en/docs/air-quality-api | CC BY 4.0 | 是 | 否 | 空气质量工具主源（完整 24 小时 PM2.5 均值及样本数；PM10/O₃/US AQI，`/api/climate/air`） | 契约 `sources[]` 下发 | 2026-10-05 |
| WAQI（World Air Quality Index） | https://aqicn.org/api/ | WAQI 条款（免费 token、需归因） | 否（token） | 是（自助申请，面向公众无歧视开放） | 空气质量工具备源（污染物字段为 US AQI 指数，不是浓度；token 仅服务端 env 持有） | 契约 `sources[]` 下发 | 2026-10-05 |
| Open-Meteo Flood（GloFAS） | https://open-meteo.com/en/docs/flood-api | CC BY 4.0（GloFAS © European Commission JRC） | 是 | 否 | 洪涝工具单源（流量预报与集合预报中位数；缺少分级基线时不评级，`/api/climate/flood`；无等价公开备源，已在此注明） | 契约 `sources[]` 下发 | 2026-10-05 |
| NOAA NHC CurrentStorms | https://www.nhc.noaa.gov/ | 美国政府公有领域 | 是 | 否 | 气旋工具源一（大西洋/东中太平洋，`/api/climate/cyclones`） | 契约 `sources[]` 下发 | 2026-10-05 |
| 中央气象台台风网 | https://typhoon.nmc.cn/ | 中国气象局公开服务数据（官方面向公众发布） | 是 | 否 | 气旋工具源二（西太平洋/东亚，中国侧补充；JSONP 公开端点，官方数据展示用途并注明归因） | 契约 `sources[]` 下发（归因：中央气象台 typhoon.nmc.cn） | 2026-10-05 |
| USGS Earthquake Catalog（FDSN Web Service） | https://earthquake.usgs.gov/fdsnws/ | 美国政府公有领域 | 是 | 否 | 地震工具（radius/starttime/minmagnitude=2.5 事件查询，`/api/climate/earthquakes`） | 契约 `sources[]` 下发 | 2026-10-05 |
| NIFC WFIGS 当前过火周界 | https://data-nifc.opendata.arcgis.com/ | 美国政府开放数据 | 是 | 否 | 野火工具主源（美国境内周界，`/api/climate/wildfire`） | 契约 `sources[]` 下发 | 2026-10-05 |
| NASA FIRMS（VIIRS SNPP 热点） | https://firms.modaps.eosdis.nasa.gov/api/area/ | NASA 开放数据（MAP_KEY 免费申请、限速） | 否（MAP_KEY） | 是（邮箱自助申请即得） | 野火工具热点子源（**密钥仅服务端 env 持有**，与上帝视角图层"用户浏览器持有"通道相互独立） | 契约 `sources[]` 下发 | 2026-10-05 |
| GDACS 全球灾害事件 | https://www.gdacs.org/ | 欧盟 JRC / 联合国开放数据（GDACS 由 JRC 与联合国 WFP 共同运营；契约文案与屏显归因为"欧盟 JRC / 联合国开放数据"，要求署名 "European Union, GDACS"） | 是 | 否（高频可注册 key，本项目未用） | 灾害事件聚合工具（EQ/TC/FL/WF/DR/VO 六类并发合并，`/api/climate/disasters`；alertlevel 直接采信官方） | 契约 `sources[]` 下发（European Union, GDACS） | 2026-12-01 |
| World Bank Open Data API | https://api.worldbank.org/v2/ | CC BY 4.0 | 是 | 否 | SDG 指标快照主源（构建期下载 8 指标、中文国名与各国记录，`work/fetch-climate-data.mjs` → `data/climate/sdg-indicators-v1.json`；国家数量见快照 manifest） | 构建期取数域为 `api.worldbank.org`，但响应契约 `sources[].url` 屏显为 `https://datacatalog.worldbank.org/`（Data Catalog 入口） | 2026-12-01 |
| UN Stats SDG API | https://unstats.un.org/sdgapi/ | 联合国开放数据 | 是 | 否 | SDG 指标快照补充源（构建期 best effort：13.1.1/11.5.1 灾害死亡失踪与受灾人数两系列；失败优雅跳过并记录 manifest.notes） | 契约 `sources[]` 下发（随快照 manifest） | 2026-10-05 |

## 八、多智能体 LLM 服务（/api/llm/*）

> 多智能体内核（Planner/Executor/Verifier）的大模型调用代理。前端不持有长期密钥：服务端 env（`LLM_API_KEY`）或用户在"智能体 → 接入设置"自带（沿第五节 OpenAI 先例经 `x-ge-key` 换 30min HMAC 短期令牌）。provider/模型双白名单、限流与钳制见 `supabase/functions/llm/core.mjs` 头注；默认 DeepSeek。LLM 输出仅做规划/核验文本，**数据事实一律来自第七节气候工具箱契约响应**，核验器被提示词禁止编造；无 LLM 时使用本地规则规划器，数据由真实在线响应或冻结样例提供并以 `data_mode` 标注。`LLM_BASE_URL` 允许在使用服务端环境密钥时改接任意通过公网校验（拒绝环回/私有/保留地址）的 OpenAI 兼容网关，此时上游域名不再限于下表五家；用户自带密钥场景禁止自定义 base。

| 服务 | 官方 URL | 许可证 / 条款 | 免密钥 | 需注册 | 用途 | 归因文案 | 核实日期 |
|---|---|---|---|---|---|---|---|
| DeepSeek API（默认 provider） | https://api.deepseek.com/ | DeepSeek 开放平台服务条款（OpenAI 兼容） | 否（sk- 密钥，env 或用户自带，仅经 `/api/llm/exchange` 换短期令牌） | 是 | 多智能体规划器/核验器（`deepseek-chat`，function calling + 流式） | 智能体面板标注引擎与 provider | 2026-10-05 |
| 智谱 GLM 开放平台 | https://open.bigmodel.cn/ | 智谱服务条款（OpenAI 兼容 v4） | 否（同上） | 是 | 白名单备选 provider（glm-4-flash / air / plus） | 同上 | 2026-10-05 |
| Moonshot AI（Kimi） | https://api.moonshot.cn/ | 月之暗面服务条款（OpenAI 兼容） | 否（同上） | 是 | 白名单备选 provider（moonshot-v1-8k/32k、kimi-latest） | 同上 | 2026-10-05 |
| 阿里云百炼（通义千问兼容模式） | https://dashscope.aliyuncs.com/compatible-mode/ | 阿里云服务条款（OpenAI 兼容） | 否（同上） | 是 | 白名单备选 provider（qwen-turbo/plus/max） | 同上 | 2026-10-05 |
| SiliconFlow 硅基流动 | https://api.siliconflow.cn/ | 硅基流动服务条款（OpenAI 兼容聚合） | 否（同上） | 是 | 白名单备选 provider（DeepSeek-V3 / Qwen2.5-72B 等） | 同上 | 2026-10-05 |

## 九、日地视角素材与常数

> 行星贴图不是运行时数据源：文件由构建期脚本落地并做 SHA-256 锁定，页面只从同源 `assets/planets/` 读取，不向 Solar System Scope 发起请求；离线预览版不内联这批素材。

| 数据源 | 官方 URL | 许可证 / 条款 | 免密钥 | 需注册 | 用途 | 归因文案 | 核实日期 |
|---|---|---|---|---|---|---|---|
| Solar System Scope 2K 行星贴图 | https://www.solarsystemscope.com/textures/ | CC BY 4.0（页面原文 "Distributed under Attribution 4.0 International license"，允许任意用途含商用，须署名；发布方注明 "based on NASA elevation and imagery data"） | 是 | 否 | 日地视角"写实行星贴图"（`earth.ptex=on`）：水星、金星大气、火星、木星、土星、土星环 alpha、天王星、海王星共 8 个文件；`work/fetch-planet-textures.mjs` 落地 `assets/planets/`，基线见同目录 `planet-textures-lock.json` | 日地视角舞台左下 `行星贴图：Solar System Scope（CC BY 4.0），基于 NASA 数据`（`#texCredit`，叠在比例示意行上方，开关开启时显示） | 2026-12-05 |
| 行星轨道与尺寸常数 | https://nssdc.gsfc.nasa.gov/planetary/factsheet/ （NASA Planetary Fact Sheet）与 JPL 近似历表 | 公开的事实性数值，无版权限制 | 是 | 否 | 八大行星与冥王星的日距、公转周期、J2000 平黄经、赤道直径，手工录入 `index.html` 的 `orbit-core` 行星表；不运行时取数，页面展示为示意压缩比例 | 行星卡片注明"尺寸与距离为示意压缩比例，轨道位置随模拟时间推算" | 2026-12-05 |

## 当前响应与证据口径

气候响应包含 assessment_status、data_mode、sample、fetched_at、missing；样例另含 captured_at。缺证据不再默认低风险，SDG 为国家背景快照并排除城市综合风险。WFIGS 空结果不代表北京低风险；FIRMS 未配置或子源失败如实记录。GDACS 按事件去重并保留位置缺失与灾种失败。离线样例保留原始日期，不平移到今天。详细接入约定见 [AGENTS.md](AGENTS.md)；许可核实以本表登记为依据。
