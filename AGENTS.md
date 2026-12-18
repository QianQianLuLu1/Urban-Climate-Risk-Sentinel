# AGENTS.md — 城市气候风险哨兵

本文件是当前工程的权威说明。描述以现有源码和可执行检查为准；不保留历史轮次记录，也不以旧报告代替本次验证。

## 项目概述

单页交互式三维地球展厅，提供精选八城、世界首都、中国全境、城市天气与汇率、历史气候事件回放、日地视角、上帝视角（GE）和气候智能体（MA）。主版本为 `index.html` 单文件前端（内联 CSS 与 JavaScript），由 `serve.mjs` 提供静态托管和 API 代理；天气、汇率、气候风险、LLM 四组核心同时供 Node 与 Supabase Edge Function 使用。

- 前端无框架、无 npm 运行时依赖；开发脚本见 `package.json`。根 `package.json` 的 `dependencies`/`devDependencies` 恒为空，`node serve.mjs` 在任何干净 clone 上都不需要 `npm install`。
- 唯一例外是 `work/gui/`：浏览器验收脚本 经 `createRequire` 加载 playwright，该目录提供独立 `package.json` + `package-lock.json`（Apache-2.0，精确版本）。一次性安装 `cd work/gui && npm ci && npx playwright install chromium`，该命令不进 `npm start`、不进 `npm run verify`。
- Three.js 0.185.0、Cesium 1.124.0、satellite.js 6.0.2、pbf 3.3.0、i18next 27.2.7、auto-animate 0.10.2、uPlot 1.6.32 以本地 `vendor/` 为主路径；供应链基线见 `vendor/vendor-lock.json` 与 `vendor/VENDORS.md`。
- 六语资源为 `src/locales/{ar,zh,en,fr,ru,es}.json`；`resources.generated.js` 由 `work/build-locales.mjs` 生成，不手工编辑。
- 精选八城、世界首都和底图分别内联于 `data-cities`、`data-capitals`、`data-geo`。`data/china/` 保存中国代表点，`data/events/` 保存历史事件，`data/relief/` 保存降采样高程。冻结样例和 SDG 快照继续使用 `data/samples/` 与 `data/climate/`。
- 主版本需 Node.js 18+；服务器只监听 `127.0.0.1`，不监听所有网卡。
- 哪些模块必须自持、哪些该换成开源实现：见 `SELF-OWNED.md`（保留自研清单与反例判据）。改动自研边界时，本文件、`SELF-OWNED.md`、`vendor/VENDORS.md` 三处同步。

## 当前架构

### 城市范围与历史回放

- `index.html` 内的 `atlas-core` 负责统一地点身份、UTC 时间轴、来源对比、回放定位和 CSV。中国全境提供 34 个分组和 418 个地点。港澳局部图用等距圆柱投影近似，保持代表点相对位置，省略行政边界。北京共用 `beijing`，内地其他地点使用 `cn-` 加六位代码，港澳台使用本地稳定标识。新地点以目录代表点发送经纬度。冷启动只需读取目录和事件索引，各案例独立加载。
- 气候事件回放共用 Three.js 地球和原天文时钟。uPlot 负责时序绘制。明确的回放请求在本地定位，无法匹配时列出可用案例。只读 `history_evidence` 返回 `historical`、`background` 和空等级。模型值、站点记录和台风定点分开显示。缺测保留空值，禁止跨城市回填。时间轴不写档案、不计入当前城市评级。
- 单文件预览由 `work/build-standalone.mjs` 内联名录、事件、地形、uPlot 和第三方许可。数据维护和来源见 [data/ATLAS.md](data/ATLAS.md)。修改内联输入后先运行 `npm run build:preview`。

### 渲染与预览

主版本 `mountRenderer()` 的降级顺序固定为：

1. `WebGPURenderer` 原生 WebGPU；
2. `WebGPURenderer` 使用 WebGL2 上下文并以 `forceWebGL: true` 降级；
3. `WebGLRenderer` 最终兜底；全部失败时显示明确错误。

