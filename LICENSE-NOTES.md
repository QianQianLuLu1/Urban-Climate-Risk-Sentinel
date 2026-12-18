# LICENSE-NOTES.md — 当前依赖许可、归因与能力边界

本文记录当前项目的代码依赖、数据归因和已移除能力，用于代码审查、发布与后续接入判断。本项目自有代码的授权见根目录 [LICENSE](LICENSE)（MIT）；本文只讨论第三方依赖、数据的许可与归因，不构成对自有代码授权范围的补充或限制。逐源 URL、许可口径和归因文案以 [DATA_SOURCES.md](DATA_SOURCES.md) 为准；底图边界口径与人工复核边界见 [MAP-COMPLIANCE-NOTES.md](MAP-COMPLIANCE-NOTES.md)。本文不替代上游许可证或服务条款，也不把技术断言表述为法律结论。

## 一、当前代码依赖

主前端没有 npm 运行时依赖。下列第三方代码以本地 `vendor/` 为主路径；锁定同版本的 CDN 仅作既有回退镜像。供应链文件、来源和 SHA-256 基线见 `vendor/vendor-lock.json` 与 `vendor/VENDORS.md`。

| 依赖 | 锁定版本 | 许可 | 当前用途与保留要求 |
|---|---|---|---|
| [gods-eye-view](https://github.com/bilawalsidhu/gods-eye-view) | `aa16b7c3` / v0.2.1 | MIT © Bilal Sidhu | GE 核心逻辑、代理和视觉风格的移植来源。必须保留 `index.html` GE 区段与 `serve.mjs` 代理区段的署名注释；再分发移植代码时须保留上游版权与 MIT 许可声明。 |
| [Three.js](https://threejs.org/) | 0.185.0 | MIT | 主舞台渲染；本地 `vendor/three/0.185.0/`，importmap 锁定版本。保留来源、版本和适用许可声明。 |
| [Cesium](https://cesium.com/platform/cesiumjs/) | 1.124.0 | Apache-2.0 | GE 影像地球；本地 `vendor/cesium/1.124.0/Build/Cesium/`。保留 Apache-2.0 许可及 `ThirdParty` 中的第三方声明，不得移除 Cesium credit 容器。 |
| [satellite.js](https://github.com/shashwatak/satellite-js) | 6.0.2 | MIT | TLE 解析与 SGP4 递推；本地 `vendor/satellite.js/6.0.2/`。保留来源、版本和适用许可声明。 |
| [pbf](https://github.com/mapbox/pbf) | 3.3.0 | MIT | GTFS-RT `.pb` 浏览器端解码；本地 `vendor/pbf/3.3.0/`。保留来源、版本和适用许可声明。 |
| [i18next](https://www.i18next.com/) | 27.2.7 | MIT | 六语初始化、回退与插值；本地 `vendor/i18next/27.2.7/`。UMD 与 `vendor/i18next/27.2.7/LICENSE` 必须一同保留。 |
| [auto-animate](https://github.com/formkit/auto-animate) | 0.10.2 | MIT © FormKit | 气候智能体报告区各板块内容切换过渡（`index.html` 内 `maZoneAnimate` 按需加载）；本地 `vendor/auto-animate/0.10.2/`（`index.min.js` + `LICENSE`）。零运行时依赖；离线预览版由 `work/build-standalone.mjs` 做 ESM→全局最小变换后内联为 `window.__AUTO_ANIMATE__`。加载失败即降级为 CSS 过渡，不得移除 `LICENSE` 文件。 |
| [uPlot](https://github.com/leeoniya/uPlot/tree/1.6.32) | 1.6.32 | MIT © Leon Sorokin | 时间序列绘图。本地 `vendor/uplot/1.6.32/` 保存 JS、CSS 和 LICENSE，预览版一并内联。 |
| [cn-division](https://github.com/kk-418/cn-division) | 2026.0.1 | MIT | 构建期采用地名与代码，保留 `data/china/LICENSE.cn-division.txt`。 |

MIT 与 Apache-2.0 不要求额外的屏显署名，但“不要求 UI 署名”不等于可以删除版权、许可或 NOTICE。修改依赖版本、来源或镜像时，必须同步更新锁定基线并重新核对许可。

## 二、必须保留的 UI 与数据归因

- 中国全境展签保留地名源和代表点编号，GeoNames 采用 CC BY 4.0，Wikidata 结构化坐标采用 CC0。代表点经过选择和舍入。NOAA ETOPO1 高程数据经降采样、量化与着色，仅作地形参考。
- 回放来源面板标明 Open-Meteo 及 ERA5、ECMWF IFS，给出原查询、时间和加工说明。台风定点标明 JMA · RSMC Tokyo，官方记录分别链接原文。授权链接与加工范围见 [数据源台账](DATA_SOURCES.md)。
- 单文件预览的 `preview-licenses` 数据块保留所内联库和 cn-division 的许可全文。重新生成预览请使用 `npm run build:preview`。

以下文案是当前接口或界面的归因契约。图层关闭时可以移除对应动态 credit；图层开启、数据展示或简报生成时不得隐去适用署名。

| 数据源 | 许可 / 使用口径 | 当前归因位置与要求 |
|---|---|---|
| Open-Meteo Forecast、Air Quality、Flood | CC BY 4.0；Flood 含 © European Commission JRC GloFAS | 展签来源行保留“天气 Open-Meteo（CC BY 4.0）”；风场层保留 `Wind: Open-Meteo (CC BY 4.0)`；气候契约的 `sources[]` 保留名称、许可与 URL。 |
| ExchangeRate-API open 端点 | 开放端点使用条款 | 展签来源行保留 ExchangeRate-API；不得把服务条款写成软件许可证。 |
| Frankfurter | 源码 BSD-3-Clause；数据 © European Central Bank | 展签来源行保留 Frankfurter / 欧洲央行参考汇率口径。 |
| Launch Library 2 / The Space Devs | 数据 CC BY-SA 4.0 | `ge-credit-extra` 保留 `Launches: Launch Library 2 / The Space Devs (CC BY-SA 4.0)`。 |
| OSRM on FOSSGIS / OpenStreetMap | 底层数据 ODbL 1.0；实例限速 | 路线信息条保留 `路线数据 © OpenStreetMap 贡献者（ODbL 1.0）/ FOSSGIS`。 |
| OpenStreetMap 派生数据中心 | ODbL 1.0 | credit 与详情保留 `Data centers © OpenStreetMap contributors (ODbL 1.0)` 及其中文对应文案。 |
| OpenInfra Map / OSM 派生大坝 | ODbL 1.0 | credit 与详情保留 `Dams © OpenInfra Map / © OpenStreetMap contributors (ODbL 1.0)` 及其中文对应文案。 |
| MBTA、CapMetro、Metro Transit、HSL、OVapi、Entur、TransLink | 各发布方开放数据条款；现有汇总口径为 CC0 / CC BY 4.0 / Apache-2.0 | `ge-credit-extra` 保留完整的 GTFS-RT 发布方与许可汇总，不得只写“公共交通”。 |
| Blue Bikes、BIKETOWN | GBFS 开放数据 | `ge-credit-extra` 保留 `GBFS: Blue Bikes (Lyft) · BIKETOWN (Lyft)`。 |
| Esri World Imagery | Esri Master Agreement | Cesium credit 容器保留 `Esri, Maxar, Earthstar Geographics`，不得遮盖或移除。 |
| NASA GIBS | NASA 开放数据 | imagery provider credit 保留 `NASA EOSDIS GIBS`。 |
| DataV GeoAtlas areas_v3 | 官方行政区划数据衍生集；具体使用条件以发布页为准 | 保留 `index.html` 内 GeoJSON 装载注记（只记数据集名，不含 URL）与 `work/fix-china-boundary.mjs` 固化的 DataV 来源 URL；不得把 DataV 描述为审图批准。 |
| Natural Earth 110m Admin-0 | 公有领域 | 保留 GeoJSON 装载注记中的 Natural Earth 来源声明；公有领域不免除人工地图合规复核。 |
| 气候风险数据源 | 逐源条件见 `DATA_SOURCES.md` 第七节 | `supabase/functions/climate/core.mjs` 的 `sources[]` 是强制契约；前端简报必须展示实际使用源的名称、许可和 URL。中央气象台、WAQI、GDACS 等有专门归因要求的来源不得省略。 |
| Solar System Scope 行星贴图 | CC BY 4.0；发布方注明基于 NASA 高程与影像数据 | 日地视角开启写实行星贴图（`earth.ptex=on`）期间，舞台左下 `#texCredit` 保留 `行星贴图：Solar System Scope（CC BY 4.0），基于 NASA 数据`；关闭贴图或回到地球视角时素材不再显示，署名随之隐藏。素材不随离线预览版分发。 |

CelesTrak、USGS、NOAA NHC / nowCOAST、NIFC WFIGS、NASA FIRMS 等公开数据源按各自条款使用；即使没有强制屏显署名，也不得删除现有来源元数据或把接入成功表述为条款已获批准。

## 三、已移除能力与技术理由

下列能力自 **2026-10-04** 的移除实施日起不在当前项目中，相关图层、代理和依赖资产不得仅因旧文档或旧分享链接存在而自动恢复。

| 已移除能力 | 原上游 / 代理 | 许可、隐私或技术边界 | 移除理由 |
|---|---|---|---|
| 民航航班实时追踪 | adsb.lol；`/api/aircraft` | 第三方聚合的再分发与时效约束；实时位置可关联个人 | 与气候风险主线弱相关，且引入不必要的位置数据暴露。 |
| 全球军机追踪 | adsb.lol `/v2/mil`；`/api/mil` | 军事目标实时位置具有安防敏感性 | 不属于公共气候服务所需数据，保留会扩大敏感信息暴露面。 |
| 全球航班快照 | OpenSky；`/api/opensky` | CC BY-SA 4.0 署名与相同方式共享要求；航空器位置敏感性 | 无直接气候价值，且需承担额外许可与位置数据处理义务。 |
| AIS 船舶追踪 | AISStream；`/api/vessels` | 需密钥，商业使用条件另核；MMSI 可关联船主或运营者 | 与主线弱相关，实时轨迹和账号条款均非必要依赖。 |
| 电台广播 | radio-browser；`/api/radio` | 社区聚合内容，版权与内容审核不可控 | 无法稳定保证广播内容、版权和展示范围，且与气候数据无关。 |
| 军事设施 | Overpass / OSM；`/api/overpass?kind=mil` | 数据虽为 ODbL，设施点位仍具有安防敏感性 | 开放数据许可不代表适合聚合展示敏感设施。 |
| ALPR 摄像头点位 | Overpass / OSM；`/api/overpass?kind=alpr` | 车牌识别监控点位与个人数据保护高度相关 | 避免将监控基础设施作为公共图层聚合展示。 |
| 实时交通流瓦片 | TomTom；`/api/traffic/{z}/{x}/{y}.png` | 商业 API 需密钥与结算，展示用途受条款约束 | 减少商业账号依赖和密钥管理面；当前气候场景不需要实时车流。 |
| 海底电缆 | TeleGeography，浏览器直连 pinned 数据 | CC BY-NC-SA 3.0，非商用限制 | 当前分发与使用场景不能自动满足非商用条件，保留会引入不可控许可风险。 |
| 实景 3D Tiles | Google Photorealistic 3D Tiles | 商业 API 需密钥、结算和在线服务 | 不属于必需渲染路径，避免商业云账号与外部服务强耦合。 |
| 交通摄像头静帧 | DriveBC / Fintraffic；`/api/cctv`、`/api/cctv/frame` | 画面可能包含人脸、车牌等个人数据，内容不可控 | 无法保证公开画面中的个人数据边界，且与气候风险无关。 |

连带移除项包括：只服务于航班、军机、OpenSky、船只四类的 glTF 3D 机型系统、`models/` 资产及 Sketchfab 署名；绑定收音机和摄像头的 `control_radio`、`control_cctv` 语音工具；TomTom、AISStream、Google Maps 的密钥校验规则；`.glb` MIME 配置和对应启动日志。删除资产后，相关署名随资产终止；当前代码不得继续引用这些已删除能力。

恢复任何已移除能力前，必须重新完成数据源登记、许可适用性判断、隐私与安防影响评估、密钥/结算安排、归因设计和接口审查。未完成上述步骤时保持移除状态。

## 四、当前兼容性与旧密钥残留

- GE 当前注册 14 层。图层开关按数组下标持久化，逻辑键为 `ge_layers_v2`，经 `store` 加前缀后的实际 localStorage 键为 `earth.ge_layers_v2`。新增图层只能追加表尾；旧 `earth.ge_layers` 不再读取。
- 分享链接 v1 使用图层 id，不使用数组下标。包含已删除或未知图层 id 的旧链接按无效链接处理并回退普通打开路径，不会误开其他图层。
- 当前 GE 只读取 `earth.ge_key_firms` 与 `earth.ge_key_openai`。旧版本可能在本机浏览器残留以下物理键：`earth.ge_key_tomtom`、`earth.ge_key_ais`、`earth.ge_key_gmaps`。当前代码不读取、不校验、不发送这些旧值，也不主动删除；用户可通过浏览器站点数据管理自行清除。
- 文档、日志和截图不得记录任何真实密钥值。旧键名只用于说明兼容性，不表示对应能力仍然存在。

## 五、可复现检查

以下命令均在项目根目录执行；结果以命令实际输出为准。

```bash
node work/fetch-vendor.mjs --check   # 零网络核对本地依赖来源与 SHA-256 基线
node work/fetch-planet-textures.mjs --check   # 零网络核对写实贴图（CC BY 4.0）的 SHA-256 基线
npm run check:backend               # 天气、汇率等共享核心与本地代理检查
npm run validate                    # 语言资源、脚本语法、文档路径与本地 markup 不变量
node work/fix-china-boundary.mjs --check  # 底图数据合规断言，不等于人工地图复核
```

依赖检查只验证文件与锁定基线，不重新授予许可；底图断言只验证有限几何条件，不替代官方标准地图对照或审图号核实。
