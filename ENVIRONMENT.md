# 环境、接口与部署边界

本文说明城市气候风险哨兵当前的本机运行环境、配置、接口、依赖、数据目录和部署限制。项目入口见 [README.md](README.md)，操作步骤见 [QUICKSTART.md](QUICKSTART.md)。

## 1. 当前环境事实

- 应用根目录就是本文件所在目录。
- 当前目录是 Git 仓库：分支 `master`，远端 `origin` 指向 GitHub 上的 `Urban-Climate-Risk-Sentinel`，`.gitignore` 已受跟踪。没有 `supabase/config.toml` 等 Supabase 本地配置文件。`.gitattributes` 固定依赖原始字节、数据文件行尾和地形二进制。提交数与 tracked 文件数以 `git log`、`git ls-files` 输出为准。
- `package.json` 没有 npm `dependencies` 或 `devDependencies`，根目录没有 lockfile；运行与现有脚本无需 `npm install`。
- GUI 验收依赖单独装：`work/gui/package.json` + `work/gui/package-lock.json` 只声明 playwright（Apache-2.0，精确版本，要求 Node ≥ 20）。一次性安装 `cd work/gui && npm ci && npx playwright install chromium`；该依赖不参与 `npm start`、`npm run verify`，也不抬高主程序的 Node ≥ 18 基线。当前 `work/gui/node_modules/` 已安装，可直接运行三个 runner；未安装时它们给出安装指引并以退出码 2 结束，不裸抛 `MODULE_NOT_FOUND`。
- 当前未部署公网服务。本地服务器只监听 `127.0.0.1`，不监听所有网卡。

| 项目 | 当前要求或边界 |
|---|---|
| Node.js | ≥ 18；使用原生 `fetch`、`AbortSignal.timeout`、`http`、`fs`、`path` 等模块 |
| 操作系统 | Windows / macOS / Linux；分别提供 `start.bat` 与 `start.sh` |
| 浏览器 | 建议 Chrome / Edge ≥ 111、Firefox ≥ 115、Safari ≥ 17 |
| 三维渲染 | 主版本 WebGPU 优先、WebGL2 降级、最终 WebGL 回退；上帝视角另需 WebGL2 |
| 预览版 | 内联 `three.module.js` 的 WebGL 构建，不使用 WebGPU，不包含上帝视角 |
| 网络 | 在线功能需访问相应上游；服务端离线模式不覆盖浏览器直连图层 |
| 语音问答 | 实验性功能，另需 WebRTC 与麦克风权限，推荐桌面 Chrome / Edge |

## 2. 端口与启动

| 用途 | 默认端口 | 说明 |
|---|---:|---|
| 主版本本地服务器 | `8787` | 通过 `PORT` 覆盖；只绑定 `127.0.0.1` |
| 单 HTML 预览 | 无 | `file://` 不监听端口；HTTP 预览使用宿主服务器端口 |
| 样例录制工具 | `8897` | `work/build-sample-data.mjs` 内部子进程使用 |
| 离线检查工具 | `8898` | `work/check-offline.mjs` 内部子进程使用 |
| 气候 / LLM 集成检查 | `8899` | 对应检查脚本内部子进程使用 |

```bash
# 主版本
node serve.mjs
npm start

# 服务端代理使用冻结样例
node serve.mjs --offline
npm run start:offline

# 更换端口
PORT=8791 node serve.mjs

# 健康检查
curl http://localhost:8787/api/health
```

Windows 可双击 `start.bat`，macOS / Linux 可执行 `./start.sh`。启动脚本会检查 Node 版本，就绪后打开 `http://localhost:<port>`。

`Dockerfile` 与 `docker-compose.yaml` 仅作为构建示例保留。当前服务器绑定容器内环回地址，Docker 端口发布不能直接使其从宿主机访问；容器化不是已验证的本机访问路径。

## 3. 环境变量

### 3.1 本地服务器与共享核心

所有变量均可选。`serve.mjs` 启动时会读取本目录的 `.env`（若存在），仅填充进程环境中尚未定义的变量；`GE_NO_ENV=1` 可跳过加载。`.env.example` 只提供空值模板。

