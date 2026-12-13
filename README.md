# 城市气候风险哨兵

城市气候风险哨兵是一个本地优先的交互式三维地球应用，将城市天气、汇率、气候风险工具、多智能体研判与 SDG 13（气候行动）指标背景放在同一界面中。当前应用根目录就是本文件所在目录；本文是项目唯一入口。

应用用于信息展示、演示与研究辅助，不提供实时预警或生产级服务保障。天气、灾害和卫星图层取决于上游数据可用性；冻结样例保留原始采集时间，不应作为当前观测或真实决策依据。

## 核心能力

- **三维地球与日地视角**：展示 193 个首都的名称与经纬度，并为北京、东京、新加坡、巴黎、伦敦、纽约、里约、悉尼提供城市展签、天气和汇率。支持地球自转、缩放、城市定位、太阳与公转轨道演示。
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
| 数据与接口 | 在线访问真实上游；离线模式重放 `data/samples/` | `file://` 恒用内联冻结样例；HTTP 下先探测主版本 `/api/health` |
| HTTP 预览行为 | 由本地服务器提供全部 `/api/*` | 识别到主版本服务器后，`/api/*` 通过 `RAW_FETCH` 透传真实服务器，**包括 `/api/llm/*`**；探测失败则使用内联样例与本地 LLM 语义 |
| 上帝视角 | 支持，需 WebGL2 | 不包含 |
| 维护方式 | 源码入口 | `work/build-standalone.mjs` 的生成产物，不手工编辑 |

预览版内联天气、汇率、气候和 LLM 的真实核心代码，以及冻结样例和 SDG 快照。它只替换数据来源，不放宽参数校验、白名单或风险契约。纯静态托管若没有可识别的主版本健康接口，会自动使用内联样例；未覆盖的数据源返回不可达，不伪造观测。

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

离线边界：`--offline` 或 `GE_OFFLINE=1` 只保证服务端代理不访问上游；页面 `?offline=1` 只影响本页 `/api/*` 请求。上帝视角中的浏览器直连图层仍可能外联。只有以 `file://` 打开的单 HTML 预览版保证零 HTTP/HTTPS 外联。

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
| 界面动效 | 开 / 关 |
| 玻璃质感 | 开 / 关；不支持 `backdrop-filter` 时锁定 |
| 浅色模式 | 开 / 关 |
| 写实行星贴图 | 开 / 关；主版本日地视角使用，素材取自 `assets/planets/`，离线预览版不内置 |

设置存储使用物理 `localStorage` 的 `earth.*` 前缀，例如 `earth.res`、`earth.fps`、`earth.atmo`、`earth.term`、`earth.sun`、`earth.godseye`、`earth.anims`、`earth.glass`、`earth.light`、`earth.ptex`；语言选择使用 `earth.lang`。上帝视角与智能体另有会话与偏好键，同样带 `earth.` 前缀：`earth.ge_style`、`earth.ge_starlink`、`earth.ge_radar_alpha`、`earth.ge_imagery_date`、`earth.ge_route_kind`、`earth.ge_cockpit`、`earth.ge_detect`、`earth.ge_tour`、`earth.ma_provider`、`earth.ma_tts`，以及承载研判档案的 `earth.ma_profiles`。隐私模式或存储配额异常时静默跳过持久化。清除站点数据可重置设置、分享用图层状态与研判档案。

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

当前目录是 Git 仓库：分支 `master`，远端 `origin` 指向 GitHub 上的 `Urban-Climate-Risk-Sentinel`，`.gitignore` 已受跟踪并忽略 `.env`、`*.log`、`work/ui-audit-*/`、本地 Agent 状态目录与 `node_modules/`。提交历史、tracked 范围与可恢复性一律以 `git log`、`git ls-files`、`git check-ignore` 的实际输出为准，不在本文固定。仍未建立 `.gitattributes`，当前也没有 Supabase 本地配置（`supabase/config.toml`）。忽略规则不等于密钥保护已经完成，提交前仍需核对 `git status` 与 `git diff --staged`。

## 验证与构建

`package.json` 的 scripts 是当前命令权威：

```bash
npm start                   # node serve.mjs
npm run start:offline       # node serve.mjs --offline
npm run validate            # check-locales + check-html
npm run verify              # 提交前唯一门禁：串行跑 11 段检查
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
npm run build:preview       # 检查六语资源并重建单 HTML 预览产物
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

文件清单、原始体积和压缩后大小以该命令输出为准。打包器会检查必需文件、疑似密钥、体积上限与 ZIP CRC，但这些检查不能替代人工复核。正式 `npm run pack` 会写出压缩包：`.git/`、`node_modules/`、环境文件（保留 `.env.example`）与本地 Agent 状态目录（`.mimosa/`、`.qoder/`、`.zcode/`）由排除规则自动跳过，但日志、PDF/PPTX 和 `work/ui-audit-*` 一类审计目录不在其中，正式打包前先跑一次 `--dry-run` 审阅完整清单。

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