大气光晕与晨昏线材质优先使用 TSL 节点材质；仅有经典 WebGL 构建时使用 GLSL 兜底。不得把主版本概括为“只支持 WebGL”或把 WebGL2 降级写成直接创建 `WebGLRenderer`。主要证据为 `index.html` 的 `mountRenderer()`、`buildAtmosphere()`、`createSurfaceMaterial()`。注意第 2 条与第 3 条链路对外暴露相同的 `webgl` 渲染器标识，只有原生 WebGPU 成功才可判定为 WebGPU 生效。

`offline-preview/城市气候风险哨兵-离线预览.html` 是构建产物，不手工编辑：

- 内联 `three.module.js` 的 WebGL 构建，不使用 WebGPU；GE 不可用。
- `file://` 恒走 stub，重放内联冻结样例并调用真实四组 core。
- HTTP(S) 下先探测 `/api/health`；`ok && service === 'earth-showroom'` 成功时进入 server 模式，随后所有请求经 `RAW_FETCH` 透传真实服务器，包括 `/api/llm/*`。
- `x-ge-key`、`authorization`、`x-ge-provider` 的剥离只发生在 stub 的 LLM 分支；server 模式不剥离。
- 预览运行时分发与模式判定见 `work/build-standalone.mjs` 的 `RUNTIME_JS`。

### 日地视角

- 视角切换的纯逻辑（行星表、尺度、机位、插值、时长）集中在 `index.html` 的 `<script id="orbit-core">`，经 `window.__earthOrbitCore` 暴露，可脱离 DOM 用 `work/check-orbit.test.mjs` 验证。相机过渡对完整机位（位置、朝向、FOV）插值，时长按飞行距离在 1.5–2.5 秒间取值；`earth.anims=off` 时即时切换。
- 过渡期间 `html[data-transition="on"]` 关闭舞台输入并禁用 OrbitControls；日地专属 HUD 按钮与标注以 CSS 变量 `--orbit-fade` 随场景同步淡入淡出，不再用 `hidden` 硬切。
- 太阳系采用地心惯性系：太阳在 `S.sunPos`，全部天体登记在 `S.orbitBodies`（地球复用主舞台地球、位置为原点），位置按 J2000 平黄经与真实周期随模拟时间推算。轨道半径与行星半径为示意压缩比例，不是真实比例。
- 行星材质为未光照材质加自算昼夜项（TSL 节点优先、GLSL 兜底），不向场景新增光源，避免改变主舞台地球受光；启动后延迟预编译日地对象（`warmUpOrbit()`），失败只告警。
- 行星贴图默认为程序化风格贴图；设置 `earth.ptex` 开启后懒加载 `assets/planets/` 的写实行星贴图（Solar System Scope，CC BY 4.0，舞台左下显示署名），冥王星与地球不在此列。素材下载失败时保持风格贴图并提示，不静默。
- 矮行星层（冥王星）由 HUD 按钮做会话级开关，不持久化。
- `?orbit_debug=1` 暴露的 `window.__ORBIT_TEST` 只供 GUI 用例读取内部状态，不是公开接口。

### 设置与持久化

`index.html` 的 `store` 会自动添加 `earth.` 前缀。设置项及实际 localStorage 键如下：

