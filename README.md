# 城市气候风险哨兵

城市气候风险哨兵是一个本地优先的三维地球应用。转动地球选城，查看当前天气与多灾种证据，或在历史事件里逐小时比较城市、模型与官方记录。适合课堂演示、公开资料核对和研究入门。

应用用于信息展示、演示与研究辅助，不提供实时预警或生产级服务保障。天气、灾害和卫星图层取决于上游数据可用性；冻结样例保留原始采集时间，不应作为当前观测或真实决策依据。

## 核心能力

- **城市探索**提供精选八城、193 个世界首都和中国全境三个入口。中国全境可按 34 个省级行政区下钻至 418 个代表点，支持中文、拼音、首字母与常用别名检索。精选八城与这些代表点都能发起研判，北京共用原有档案。香港和澳门另有可放大选点的局部位置图。
- **事件回放**内置河南特大暴雨、京津冀高温、台风“摩羯”和台风“海贝思”。拖动逐小时时间轴可联动地球、太阳方向、城市读数及台风路径。支持固定时刻比较、逐源查证、CSV 导出和回放链接。也可在气候智能体中输入“回放郑州和新乡 2021年7月20日17时”。详见[口径与复现方法](data/ATLAS.md)。
- **三维地球与日地视角**保留自转、缩放、城市展签、天气与汇率、太阳与公转轨道演示。设置中的地形起伏基于 NOAA ETOPO1，可随时关闭。
- **气候风险工具箱**：提供极端温度、空气质量、洪涝、气旋、地震、野火、灾害事件七类风险工具，以及 SDG 国家背景和源健康状态接口。响应统一携带证据、来源、时间、数据模式和免责声明。
- **多智能体研判**：按“规划 → 工具调用 → 证据校验 → 风险简报”执行，默认覆盖七类灾种与 SDG 背景。综合等级只采用已评级且有明确等级的风险项；证据不足不等同于低风险，SDG 背景不参与城市评级。
- **上帝视角**：在主版本中以 Cesium 影像地球叠加卫星、灾害、气象、交通等图层，并提供视觉风格切换、航线巡检与座舱跟随等视角能力。该功能需要 WebGL2，部分图层由浏览器直接访问上游。
- **多语言与可访问性**：支持阿拉伯文、中文、英文、法文、俄文、西班牙文；阿拉伯文自动启用 RTL。支持键盘操作、状态播报、减少动效偏好和风险的颜色／形状／文字三重编码。
- **结果留存与导出**：研判档案、信标风险标记和简报保存在本机浏览器，可复制、下载或打印简报；上帝视角的图层与视角状态可生成 `#ge_share=` 分享链接复原。

## 主版本与单 HTML 预览版

| 项目 | 主版本 | 单 HTML 预览版 |
|---|---|---|
| 入口 | `index.html`，必须经本地服务器打开 | `offline-preview/城市气候风险哨兵-离线预览.html` |
| 打开方式 | `node serve.mjs` 后访问 `http://localhost:8787` | 可直接以 `file://` 打开，也可经 HTTP 打开 |
| 渲染 | Three.js `WebGPURenderer` 优先；失败后尝试 WebGL2，最终回退 `WebGLRenderer` | 构建时内联 `three.module.js` 的 WebGL 构建，不使用 WebGPU |
| 大气与晨昏线 | TSL 节点材质优先，GLSL 兜底 | 使用预览版内联 WebGL 构建与 GLSL 路径 |
| 名录与历史事件 | 读取本地名录与事件索引，按需载入各事件数据 | 内联全部名录、事件、台风定点、地形和图表库，可断网使用 |
| 当前天气与研判 | 在线访问公开数据源，离线模式重放 `data/samples/` | 双击打开时使用冻结样例。通过 HTTP 打开时先探测主版本 `/api/health` |
| HTTP 预览行为 | 由本地服务器提供全部 `/api/*` | 识别到主版本服务器后，`/api/*` 通过 `RAW_FETCH` 透传真实服务器，**包括 `/api/llm/*`**；探测失败则使用内联样例与本地 LLM 语义 |
| 上帝视角 | 支持，需 WebGL2 | 不包含 |
| 维护方式 | 源码入口 | `work/build-standalone.mjs` 的生成产物，不手工编辑 |

事件资料有独立时间轴，不会写入当前风险档案。离线天气样例覆盖精选八城，其他地点会标明缺口，不会借用相邻城市的天气。全球事件资料仍可按位置过滤。预览版内联天气、汇率、气候与 LLM 核心代码以及 SDG 快照，保留同样的参数校验、白名单和风险契约。