| 变量 | 当前作用 | 默认或未配置时 |
|---|---|---|
| `PORT` | 本地服务器端口 | `8787` |
| `ALLOWED_ORIGIN` | 天气、汇率、气候、LLM 核心的 CORS 允许来源；部署时应收紧为站点 Origin | `*` |
| `GE_OFFLINE=1` | 进程级样例模式，服务端代理不访问上游；等价 `node serve.mjs --offline` | 未设置，在线模式 |
| `GE_RECORD_SAMPLES=1` | 构建期录制公开上游响应到 `data/samples/`，并自动禁用密钥子源 | 未设置 |
| `GE_NO_ENV=1` | 跳过 `.env` 自动加载，用于确定性自测 | 未设置 |
| `CLIMATE_FIRMS_MAP_KEY` | 服务端持有的 NASA FIRMS MAP_KEY，用于野火热点子源 | 未配置则跳过该子源 |
| `CLIMATE_WAQI_TOKEN` | 服务端持有的 WAQI token，用于空气质量备源 | 未配置则跳过该备源 |
| `LLM_PROVIDER` | `deepseek` / `glm` / `kimi` / `qwen` / `siliconflow` | `deepseek` |
| `LLM_API_KEY` | 所选服务商的 API Key，仅在服务端内存中用于上游调用 | 未配置则 `/api/llm/exchange` 返回 demo 语义 |
| `LLM_MODEL` | 指定 provider 白名单内的模型 | provider 默认模型；非法值回退默认 |
| `LLM_BASE_URL` | 服务端环境密钥场景的自定义公网 HTTP/HTTPS 网关 | provider 默认网关 |
| `SUPABASE_URL` | `.env.example` 中的占位变量，当前代码未读取 | 不生效 |
| `SUPABASE_ANON_KEY` | `.env.example` 中的占位变量，当前代码未读取 | 不生效 |

`LLM_BASE_URL` 只影响使用服务端环境密钥的配置解析，且必须通过公网地址校验；用户自带密钥场景禁止自定义 base。它不是前端 API 地址，也不能替换天气、汇率、气候或 LLM 的同源 `/api/*` 端点。

页面 `?offline=1` 不是环境变量：它让本页 `/api/*` 请求携带 `x-ge-mode: mock`，只影响当前页面。上帝视角的浏览器直连图层不受该开关约束。

### 3.2 密钥边界

- 不要把真实密钥写入源码、文档、日志、样例或 `.env.example`。
- `.env` 由仓库 `.gitignore` 忽略，当前不受跟踪（可用 `git check-ignore -v .env` 复核）；但忽略规则不构成密钥保护边界——真实密钥仍严禁写入 `.env` 以外的任何文件，`.env.example` 只登记变量名，提交前必须核对 `git status` 与 `git diff --staged`。
- 气候服务端密钥只从环境变量读取，不提供界面填写入口；未配置时对应子源跳过，路由仍返回明确状态。
- 上帝视角的 FIRMS / OpenAI 密钥和智能体的用户密钥可由使用者在界面填写，保存在本机浏览器 `localStorage`，仅经请求头交给本地代理。代理不记录、不回传这些长期密钥。
- LLM 先通过 `/api/llm/exchange` 换取 30 分钟 HMAC 短期令牌，再以 Bearer 令牌调用 `/api/llm/chat`。服务端环境密钥与用户自带密钥是两条独立通道。

## 4. 本地接口

以下路径由 `serve.mjs` 提供。静态站点或 Edge 托管不会自动获得这些同源路径，部署时需另行映射或修改源码。