| 设置 | 逻辑键 | 实际键 | 取值 |
|---|---|---|---|
| 渲染分辨率 | `earth.res` | `earth.res` | `0.5` / `0.75` / `1` / `1.25`（50/75/100/125%） |
| 目标帧率 | `earth.fps` | `earth.fps` | `0` / `30` / `60` / `120` |
| 大气光晕 | `earth.atmo` | `earth.atmo` | `on` / `off` |
| 黄昏线 | `earth.term` | `earth.term` | `on` / `off` |
| 显示太阳 | `earth.sun` | `earth.sun` | `on` / `off` |
| 上帝视角 | `earth.godseye` | `earth.godseye` | `on` / `off` |
| 动态效果 | `earth.anims` | `earth.anims` | `on` / `off` |
| 高级材质 | `earth.glass` | `earth.glass` | `on` / `off` |
| 材质强度 | `earth.glassLevel` | `earth.glassLevel` | `realistic`（真实） / `natural`（自然，默认） / `soft`（柔和） |
| 浅色模式 | `earth.light` | `earth.light` | `on` / `off` |
| 写实行星贴图 | `earth.ptex` | `earth.ptex` | `on` / `off`（默认 off；离线预览版未内置素材，开关给出不可用提示并保持风格贴图） |
| 上帝视角会话与偏好 | `ge_style`、`ge_starlink`、`ge_radar_alpha`、`ge_imagery_date`、`ge_route_kind`、`ge_cockpit`、`ge_detect`、`ge_tour` | 同名加前缀 | 视觉风格、星链选装、雷达透明度、影像日期、路线方式、座舱跟随、检测视图、巡检进度 |
| 智能体偏好与档案 | `ma_provider`、`ma_tts`、`ma_profiles` | `earth.ma_provider`、`earth.ma_tts`、`earth.ma_profiles` | provider 选择、播报开关、研判档案数组 |

首帧和运行时共用材质偏好。首次访问默认开启高级材质，系统要求降低透明度时自动关闭，用户手动选择优先。缺少 `backdrop-filter` 支持时锁定为实色。关闭材质保留强度，非法强度回退自然。系统要求减少动态效果时暂停界面动画和点触光感，系统偏好恢复后按原有选择显示。自动变化均不写入存储。

档案持久化只有 `earth.ma_profiles` 一个键，不存在 `ma_archives`。

非法持久化值回退默认；系统偏好触发的自动切换不写入 store。GE 的两条密钥逻辑键为 `ge_key_firms`、`ge_key_openai`，实际键是 `earth.ge_key_firms`、`earth.ge_key_openai`；MA 用户密钥实际键为 `earth.ma_key`。无前缀的 `ge_key_*` 是错误写法。

### GE 与 MA

- GE 由 `GE_LAYER_DEFS` 注册当前 14 层，`GE_LOADERS` 分发加载；Cesium 与 Three.js 舞台互斥。GE 需要 WebGL2，预览版不提供 GE。
- GE 另提供六种视觉风格、航线巡检、座舱跟随与检测视图，图层与视角状态可生成 `#ge_share=` 分享链接复原（分享链接 v1 按图层 id 编码，见 `LICENSE-NOTES.md` 第四节）。语音问答由 `GE_VOICE_TOOLS` 注册 21 个工具，并带数量自测断言。
- GE 图层状态按数组下标持久化于 `ge_layers_v2`；新增图层只能追加表尾，不得重排或删除既有项。
- MA 工具注册表 `MA_TOOLS` 当前有 15 个工具，包括九个气候工具、只读 `history_evidence`、`globe_fly_to`、`globe_mark_risk`、`globe_reset_view`、`profile_save`、`profile_query`。
- 默认研判由 `MA_DEFAULT_STEPS` 单一决定，依次为温度、空气、洪涝、气旋、地震、野火、灾害事件、SDG 八步；主版本与预览版同源。
- 城市综合风险只纳入 `assessment_status=rated` 且 `risk_level` 非空的成功项；无可评级项时为“证据不足”，不等于低风险。SDG 是国家背景，不参与城市评级；在线与样例不合并为实时结论。
- 洪涝流量预报当前不评级；空气使用完整 24 小时 PM2.5 均值，WAQI 的 US AQI 是指数而非浓度。冻结样例保留原始日期，不平移到今天。

### 数据模式

- `node serve.mjs --offline` 或 `GE_OFFLINE=1` 启用进程级样例模式；页面 `?offline=1` 经 `x-ge-mode:mock` 头影响本页 API 请求。
- 服务端 stub 只替换代理数据源，不放宽参数校验、白名单、契约、缓存或熔断；未覆盖请求返回失败语义，不伪造数据。
- 浏览器直连图层不受服务端离线桩约束，仍可能外联。只有以 `file://` 打开的单文件预览版保证零 HTTP/HTTPS 外联。

