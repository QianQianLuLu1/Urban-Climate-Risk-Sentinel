# 五分钟上手

本页帮助你在本机快速运行城市气候风险哨兵。项目入口与完整说明见 [README.md](README.md)，环境与接口见 [ENVIRONMENT.md](ENVIRONMENT.md)。

## 1. 选择打开方式

| 方式 | 适用场景 | 数据与智能体 |
|---|---|---|
| 主版本 | 需要真实上游、完整接口与上帝视角 | 由服务器配置决定；无 LLM 密钥或调用失败时明确降级到本地规则规划器 |
| `file://` 单 HTML 预览 | 无 Node、快速查看界面与研判流程 | 恒用内联冻结样例和本地 LLM 语义，零 HTTP/HTTPS 外联 |
| HTTP 单 HTML 预览 | 静态托管，或由主版本服务器托管 | 先探测 `/api/health`；识别到主版本服务器后，真实透传 `/api/*`，包括 `/api/llm/*`；探测失败则使用内联样例 |

预览版不包含上帝视角，也不使用 WebGPU。主版本使用 WebGPU 优先、WebGL2 降级、最终 WebGL 回退。

## 2. 启动主版本（约 1 分钟）

要求 Node.js ≥ 18；无需 `npm install`。在本目录执行：

```bash
node serve.mjs
```

打开 `http://localhost:8787`。Windows 也可双击 `start.bat`，macOS / Linux 可执行 `./start.sh`。

检查服务：

```bash
curl http://localhost:8787/api/health
```

返回中的 `mode` 为 `online` 或 `mock`，`effective` 表示当前请求实际使用的数据模式。需要服务端代理使用冻结样例时：

```bash
node serve.mjs --offline
```

或启动时加 `--offline`。页面 URL 加 `?offline=1` 只影响该页发出的 `/api/*` 请求。两种方式都不覆盖上帝视角的浏览器直连图层。

## 3. 直接打开单 HTML 预览（约 30 秒）

无需安装 Node，双击：

```text
offline-preview/城市气候风险哨兵-离线预览.html
```

该文件是生成产物，不手工编辑。以 `file://` 打开时使用内联样例，保留样例原始日期；未覆盖的数据源显示不可达。

若要经 HTTP 打开，先启动主版本，再访问：

```text
http://localhost:8787/offline-preview/城市气候风险哨兵-离线预览.html
```

此时预览运行时会探测 `/api/health`。只有响应为 `ok` 且 `service === 'earth-showroom'` 才进入服务器模式；随后 `/api/*` 透传真实服务器，LLM 请求也不例外。纯静态托管没有该健康接口时，探测失败并自动使用内联样例。

## 4. 试用核心交互（约 2 分钟）

1. 拖动地球旋转，滚轮缩放；点击北京、东京、新加坡、巴黎、伦敦、纽约、里约或悉尼信标查看城市展签、天气和汇率。
2. 点击右上角设置按钮，调整分辨率、目标帧率、大气光晕、黄昏线或显示太阳。
3. 按 **A** 键或点击右下角智能体按钮，输入“研判北京的气候风险”，也可选择东京、纽约、伦敦等支持的城市。
4. 默认流程依次调用温度、空气、洪涝、气旋、地震、野火、灾害事件和 SDG 背景八项工具，随后校验证据并生成风险卡片与简报。
5. 点击地球上的风险信标可回放证据链；在智能体面板中可继续追问并引用历史档案。

综合等级只计入已评级且有明确等级的风险项；没有可评级项时显示“证据不足”。SDG 13 是国家层面的功能映射与背景，不参与城市风险评级。冻结样例不会伪装成当前实时观测。

## 5. 可选：进入上帝视角（约 1 分钟，仅主版本）

在设置中打开“上帝视角”，等待 Cesium 影像地球加载，再按需开启卫星、地震、气旋等图层。常用快捷键包括 **H** 面板、**R** 重置、**N** 北向、**T** 倾斜、**D** 对象标注和 **Esc** 逐层退出。