主版本无 LLM 密钥或上游调用失败时，会明确降级到本地规则规划器。预览版经 HTTP 连接主版本时，LLM 行为由真实服务器及其密钥配置决定，不能据此断定预览版始终使用本地规划。

## 快速开始

要求 Node.js ≥ 18。根 `package.json` 没有 `dependencies`、`devDependencies` 或 lockfile，主版本与全部检查脚本无需执行 `npm install`。唯一例外是 `work/gui/` 的浏览器验收 runner：一次性执行 `cd work/gui && npm ci && npx playwright install chromium`（playwright 要求 Node ≥ 20，不抬高主程序的 Node ≥ 18 基线，也不进入 `npm start` 与 `npm run verify`）。

```bash
# 在主版本根目录执行
node serve.mjs

# 可选：服务端代理使用冻结样例
node serve.mjs --offline

# 检查当前服务模式
curl http://localhost:8787/api/health
```

Windows 可双击 `start.bat`，macOS / Linux 可执行 `./start.sh`；两者均支持 `--offline`。服务器只监听 `127.0.0.1`，默认端口为 `8787`，可通过 `PORT` 覆盖。

单 HTML 预览版无需 Node，直接打开：

```text
offline-preview/城市气候风险哨兵-离线预览.html
```

经 HTTP 打开预览版时，使用：

```text
http://localhost:8787/offline-preview/城市气候风险哨兵-离线预览.html
```

需要断网使用时，双击[单文件预览](offline-preview/城市气候风险哨兵-离线预览.html)。页面在 `file://` 下不主动发起 HTTP 或 HTTPS 请求。点击地名、数据源和官方记录的外部链接需要网络。主版本的 `--offline` 或 `GE_OFFLINE=1` 仅约束服务端代理，`?offline=1` 仅影响本页的 `/api/*` 请求。上帝视角中的浏览器直连图层仍可能外联。

五分钟操作步骤见 [QUICKSTART.md](QUICKSTART.md)；完整环境、接口和部署边界见 [ENVIRONMENT.md](ENVIRONMENT.md)。

## 渲染与兼容性

主版本渲染器按以下顺序尝试：

1. 浏览器支持 `navigator.gpu` 且初始化成功时，使用 Three.js `WebGPURenderer`。
2. WebGPU 不可用时，尝试以 WebGL2 上下文运行 `WebGPURenderer` 的 `forceWebGL` 模式。
3. 仍不可用时，回退到传统 `WebGLRenderer`；全部失败则显示明确错误。

大气光晕与晨昏线在 TSL 可用时使用节点材质，否则使用 GLSL 材质。WebGPU 是否可用取决于浏览器、操作系统、显卡和驱动，不能只凭浏览器版本判断。

建议使用 Chrome / Edge ≥ 111、Firefox ≥ 115 或 Safari ≥ 17。上帝视角另需 WebGL2；实验性语音问答另需 WebRTC 与麦克风权限，当前注册 21 个语音工具。桌面宽度 ≥ 1024px 时采用全屏星空舞台与右侧悬浮面板，窄屏使用上下布局。

## 设置与本地存储

设置面板提供以下当前选项：

| 设置 | 可选值 |
|---|---|
| 分辨率 | 50% / 75% / 100% / 125% |
| 目标帧率 | 不限制 / 30 / 60 / 120 FPS |
| 大气光晕 | 开 / 关 |
| 黄昏线 | 开 / 关 |
| 显示太阳 | 开 / 关；只控制太阳本体，不改变光照方向 |
| 上帝视角 | 开 / 关；主版本且支持 WebGL2 时可用 |
| 动态效果 | 开 / 关。系统开启「减少动态效果」时自动暂停 |
| 高级材质 | 开 / 关。浏览器不支持实时背景模糊时锁定为实色 |
| 材质强度 | 真实 / 自然（默认） / 柔和 |
| 浅色模式 | 开 / 关 |
| 地形起伏 | 开 / 关。可用时默认显示，浏览器无法解压时保留矢量地球 |
| 写实行星贴图 | 开 / 关。主版本日地视角使用，素材取自 `assets/planets/`，离线预览版不内置 |

在「设置 → 外观」中选择材质。真实保留较多背景细节，自然兼顾透色与文字清晰度，柔和进一步模糊背景。未手动选择时，高级材质跟随系统的降低透明度偏好。开启高级材质和动态效果后，按下玻璃表面的按钮可在接触处看到短暂光晕。拖动地球或时间轴时不会触发。