## 启动、API 与 Edge 命令

以下命令均在项目根目录执行。

```bash
# 主版本
node serve.mjs
# http://localhost:8787
# Windows: start.bat；macOS/Linux: start.sh

# 服务端离线演示
node serve.mjs --offline
curl http://localhost:8787/api/health

# 天气与汇率
curl 'http://localhost:8787/api/weather?city=beijing'
curl 'http://localhost:8787/api/weather?lat=39.9&lon=116.4'
curl http://localhost:8787/api/rates

# GE 代理
# /api/celestrak/:group  group: stations/visual/gps-ops/glo-ops/galileo/geo/starlink
# /api/launches  /api/cyclones
# /api/firms?west=&south=&east=&north=&day=1  /api/firms/status
# /api/voice/token（POST，x-ge-key）
# /api/fires/perimeters?west=&south=&east=&north=
# /api/route?kind=car|bike|foot&from=lon,lat&to=lon,lat
# /api/gtfs/:feed  /api/gbfs?system=

# 九条气候路由
# /api/climate/heat?city=beijing
# /api/climate/air?lat=39.9&lon=116.4
# /api/climate/flood?city=beijing
# /api/climate/cyclones?city=tokyo
# /api/climate/earthquakes?city=tokyo&radius=300&days=7
# /api/climate/wildfire?city=newyork
# /api/climate/disasters?city=beijing
# /api/climate/sdg?country=CHN
# /api/climate/status

# LLM 代理
# POST /api/llm/exchange  长期密钥换 30 分钟 HMAC 短期令牌；无密钥返回 demo 语义
# POST /api/llm/chat      Bearer 短期令牌、tools 往返、SSE 流式
```

### Supabase Edge Function 部署

当前没有 Supabase 本地配置文件，也没有集中端点配置。部署使用平台默认 JWT 网关；前端不会自动携带 Supabase JWT，不能把本地同源 API 的访问方式直接当作 Edge 访问方式。端点替换必须修改源码并验证，不存在通过本地配置统一替换端点的前提。

```bash
supabase functions deploy weather --project-ref <project-ref>
supabase functions deploy rates --project-ref <project-ref>
supabase functions deploy climate --project-ref <project-ref>
supabase functions deploy llm --project-ref <project-ref>

# 可选：通过 Supabase secrets 配置服务端密钥
supabase secrets set LLM_API_KEY=<secret> --project-ref <project-ref>
```

Edge 侧未捆绑 SDG 快照，`climate` 的 `sdg` 路由返回 `snapshot_missing`；其余八条气候路由可用。LLM 为可选部署，未配置密钥时 `exchange` 返回 demo 语义。

## 核心文件边界