| 方法与路径 | 当前说明 |
|---|---|
| `GET /` | 静态托管主版本、本地依赖与数据文件 |
| `GET /api/health` | 返回 `ok`、`service`、`mode`、`effective`、Node 版本、运行时长、样例城市与采集时间等；预览运行时用它识别主版本服务器 |
| `GET /api/weather?city=<id>` 或 `?lat=&lon=` | 天气代理；支持八城 id 或合法经纬度 |
| `GET /api/rates` | 以 CNY 为基准的汇率代理 |
| `GET /api/climate/heat` | 极端温度 |
| `GET /api/climate/air` | 空气质量 |
| `GET /api/climate/flood` | 洪涝流量预报，当前不评级 |
| `GET /api/climate/cyclones` | 活跃气旋 |
| `GET /api/climate/earthquakes` | 地震事件 |
| `GET /api/climate/wildfire` | 野火周界与可选热点 |
| `GET /api/climate/disasters` | 灾害事件聚合 |
| `GET /api/climate/sdg?country=<ISO>` | 本地 SDG 国家背景快照，不参与城市评级 |
| `GET /api/climate/status` | 数据源健康与熔断状态；不发上游请求，不返回风险等级 |
| `POST /api/llm/exchange` | 长期密钥换 30 分钟短期令牌；无密钥返回 demo 语义 |
| `POST /api/llm/chat` | OpenAI 兼容对话、tools 往返与 SSE 流式；需 Bearer 短期令牌 |
| `GET /api/celestrak/<group>` | 卫星 TLE；组名受白名单约束 |
| `GET /api/launches` | 火箭发射 |
| `GET /api/cyclones` | 活跃气旋 GE 数据 |
| `GET /api/fires/perimeters?west=&south=&east=&north=` | 火线周界 |
| `GET /api/route?kind=&from=&to=` | 导航路线 |
| `GET /api/gtfs/<feed>` | 公交 GTFS-RT |
| `GET /api/gbfs?system=` | 共享单车 GBFS |
| `POST /api/voice/token` | 请求头 `x-ge-key` 携带用户密钥，换取语音临时令牌 |
| `GET /api/firms` · `GET /api/firms/status` | 请求头 `x-ge-key` 携带用户 MAP_KEY，查询热点或配额状态 |

气候路由的成功响应统一包含 `ok`、工具、城市或几何、评级状态、风险等级、证据、来源、时间、数据模式与免责声明。失败响应区分参数错误、源不可达、快照缺失、超时和熔断等语义。离线重放只替换数据源，不放宽校验与契约。

## 5. 单 HTML 预览运行时

预览文件为 `offline-preview/城市气候风险哨兵-离线预览.html`，由 `work/build-standalone.mjs` 生成。运行时代码位于该脚本的 `RUNTIME_JS`，模式判定如下：

1. `file://` 直接打开时，离线预览使用内联名录、历史事件、地形、图表及冻结样例。天气、汇率、气候和 LLM 执行同源核心，LLM 路由剥离密钥请求头并使用本地规则。点击外部资料链接需联网。
2. HTTP(S) 先请求同源 `/api/health`。仅当响应 `ok` 且 `service === 'earth-showroom'` 时进入 server 模式。
3. server 模式下，所有请求经 `RAW_FETCH` 透传真实服务器，包括 `/api/llm/*`；不会应用 stub 的 LLM 密钥剥离。
4. 静态托管探测失败、超时或返回不匹配时进入 stub，使用内联样例；样例未覆盖的上游返回不可达。

因此，预览版是否调用真实 LLM 取决于打开方式与宿主服务器，不能概括为“一律本地”。预览版始终不使用 WebGPU，也不包含上帝视角；构建禁用了 CDN 回退链。以 `file://` 打开时保证零 HTTP/HTTPS 外联。

## 6. 依赖与本地运行时

项目运行本身没有 npm 安装依赖（根 `package.json` 依赖字段为空）。第三方浏览器运行时已放在 `vendor/`，版本与 SHA-256 基线见 `vendor/vendor-lock.json` 和 `vendor/VENDORS.md`。唯一的 npm 依赖在 `work/gui/`（GUI 验收用 playwright，独立 package.json + lockfile），不参与运行链路。

| 依赖 | 当前版本 | 本地路径 | 许可 |
|---|---:|---|---|
| three.js | 0.185.0 | `vendor/three/0.185.0/` | MIT |
| Cesium | 1.124.0 | `vendor/cesium/1.124.0/Build/Cesium/` | Apache-2.0 |
| satellite.js | 6.0.2 | `vendor/satellite.js/6.0.2/` | MIT |
| pbf | 3.3.0 | `vendor/pbf/3.3.0/` | MIT |
| i18next | 27.2.7 | `vendor/i18next/27.2.7/` | MIT |
| auto-animate | 0.10.2 | `vendor/auto-animate/0.10.2/` | MIT |
| uPlot | 1.6.32 | `vendor/uplot/1.6.32/` | MIT |

