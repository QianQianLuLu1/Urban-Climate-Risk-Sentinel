# 浏览器 GUI 黑盒验收结论 · 日地视角专项

- 日期：2026-12-06
- 范围：主版本 `index.html`（online / `?offline=1` / `--offline`）+ 单 HTML 预览版（`file://` 与 `http://`）
- 判定依据：Playwright + Microsoft Edge 157 的实际渲染、截图与命中测试；不以源码推断代替
- 结论：**P0/P1 已清零**；日地视角 3 条缺陷全部修复并复检；视觉矩阵 173 状态与功能 113 例无新增失败

---

## 1. 覆盖矩阵

| 套件 | 覆盖 | 结果 |
|---|---|---|
| 视觉矩阵 `work/ui-audit.mjs` | 16 单元 × 173 状态：1920/1440/1280/1024/900/768/390/320/844×390 横屏/@2x；深/浅主题；zh/en/ar(RTL)；online / `?offline=1` / `--offline` / `preview-file` / `preview-http` | **171 pass / 1 warn / 0 fail / 1 skip**（修复前后完全一致） |
| 语言扩展（内建 sweep） | fr / ru / es × 1280 与 390 × 首页/列表/详情，共 18 组 | 横向溢出 0、越界交互元素 0 |
| 日地专项 `work/ui-audit-orbit.mjs` | O-01～O-11：1920 全景/地球卡/极限缩放/播放一年、390/320 窄屏、浅色 EN + 写实贴图、ar RTL、外行星卡片翻转、键盘 | 修复前 **7 pass / 4 fail** → 修复后 **10 pass / 1 warn(P3) / 0 fail** |
| 功能黑盒 `work/gui-check.mjs` | main 93 + offline 2 + preview 18 | main **92 通过 / 0 失败 / 1 跳过**；offline 2/2；preview 18/18（与修复前一致） |

失败/跳过说明：

- **1 warn（既有）**：UA-C10 `844×390` 首都列表内容视口 119px（占面板 31%，建议 ≥35%）。横屏短视口的既有观察项，非本轮改动引入。
- **1 skip（不适用）**：UA-C15 `banner` —— 经 http 托管的预览版不显示 `file://` 离线横幅。
- **M-055 skip（环境）**：上帝视角飞行读数要求视野内有卫星对象，当前上游对象列表为空，转手工清单。

---

## 2. 逐页验收结论

| 页面/入口 | 验收项 | 结论 |
|---|---|---|
| 首页 | 白屏/致命层、标题-正文-按钮层级、SDG 条、三步导览、双入口、按钮基线 | 通过（R9/R1/R6/R7 全过，8 档视口零溢出） |
| 八城列表 | 8 卡排列、滚动、长文案、返回 | 通过（无空容器/截断/越界点击区） |
| 首都列表 193 | 行高、搜索、滚动、空态 | 通过；844×390 视口高度 119px 记观察项 |
| 城市详情 | 数据卡、图表、来源、返回 | 通过 |
| 设置 | 分组、开关、语言/主题/动效、滚动到底、控件可点 | 通过（内容视口 ≥160px 且 ≥30%） |
| 智能体（空闲/完整研判/档案） | 抽屉、八步时间线、证据链、导出、回放 | 通过（M-010～M-022、Z-001～Z-012） |
| 上帝视角 | Cesium 影像、14 图层、HUD、快捷键、分享视野 | 通过；仅飞行读数因上游为空跳过 |
| 日地视角 | 全景、标签、HUD、行星与卡片、缩放、播放一年、矮行星、贴图、键盘、触控 | 3 条缺陷已修（见第 3 节），其余通过 |
| 打印 | 794px 独立桌面上下文 | 通过（横向溢出 0） |
| 通知/导出/横幅 | toast、下载、复制、离线横幅 | 通过 |
| 跨语言/主题/DPR | 六语、深/浅、@2x | 通过 |

规则项对应：文字基线 R1、图片适配 R2-media-fit、图标与文字 R3、间距清理 R4、导航遮挡 R5-nav、居中+左对齐 R6、背景框内边距 R7、功能可用性 R8 + 功能套件，均为 0 失败。

---

## 3. 缺陷闭环（已修复并复检）

### D1 · 日地视角点选「地球」后机位错配（P1）

- **现象**：地球本体消失，太阳占屏 24% 高，卡片无投影停在左上角；与用户附件截图同源。
- **复现**：1920×1080 → 日地视角 → 点「地球」标签；修复前 `focus=sun`、相机 `(0,0,21.8)`、观察目标为太阳位置、`earth.screen=null`。
- **根因**：`'earth'` 同时被当作“行星 id”和“回地球视角”的补间哨兵（`index.html:3674/3683/3689/3699`）。`selectPlanet('earth') → flyTo('earth')` 落到地球视角机位，落定后 `orbitApplyControls` 又按 `focus='sun'` 把 target 改回太阳。
- **修复**：新增 `'home'` 作为“回地球视角”哨兵，`'earth'` 只表示行星（4 行同步）。点地球后走 `orbitPlanetShot('earth')`：`focus=earth`、`tgt=(0,0,0)`、`fov=35`。
- **复检**：`focus=earth`、地球投影 `(724,523)`、卡片 `(1003,375)-(1267,672)`，地球球体完整可见、太阳退为远景。
- **截图**：`work/ui-audit-artifacts-orbit-before/cells/O-02/O-02-earth-card.png` → `work/ui-audit-artifacts-orbit-after/cells/O-02/O-02-earth-card.png`