| 路径 | 职责与修改约束 |
|---|---|
| `index.html` | 主前端全部 UI、CSS、Three.js 场景、GE、MA、状态与交互；改动前通读相关区段，关注全局状态 `S`、CSS 令牌和事件绑定 |
| `serve.mjs` | 静态托管、健康检查、离线桩、GE 专属代理、气候与 LLM 路由注册；出站 URL 经白名单和公网地址校验 |
| `supabase/functions/weather/core.mjs` | 天气核心；与 Node/Deno 共享，修改需两端验证 |
| `supabase/functions/weather/index.ts` | Deno 入口，仅包装核心逻辑 |
| `supabase/functions/rates/core.mjs` | 汇率核心及兜底；与 Node/Deno 共享 |
| `supabase/functions/rates/index.ts` | Deno 入口 |
| `supabase/functions/climate/core.mjs` | 九条气候路由、统一契约、阈值、缓存、熔断与快照注入；服务端密钥只从环境变量读取 |
| `supabase/functions/climate/index.ts` | Deno 入口；Edge 无 SDG 快照 |
| `supabase/functions/llm/core.mjs` | LLM 密钥交换、对话、provider/模型白名单、限流、SSE 与错误脱敏 |
| `supabase/functions/llm/index.ts` | 可选 Deno 入口 |
| `supabase/functions/shared/samples.mjs` | Node 与预览共用的样例签名匹配和重放实现 |
| `src/locales/` | 六语权威资源；改文案后运行 `npm run locales:build` 与 `npm run locales:check` |
| `data/china/places-v1.json` | 版本化地名及代表点，原始来源见 `work/check-place-sources.mjs` |
| `work/build-events.mjs` | 获取、对齐与核验四个历史事件包，`--check` 只读取本地资料 |
| `work/build-relief.mjs` | NOAA ETOPO1 数值降采样和地理位置校验 |
| `work/check-atlas.test.mjs` | 地名、同名歧义、事件回放与缺测语义 |
| `work/check-location-contract.mjs` | 在 Node 和 Deno 中检查每个代表点的请求与定位 |
| `work/gui-atlas.mjs` | 三个范围、时间轴、交互与单文件断网验收 |
| `data/samples/` | 冻结上游样例及 manifest，由 `work/build-sample-data.mjs` 录制，不手工伪造 |
| `data/climate/` | 版本化 SDG 快照；国家数量见快照 manifest |
| `work/build-standalone.mjs` | 单 HTML 预览构建器及内联预览运行时；产物模板由脚本维护 |
| `work/check-html.mjs` | 内联脚本语法、`AGENTS.md` 中引用的仓库路径、本地 markup 不变量检查 |
| `work/build-locales.mjs` | 由六语 JSON 确定性生成 `resources.generated.js` |
| `work/check-locales.mjs` | 六语键集、占位符、引用与生成漂移检查 |
| `work/check-offline.mjs` | 离线桩与预览运行时契约检查；预览段缺产物时跳过 |
| `work/gui-check.mjs` | 浏览器黑盒验收 runner（playwright，按 `--target` / `--grep` 选择用例） |
| `work/ui-audit.mjs` | UI 规范审计 runner（R1–R10 检查体，`--target=main|preview|all`、`--cells`、`--states`） |
| `work/ui-audit-orbit.mjs` | 日地视角专项审计 runner，复用同一 playwright 依赖 |
| `work/fixtures/backend-upstream.mjs` | `check:backend` 的上游夹具，提供确定性响应 |
| `work/fix-china-boundary.mjs` | 底图合规断言；不带 `--check` 时会联网重取 DataV 数据并重写 `index.html` 的 `data-geo`，不是只读命令 |
| `work/fetch-vendor.mjs` | 按锁定版本落地 vendor，维护逐文件 SHA-256 基线（`--check` 零网络复核、`--report-outdated` 只读版本差报告） |
| `work/fetch-planet-textures.mjs` | 日地视角写实行星贴图下载与 `--check` 校验（零依赖）；素材放 `assets/planets/` 而非 `vendor/`，因为 `fetch-vendor --check` 对 `vendor/` 做全目录孤儿检测 |
| `work/check-orbit.test.mjs` | 日地视角纯逻辑核心的 `node:test` 单测；不替代浏览器验收 |
| `work/pack.mjs` | 打包边界、疑似密钥、体积与 CRC 检查；不代替人工审查 |

## vendor 升级闸门

`npm run check:vendor:outdated` 是只读的版本差报告（查各库 registry 的 `latest` 版本与许可），**输出报告，不改版本、不改 lock、不下载**。判据：

- 只看版本号不构成升级依据；许可字段一旦与锁定值不同（例如上游从 MIT 改成 BSD-3-Clause），该命令以非 0 退出，必须先人工复核许可与兼容性。
- 网络不可达时逐库标 `n/a` 并整体非 0 退出，不静默通过。
- 真正的升级动作是「改 `LIBRARIES` 版本 → `node work/fetch-vendor.mjs --force` → `npm run verify`」，一次只能升一个库，并在提交信息里写清版本差与许可变化。

## 依赖分层