主版本优先从本地加载。部分既有库保留同版本 CDN 回退。i18next 和 uPlot 仅从本地载入，图表不可用时保留时间轴和数字读数。预览版内联所需代码，禁用 CDN 回退。

日地视角的写实行星贴图不属于第三方代码依赖：8 个贴图文件与 `planet-textures-lock.json` 落在 `assets/planets/`，由 `work/fetch-planet-textures.mjs` 落地并通过 `--check` 做零网络 SHA-256 复核，因此不放进 `vendor/`（`fetch-vendor --check` 会对 `vendor/` 做全目录孤儿检测）。

```bash
npm run check:vendor
node work/fetch-vendor.mjs --check
```

六语权威资源位于 `src/locales/`，`resources.generated.js` 由 `npm run locales:build` 确定性生成，不手工编辑。

## 7. 数据目录与产物

| 路径 | 内容与用途 |
|---|---|
| `index.html` 的 `data-cities` | 八个重点城市展签数据 |
| `index.html` 的 `data-capitals` | 全球首都名称与经纬度 |
| `data/china/places-v1.json` | 34 个分组的代表点及别名。新地点的天气与研判请求复用现有 `lat`、`lon` 参数 |
| `data/events/manifest.json` | 版本化索引，链接同目录四个 UTC 逐小时事件包。服务端无需新增代理 |
| `data/relief/etopo1-8m.bin` | 应按原字节提供的 gzip 压缩数据，浏览器通过 DecompressionStream 读取。无需额外设置 Content-Encoding。不可用时显示原矢量地球 |
| `index.html` 的 `data-geo` | 地球底图内联 GeoJSON；不是独立数据目录 |
| `data/samples/manifest.json` | 冻结样例清单与采集时间 |
| `data/samples/upstream/` | 按上游格式保存的冻结响应 |
| `data/climate/sdg-indicators-v1.json` | 本地版本化 SDG 指标快照 |
| `assets/planets/` | 日地视角写实行星贴图 8 件 + `planet-textures-lock.json`（SHA-256 基线，构建期落地） |
| `offline-preview/城市气候风险哨兵-离线预览.html` | 单 HTML 预览生成产物 |
| `offline-preview/README.md` | 预览目录生成说明 |

样例保留原始采集日期，不代表当前观测。气象点位按四位小数匹配，未命中的查询不会返回最近城市的样例。带有独立来源与时间的历史事件包只用于回顾。详见[名录与历史事件](data/ATLAS.md)。

## 8. 验证与构建命令

`package.json` scripts 是当前权威：

```bash
npm run validate          # check-locales + check-html
npm run locales:build     # 生成 resources.generated.js
npm run locales:check     # 六语资源与生成漂移
npm run check:atlas       # 城市名录、案例、比较和导出
npm run check:locations   # 全部地点的天气与气候请求
npm run check:relief      # 地形数值与位置
npm run check:preview     # 预览构建一致性
npm run check:i18n        # i18n 单元测试
npm run check:vendor      # 依赖基线
npm run check:offline     # 离线与预览运行时
npm run check:backend     # 后端回归
npm run check:climate     # 气候单元检查，不含联网集成
npm run check:llm         # LLM 单元检查，不调用真实密钥
npm run fetch:vendor      # 重新落地依赖，需要网络
npm run sample:data       # 重新录制样例，需要网络
npm run build:preview     # 检查六语资源并生成预览 HTML
```

补充检查：

```bash
node work/build-sample-data.mjs --check
node work/build-standalone.mjs --check
node work/fetch-climate-data.mjs --check
node work/fix-china-boundary.mjs --check
node work/check-html.mjs
node --test work/check-pack.mjs
```

`npm run validate` 中的文档路径检查只覆盖 `AGENTS.md`，不遍历其他 Markdown。其他文档的路径与链接必须单独核对。浏览器功能仍需实际打开页面验证，静态检查不能替代。

## 9. 部署边界

### 9.1 静态托管与同源网关