设置存储使用物理 `localStorage` 的 `earth.*` 前缀，例如 `earth.res`、`earth.fps`、`earth.atmo`、`earth.term`、`earth.sun`、`earth.godseye`、`earth.anims`、`earth.glass`、`earth.glassLevel`、`earth.light`、`earth.ptex`；语言选择使用 `earth.lang`。上帝视角与智能体另有会话与偏好键，同样带 `earth.` 前缀：`earth.ge_style`、`earth.ge_starlink`、`earth.ge_radar_alpha`、`earth.ge_imagery_date`、`earth.ge_route_kind`、`earth.ge_cockpit`、`earth.ge_detect`、`earth.ge_tour`、`earth.ma_provider`、`earth.ma_tts`，以及承载研判档案的 `earth.ma_profiles`。隐私模式或存储配额异常时静默跳过持久化。清除站点数据可重置设置、分享用图层状态与研判档案。

## 目录结构

```text
.
├── index.html                         主版本前端，业务 CSS/JS 与数据内联
├── serve.mjs                          本地静态服务、API 代理、健康检查与样例重放
├── start.bat / start.sh               跨平台启动脚本
├── package.json                       当前 scripts 与 Node 版本要求
├── .env.example                       环境变量空值示例
├── .gitignore                         本地状态、环境与日志忽略规则
├── offline-preview/                   单 HTML 预览版生成目录
├── vendor/                            本地第三方运行时与供应链基线
├── src/locales/                       六语 JSON 与 resources.generated.js
├── data/china/                        中国全境名录与 cn-division 许可
├── data/events/                       历史事件索引、模型时序与 JMA 最佳路径
├── data/relief/                       NOAA ETOPO1 降采样高程与水深
├── data/ATLAS.md                      代表点、证据口径、复现与维护
├── data/climate/                      SDG 指标快照
├── data/samples/                      冻结样例、manifest 与上游格式快照
├── assets/planets/                    日地视角写实行星贴图与 SHA-256 基线
├── supabase/functions/                天气、汇率、气候、LLM 与共享核心
├── work/                              校验、构建、录制与打包工具
├── work/fixtures/                     check:backend 的上游夹具
├── work/gui/                          GUI 验收 runner 的 playwright 依赖与 lockfile
├── Dockerfile / docker-compose.yaml   可选容器构建示例
├── README.md                          项目入口
├── QUICKSTART.md                      五分钟上手
├── ENVIRONMENT.md                     环境、接口与部署边界
├── AGENTS.md                          工程说明
├── SECURITY.md                        密钥与安全边界
├── SELF-OWNED.md                      保留自研清单与更换开源实现的判据
├── DATA_SOURCES.md                    数据源、许可与归因
├── LICENSE-NOTES.md                   第三方许可与资产变更记录
└── MAP-COMPLIANCE-NOTES.md            底图地理数据说明
```

当前目录是 Git 仓库：分支 `master`，远端 `origin` 指向 GitHub 上的 `Urban-Climate-Risk-Sentinel`，`.gitignore` 已受跟踪并忽略 `.env`、`*.log`、`work/ui-audit-*/`、本地 Agent 状态目录与 `node_modules/`。提交历史、tracked 范围与可恢复性一律以 `git log`、`git ls-files`、`git check-ignore` 的实际输出为准，不在本文固定。`.gitattributes` 保持依赖文件的上游字节和历史数据的 LF 行尾。当前没有 Supabase 本地配置（`supabase/config.toml`）。忽略规则不等于密钥保护已经完成，提交前仍需核对 `git status` 与 `git diff --staged`。

## 验证与构建

`package.json` 的 scripts 是当前命令权威：

```bash
npm start                   # node serve.mjs
npm run start:offline       # node serve.mjs --offline
npm run validate            # check-locales + check-html
npm run verify              # 串行检查，含名录、事件、代表点、地形和预览漂移
npm run locales:check       # 六语键、占位符、引用与生成漂移
npm run locales:build       # 确定性生成 resources.generated.js
npm run check:i18n          # i18n 单元测试
npm run check:orbit         # 日地视角纯逻辑单测
npm run check:vendor        # 本地依赖 SHA-256 与孤儿文件检查
npm run check:vendor:outdated # 只读版本差报告：不改版本、不改 lock、不下载
npm run check:offline       # 离线与预览运行时检查
npm run check:backend       # 后端确定性回归
npm run check:climate       # 不访问上游的气候单元检查
npm run check:llm           # 不调用真实密钥的 LLM 单元检查
npm run check:atlas         # 名录、事件、缺测、差值和 CSV
npm run check:locations     # 本地替身核验全部代表点发出的查询坐标
npm run check:events        # 校验事件与本地包哈希
npm run check:relief        # 核对地形网格与关键位置
npm run build:preview       # 校验数据后重建单 HTML 预览产物
npm run check:preview       # 只比较生成物，保留现有文件
npm run check:atlas:gui     # 需 work/gui 依赖，含断网测试
npm run pack                # 生成分发 ZIP（先跑 --dry-run 审阅清单）
npm run fetch:vendor        # 重新落地依赖，需要网络
npm run fetch:planets       # 下载日地视角写实贴图，需要网络
npm run sample:data         # 重新录制冻结样例，需要网络
```