| 层 | 允许内容 | 入库 | 约束 |
|---|---|---|---|
| 仓库根 `package.json` | 仅 `scripts` 聚合命令 | 是 | `dependencies`/`devDependencies` 恒为空；`node serve.mjs` 在无 `npm install` 的干净 clone 上直接启动；`npm run verify` 内不得出现需要 `npm ci` 或联网的命令 |
| `work/gui/` | GUI 验收 runner 的 playwright 及其 lockfile | 是（`node_modules/` 忽略） | 唯一允许新增 npm 依赖的目录；安装命令 `cd work/gui && npm ci && npx playwright install chromium`；不进 `npm start` / `npm run verify` |
| `supabase/functions/shared/` | Node 与 Deno 共用的纯逻辑模块 | 是（`Dockerfile` 会 COPY） | 只依赖 Web 标准 API，禁 `node:` 前缀与 npm 包 |
| `vendor/` | 运行时浏览器库 | 是 | 沿用 `work/fetch-vendor.mjs` 的 SRI / SHA-256 基线，`--check` 零网络逐文件复核；不手工编辑 |
| `work/` | 测试、校验、录制、打包脚本 | 是 | 不进容器镜像（`Dockerfile` 未 COPY），不得把运行期共享模块放这里 |

新增任何依赖必须同时登记版本与许可（`vendor/VENDORS.md` 或本表 + lockfile），并保留可复现基线；不得新建其他依赖目录。

## 开发规约

- 最小化改动：只改任务相关文件，不顺手重构，不删除未授权文件。
- 保持单文件前端和共享 core 架构；共享 `core.mjs` 仅使用 Web 标准 API，不引入 Node/Deno 专有运行时 API。
- 新增数据源先登记 `DATA_SOURCES.md`，再实现代理、前端调用和归因；保留许可证与来源信息。
- 新增 GE 图层须同步注册 `GE_LAYER_DEFS`、`GE_LOADERS` 和对应 `geLoad*()`；只追加注册表，保留 `ge_layers_v2` 的下标兼容性。
- 新增 MA 工具通过 `maRegisterTool` 注册，提供 JSON Schema、参数校验、明确错误和六语文案；不得绕过工具注册表直调业务逻辑。
- 新增气候能力沿用统一契约，保留 `sources`、`as_of`、`disclaimer`、`assessment_status`、`data_mode`、`missing` 等字段；证据不足不得降级成低风险。
- 修改设置时同步 HTML 控件、事件处理、`store` 键、默认值、非法值回退和六语资源；密钥键名必须核对实际 `earth.` 前缀。
- 修改渲染器或材质时保留 WebGPU → WebGL2 → WebGLRenderer 与 TSL → GLSL 的真实降级顺序。
- 修改预览逻辑时同时考虑 stub 与 server 模式；不得在 server 透传分支剥离密钥或改变真实服务器语义。
- 构建产物、生成资源、模板和冻结数据不手工编辑；通过对应生成脚本重建。
- 涉及 UI、交互或渲染的改动须在目标浏览器实际验证；静态检查、类型检查或旧运行记录不等于功能验收。

## 密钥安全禁令

真实密钥值不得出现在源码、文档、日志、截图、样例与响应中，也不得发送到对应功能上游以外的任何目标；`.env` 内容不得被读取、展示、复制或转发，需要说明配置时只登记变量名与占位符（`.env.example`）。

- 用户密钥只在既有代码通路中流动：用户浏览器界面 → 本机代理 → 对应功能上游。
- 服务端密钥只从环境变量读取；录制样例时禁用密钥子源，拒绝录制 URL 含 token/key 形态参数的响应。
- 日志只允许 provider、模型、会话哈希等非敏感字段；上游错误出站前必须脱敏。

完整模型与发现泄露后的处置流程见 `SECURITY.md`。

## 验证范围