该功能需要 WebGL2。在线图层可能直接访问上游，主版本离线开关不一定使其停止外联。预览版不提供此功能。

## 常用设置与重置

| 设置 | 当前选项 |
|---|---|
| 分辨率 | 50% / 75% / 100% / 125% |
| 目标帧率 | 不限制 / 30 / 60 / 120 FPS |
| 视觉效果 | 大气光晕、黄昏线、显示太阳、写实行星贴图（仅主版本日地视角，需 `assets/planets/`）、玻璃质感 |
| 交互与外观 | 上帝视角、界面动效、浅色模式 |

设置和语言选择保存在当前站点的物理 `localStorage` 中，使用 `earth.*` 前缀，例如 `earth.res`、`earth.fps`、`earth.light`、`earth.lang`；上帝视角与智能体的会话与偏好同样写入带 `earth.` 前缀的键（如 `earth.ge_style`、`earth.ge_tour`、`earth.ma_provider`、`earth.ma_profiles`），完整清单见 [AGENTS.md](AGENTS.md)。清除浏览器中本站点的存储数据后刷新，可重置设置与本地研判档案；这不会删除服务器上的冻结样例或 SDG 快照。

## 常见故障

- **端口被占用**：用 `PORT=8791 node serve.mjs` 更换端口；Windows 可先执行 `set PORT=8791`，再运行 `start.bat`。然后访问 `http://localhost:8791`。
- **提示 Node 版本过低**：升级到 Node.js 18 或更高版本；只需查看预览时可直接打开单 HTML 文件。
- **主版本无法双击 `index.html` 打开**：主版本依赖 ES Module、同源 API 和 Cesium Worker，必须经本地服务器打开；双击即用请使用预览 HTML。
- **地球空白或渲染失败**：确认浏览器支持 WebGL2，并检查硬件加速与显卡驱动。主版本会依次尝试 WebGPU、WebGL2 和 WebGL 回退；上帝视角另需 WebGL2。
- **天气或风险数据为空**：上游可能暂时不可达。在线模式会显示失败或证据状态；可重试，或使用 `--offline` 查看已有冻结样例。
- **LLM 没有真实调用**：主版本未配置密钥、上游失败或计划解析失败时会明确降级；HTTP 预览则需先识别到主版本服务器，再由服务器密钥配置决定。`file://` 预览始终使用内联 LLM 语义。
- **离线后仍有网络请求**：服务端离线开关只覆盖 `/api/*` 代理；上帝视角的浏览器直连图层仍可能外联。需要零外联时，以 `file://` 打开单 HTML 预览。
- **HTTP 预览没有连接服务器**：检查同源 `/api/health` 是否返回 `ok: true` 和 `service: 'earth-showroom'`。静态托管没有该接口时会自动进入内联样例模式。
- **修改预览 HTML 后检查失败**：预览版是构建产物。执行 `npm run build:preview` 重新生成，再用 `node work/build-standalone.mjs --check` 检查漂移。

## 快速验证

```bash
npm run verify
npm run validate
npm run check:offline
node work/build-standalone.mjs --check
```

`npm run verify` 是提交前唯一门禁（串行 11 段，含 `validate`）；只想快查六语资源与内联脚本语法时用 `npm run validate`。

需要浏览器 GUI 验收时（开发期工具，一次性安装；`work/gui/node_modules/` 已存在时可跳过安装）：

```bash
cd work/gui && npm ci && npx playwright install chromium && cd ../..
node work/gui-check.mjs --target=main --grep "M-14"
```

该安装只服务 `work/gui-check.mjs`、`work/ui-audit.mjs`、`work/ui-audit-orbit.mjs` 三个 runner，不进 `npm start`、不进 `npm run verify`，根 `package.json` 仍为零依赖；playwright 要求 Node ≥ 20，主程序仍只需 Node ≥ 18。三个 runner 都支持 `--help` 查看参数。

`npm run validate` 执行 `check-locales + check-html`，不是全量 Markdown 链接检查。测试数量和产物大小以命令实际输出为准。