主版本不是可直接双击打开的静态页面。部署静态前端时，需要同时提供下列同源能力，或修改 `index.html` 中的端点：

- `/api/weather` 与 `/api/rates`：当前由源码级常量 `WEATHER_ENDPOINT`、`RATES_ENDPOINT` 固定为同源相对路径。替换为 Edge 或其他地址是**源码级修改**，环境变量不会自动改变它们。
- `/api/climate/*`：前端同样请求同源路径。可使用同源网关转发到本地服务或另行实现，也可修改源码端点。
- `/api/llm/*`：前端请求同源 `/api/llm/exchange` 与 `/api/llm/chat`。同样需要同源网关或源码级端点替换。
- `/api/health`：预览版据此判断是否透传真实服务器。网关返回必须保持 `ok: true` 且 `service: 'earth-showroom'`，否则 HTTP 预览会回退到内联样例。

仅上传 `index.html` 和 `vendor/` 只能提供部分界面；天气、汇率、气候和 LLM 不会因为静态托管而自动可用。

### 9.2 Supabase Edge Function

当前没有 `supabase/config.toml`，也没有集中端点配置。平台默认使用 JWT 网关，而前端不会自动获得或携带 Supabase JWT，因此本地同源 `/api/*` 的访问方式不能直接套用到 Edge 地址。

可部署的现有函数为 `weather`、`rates`、`climate`、`llm`：

```bash
supabase functions deploy weather --project-ref <project-ref>
supabase functions deploy rates --project-ref <project-ref>
supabase functions deploy climate --project-ref <project-ref>
supabase functions deploy llm --project-ref <project-ref>
```

部署前必须明确并验证以下事项：

- 前端端点需要源码替换，或由同源网关完成路径映射。
- Edge 网关鉴权需要明确配置；前端不会自行签发 Supabase JWT。
- `ALLOWED_ORIGIN` 只控制 CORS 响应，不等于鉴权或网关放行。
- Edge 侧未捆绑 SDG 快照，`climate` 的 `sdg` 路由返回 `snapshot_missing`；其余八条气候路由可用。
- 部署单个函数不会同时部署静态站点、其他函数、数据库或 Secrets，也不等于整站上线。
- LLM 为可选函数；未配置 `LLM_API_KEY` 时 `exchange` 返回 demo 语义。Secrets 需在部署平台单独配置。

### 9.3 浏览器直连与离线

`--offline` / `GE_OFFLINE=1` 只保证服务端代理不访问上游；`?offline=1` 只影响本页 `/api/*`。USGS、nowCOAST、GIBS、风场、数据中心、大坝等浏览器直连图层仍可能外联。只有以 `file://` 打开的单 HTML 预览版保证零 HTTP/HTTPS 外联。

## 10. 项目文档与可选分发产物

当前项目文档与生成产物包括：

- [README.md](README.md)：项目唯一入口。
- [QUICKSTART.md](QUICKSTART.md)：五分钟操作指南。
- [ENVIRONMENT.md](ENVIRONMENT.md)：本文。
- [AGENTS.md](AGENTS.md)：工程架构与开发约定。
- [SELF-OWNED.md](SELF-OWNED.md)：保留自研清单与更换开源实现的判据。
- [SECURITY.md](SECURITY.md)：安全与密钥边界。
- [DATA_SOURCES.md](DATA_SOURCES.md)：数据源与归因。
- [LICENSE-NOTES.md](LICENSE-NOTES.md)：许可与资产变更。
- [MAP-COMPLIANCE-NOTES.md](MAP-COMPLIANCE-NOTES.md)：底图地理数据说明。
- `offline-preview/`：预览 HTML 及其生成说明。

需要预览可选分发 ZIP 时，只运行：

```bash
node work/pack.mjs --dry-run
```

文件清单和压缩大小以命令实际输出为准。`npm run pack` 会创建 ZIP，并跳过 `.git/`、`node_modules/`、本地 Agent 状态、环境文件（保留 `.env.example`）、日志、常见私钥文件和界面验收的生成目录。`work/gui/` 仅保留依赖清单、锁文件与忽略规则。请先通过 `--dry-run` 复核完整清单，尤其留意临时文档、PDF 和 PPTX。