### D2 · 无投影时信息卡压住顶栏 HUD（P2）

- **现象**：卡片停在 `(0,0)`，盖住“地球视角/日地视角/时间/播放一年”整排按钮。
- **根因**：`index.html:4068` 无投影直接 `return`，卡片保持默认 `left:0;top:0`，从未写入 transform。
- **修复**：无投影时把卡片停到右上安全位（`vw - cw - 12`，`hudBottom + 8`），并夹在可视区内。
- **复检**：O-02/O-05/O-11 的 `card-hud` 由 fail 转 pass；卡片不再与 HUD 相交。

### D3 · 320×568 太阳标签被 HUD 遮住（P2）

- **现象**：HUD 折成 4 行（104px，占舞台 56%），太阳标签整块落在 HUD 下。
- **根因**：`index.html:3937` 只按 `sunPos.y + SUN_RADIUS*1.25` 单点锚定，`.ol` 的 translate 固定画在锚点上方，不避 HUD。
- **修复**：太阳标签改为“日面上方 / 下方择位”：上方会撞 HUD 时改放日面下方，并夹在可视区内；只对太阳标签覆盖默认 translate。
- **复检**：O-06 的 `sun-label-hud` 由 fail 转 pass，截图 `work/ui-audit-artifacts-orbit-after/cells/O-06/O-06-dwarf.png` 中“太阳”标签完整可读。

---

## 4. 日地专项前后对比

| 用例 | 修复前 | 修复后 |
|---|---|---|
| O-01 1920 全景 | pass | pass |
| O-02 点地球出卡片 | **fail**（无投影 + 压 HUD） | pass |
| O-03 压太阳滚轮缩放 | pass | pass |
| O-04 播放一年 | pass | pass |
| O-05 390 地球卡片 | **fail**（无投影 + 压 HUD） | pass（窄屏底部浮层，允许覆盖球体，P3 记录） |
| O-06 320 矮行星层 | **fail**（太阳标签被 HUD 遮） | warn（仅 P3：HUD 占舞台 56%） |
| O-07 浅色 EN + 写实贴图土星 | pass | pass |
| O-08 ar RTL 全景 | pass | pass |
| O-09 外行星卡片翻转 | pass | pass |
| O-10 键盘 Esc/Enter | pass | pass |
| O-11 放大后点地球 | **fail**（同 O-02） | pass |

---

## 5. 残余风险与未实测

- **390 窄屏地球特写**：卡片为底部浮层（既有规则），在 405px 高的舞台上几乎占满，会压住球体下部；桌面端不受影响。记为 P3 观察项，未改布局（改动会牵动窄屏卡片规则）。
- **320 极窄屏**：HUD 折 4 行占舞台 56%，9 个矮行星标签只能排下 5 个（其余按避让规则隐藏）。记为 P3。
- **844×390 首都列表**：内容视口 119px（31%），既有观察项。
- **在线真实上游**：本机零密钥，研判走离线样例；真实 LLM/气候/汇率返回未实测，按项目既有“诚实降级”口径通过。
- **上帝视角飞行读数**：上游对象列表为空，M-055 跳过，未实测。
- **浏览器覆盖**：仅 Microsoft Edge 157（WebGPU 与强制 WebGL2 两条路径）；Safari/Firefox 未测。
- **截图文案漂移**：用户附件为“太阳**黄经** 22.5°S”，当前代码已是“太阳**直射**”；属旧构建/缓存，非缺陷。

---

## 6. 自检结果（修复后）

| 检查 | 结果 |
|---|---|
| `npm run validate` | 通过（markup 650 标签 0 error；i18n / supabase core OK） |
| `npm run check:orbit` | 13/13 通过 |
| `node work/build-standalone.mjs --check` | 预览 HTML 与主版本逐字节一致 |
| `node work/fetch-planet-textures.mjs --check` | 8 个贴图 SHA-256 与基线一致 |
| 日地专项 after | 10 pass / 1 warn / 0 fail |
| 视觉矩阵 after | 171 pass / 1 warn / 0 fail / 1 skip |
| 功能黑盒 after | main 92/0/1、offline 2/0/0、preview 18/0/0 |

---

## 7. 改动与证据索引

**代码改动**：`index.html` 4 处（kind 哨兵 3 行 + setView 1 行）、`updatePlanetUi` 无投影兜底、`updateOrbitFx` 太阳标签择位；离线预览 HTML 已重建。
**新增测试工具**：`work/ui-audit-orbit.mjs`（日地专项 11 例，含 R11 卡片遮挡、R12 日面占屏、R13 HUD 互斥判据）。

**证据目录**：

- `work/ui-audit-artifacts-2026-12-06-orbit-before/` / `...-after/`（297 张 × 2）
- `work/ui-audit-results-2026-12-06-orbit-before.json` / `...-after.json`
- `work/ui-audit-artifacts-orbit-before/` / `...-after/`（专项 13 张 × 2）
- `work/ui-audit-results-orbit-before.json` / `...-after.json`
- `work/gui-check-orbit-before.log` / `...-after.log`、`work/gui-results.json`