其他常用检查：

```bash
node work/fix-china-boundary.mjs --check
node work/build-standalone.mjs --check
node work/build-sample-data.mjs --check
node work/fetch-climate-data.mjs --check
node --test work/check-pack.mjs
```

`npm run validate` 等价于 `node work/check-locales.mjs && node work/check-html.mjs`。其中 `check-html` 会检查内联脚本语法、markup 不变量，以及 `AGENTS.md` 中引用的仓库路径；它**不遍历其他 Markdown**，其他文档的链接与路径仍需单独核对。

测试数量、文件数、产物大小等易漂移信息一律以相关命令的实际输出为准。浏览器调试入口包括 `?ge_debug`（暴露 `window.__GE` 与自检面 `window.__GE_TEST`）、`?ma_debug`（暴露 `window.__MA`，含 `selfTest()`）和 `window.__earthI18n.selfTest()`；静态检查不代表浏览器功能验收。

## 可选分发 ZIP

只预览清单与预计大小，不写入文件：

```bash
node work/pack.mjs --dry-run
```

文件清单和体积以命令输出为准。正式执行 `npm run pack` 前，先审阅 `--dry-run` 列出的文件。打包器会检查地点、四个事件、地形、图表库和其他必需文件，同时校验疑似密钥、体积上限和 ZIP CRC。`.git/`、依赖目录、环境文件（保留 `.env.example`）、本地 Agent 状态、日志、常见私钥文件、`work/ui-audit-*/` 及 GUI 生成物会自动跳过。请另行确认临时文档、PDF 和 PPTX 的归属。

## 许可证

本项目自有代码与文档采用 [MIT 许可证](LICENSE)（版权人：宋博睿）授权，允许使用、复制、修改、合并、发布、分发、再许可与销售，条件是保留版权声明与许可声明。

以下内容不在本项目 MIT 授权范围内，须分别遵循各自条款：

- `vendor/` 下的第三方库（Three.js、Cesium、satellite.js、pbf、i18next、auto-animate）及其随附 `LICENSE`；从 `gods-eye-view` 移植的代码段仍受其上游 MIT 约束并保留署名注释。
- 数据源与素材：逐源许可与屏显归因见 [DATA_SOURCES.md](DATA_SOURCES.md) 与 [LICENSE-NOTES.md](LICENSE-NOTES.md)，例如 Open-Meteo（CC BY 4.0）、OpenStreetMap 派生数据（ODbL 1.0）、Solar System Scope 行星贴图（CC BY 4.0）。

上述第三方义务不因本项目选择 MIT 而改变；去除或改写第三方署名不视为 MIT 授权所允许的行为。

## 文档索引

- [LICENSE](LICENSE)：本项目自有代码的 MIT 许可证正文。
- [QUICKSTART.md](QUICKSTART.md)：主版本、`file://` 预览、HTTP 预览、设置与故障。
- [ENVIRONMENT.md](ENVIRONMENT.md)：环境变量、端口、接口、依赖、数据目录和部署边界。
- [AGENTS.md](AGENTS.md)：工程架构与开发约定。
- [SELF-OWNED.md](SELF-OWNED.md)：保留自研清单、不可外迁判据与“该换就换”的反例。
- [SECURITY.md](SECURITY.md)：密钥处理、本地服务与分发安全。
- [DATA_SOURCES.md](DATA_SOURCES.md)：逐源数据、许可、归因和密钥模型。
- [LICENSE-NOTES.md](LICENSE-NOTES.md)：第三方许可与资产变更记录。
- [MAP-COMPLIANCE-NOTES.md](MAP-COMPLIANCE-NOTES.md)：底图地理数据整改与检查边界。
- [vendor/VENDORS.md](vendor/VENDORS.md)：本地第三方依赖版本与校验方式。
- [supabase/functions/weather/README.md](supabase/functions/weather/README.md)：天气代理模块说明。
- [supabase/functions/rates/README.md](supabase/functions/rates/README.md)：汇率代理模块说明。