提交前运行 `npm run verify`。它串行检查六语文案、HTML、日地视角、国际化、后端、气候和模型工具、打包、异步逻辑、城市与事件数据、地形、代表点请求、离线行为、本地依赖与单文件预览漂移。串行执行可避免子进程端口冲突。浏览器验收和需原始资料的检查按改动范围另行运行。

```bash
# 一条门禁（提交前必跑）
npm run verify

# 文档改动后的基础验证
npm run validate

# 按改动范围选择的现有检查
npm run locales:check
npm run check:i18n
npm run check:vendor
npm run check:backend
npm run check:climate
npm run check:llm
npm run check:offline
npm run check:orbit
node work/fetch-planet-textures.mjs --check
node work/fetch-climate-data.mjs --check
node work/build-sample-data.mjs --check
node work/build-standalone.mjs --check
node work/fix-china-boundary.mjs --check
node work/pack.mjs --dry-run
node --test work/check-pack.mjs
# 城市、历史回放与交互动效浏览器验收，需 work/gui 下的 Playwright
npm run check:atlas:gui
# 浏览器 GUI 验收（日地视角分组）
node work/gui-check.mjs --target=main --grep "M-14"
```

- `npm run validate` 等于 `check-locales + check-html`，不是全量测试套件。
- `check-html` 的文档路径检查只覆盖 `AGENTS.md`，不遍历其他 Markdown；`README.md`、`SECURITY.md`、`DATA_SOURCES.md` 等文档的引用须另行人工核对。
- `check-html` 还检查内联与指定脚本语法及本地 markup 不变量，不等同于在线 W3C 校验或浏览器验收。
- `check:climate`、`check:llm` 默认只跑确定性单测；对应脚本不带 `--no-integration` 时才包含集成检查。
- `check:offline` 需要已存在的样例和预览产物；预览段缺产物时会跳过。
- `check:orbit` 只覆盖脱离 DOM 的插值数学、行星表、尺度与静态挂点；过渡连续性、交互锁、悬停与卡片等行为由 `work/gui-check.mjs` 的日地视角用例（M-140 起）在真实浏览器验证，依赖 `?orbit_debug=1` 白盒钩子。三条渲染管线对日地视角各有浏览器覆盖：原生 WebGPU（M-14x）、WebGL2 降级（M-149，以 `data-three` 区分于 WebGLRenderer）、WebGLRenderer + GLSL（预览镜像 P-030～P-032，与主版本共用同一组检查体）。
- `fetch-planet-textures.mjs --check` 零网络核对 `assets/planets/` 的 SHA-256 基线并做孤儿检测；缺 lock 时先运行不带 `--check` 的落地命令（需外网）。
- 打包前审阅 `--dry-run` 清单。打包器跳过环境文件、依赖目录、`.git/`、本地 Agent 状态、日志、常见私钥文件和 `work/ui-audit-*/` 测试目录。测试依赖清单随源码分发。PDF、PPTX 和其他临时资料仍需人工检查。
- 数量类结论（测试项数、预览体积、打包文件数）以对应命令的实际输出为准，文档不预置这些数值。

## 仓库与恢复

当前目录是 Git 仓库：分支 `master`，远端 `origin` 指向 GitHub 上的 `Urban-Climate-Risk-Sentinel`，`.gitignore` 已受跟踪，忽略本地 Agent 状态目录、`.env` / `.env.*`（保留 `.env.example`）、`*.log`、审计截图目录与 `node_modules/`。`git status`、`git log`、`git diff`、`git checkout`、`git archive` 均可用于复核与恢复；tracked 范围以 `git ls-files` 为准，忽略结果以 `git check-ignore -v <路径>` 为准，不在本文固定提交数或文件数。

删除或改写文件前先 `git status` 确认没有他人未提交改动，不使用 `git reset --hard`、`git clean -fd` 等破坏性命令清除未知状态；历史重写与 force push 属不可逆操作，须先取得确认。`.gitattributes` 保护依赖原始字节、数据文件行尾和地形二进制。`.zcodeignore` 不存在，本地 Agent 状态目录由 `.gitignore` 忽略。Supabase 本地配置当前不存在。
