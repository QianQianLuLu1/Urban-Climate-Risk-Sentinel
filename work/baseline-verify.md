# 基线记录（B-1 / B-2）

- 记录时间：2026-12-10
- 仓库：`D:\项目\网站\纤璐-城市气候风险哨兵\纤璐-城市气候风险哨兵`
- 基线提交：`a2e7179`（3 commits，方案书记为 2 commits，实测为 3）
- 环境：Windows 11 / Node v22.23.2 / npm 10.9.8 / git 2.56.0.windows.4
- 回滚标签：`pre-oss-refactor` → `a2e7179`

## 1. 逐条 script 基线

| # | script | 退出码 | 耗时 | 结论 |
|---|---|---|---|---|
| 1 | `start` | 0 | ~3s 就绪 | `/api/health` mode=online，`/` 200 |
| 2 | `start:offline` | 0 | ~3s 就绪 | `/api/health` mode=mock，样例城市 8 |
| 3 | `locales:build` | 0 | 0.7s | 生成物无漂移，工作区无改动 |
| 4 | `locales:check` | 0 | 0.7s | 6 语 / 1584 键 |
| 5 | `check:i18n` | 0 | 0.6s | — |
| 6 | `check:orbit` | 0 | 0.6s | — |
| 7 | `check:vendor` | 0 | 0.9s | 386 文件 SHA-256 全一致（修复后，见 §2.1） |
| 8 | `validate` | 0 | 2.0s | locales + html 内联脚本语法 |
| 9 | `check:offline` | 0 | 2.4s | 152 断言全过（修复后，见 §2.2） |
| 10 | `check:backend` | 0 | 3.2s | — |
| 11 | `check:climate` | 0 | 0.6s | `--no-integration` |
| 12 | `check:llm` | 0 | 0.6s | `--no-integration` |
| 13 | `build:preview` | 0 | 0.2s | 产物 5.05 MB，重建后 1 行 diff（修复后，见 §2.3） |
| 14 | `pack` | 0 | 2.6s | ZIP 产出正常 |
| 15 | `fetch:vendor` | 未执行 | — | 会联网下载并重写 `vendor/`；基线以 `check:vendor`（`--check`）代表 |
| 16 | `fetch:planets` | 未执行 | — | 会联网下载行星纹理 |
| 17 | `sample:data` | 未执行 | — | 会重写已提交的冻结样例 `data/samples`（C12 禁止） |

合计 14 条实测（全部 exit 0），3 条按纪律不执行并注明原因。

## 2. 基线期发现并修复的三个既有缺陷

三者均为「干净 clone + Windows 环境」下的可复现性缺陷，与本次整改任务卡无关，修复不触碰业务逻辑。

### 2.1 vendor 两文件 SHA-256 漂移

`check:vendor` 初始失败：`vendor/auto-animate/0.10.2/index.min.js`（9205 B，期望 9204）与 `LICENSE`（1059 B，期望 1052）不符。

根因：仓库之外的全局 `core.autocrlf=true`，检出时把 LF 文本改写成 CRLF，SHA 必然漂移。处置：仓库级 `core.autocrlf=false` + `core.eol=lf`，按 LF 重新检出。修复后 386 文件全一致，`vendor-lock.json` 与 `VENDORS.md` 未改动。

### 2.2 单文件预览产物内联 SDG 快照陈旧

`check:offline` 初始失败 1 条：`内联 SDG 快照与 data/climate 一致`。

根因：`data/climate/sdg-indicators-v1.json` 在产物最后一次构建后更新过。处置：`npm run build:preview` 重建生成物（不手工编辑产物），diff 仅 1 行，即内联 SDG 块。

### 2.3 `build:preview` 补丁锚点 0 命中

重建时暴露：`[build] 补丁锚点非唯一（P3a three CDN 兜底）：命中 0 次`。

根因同 2.1：`index.html` 被 CRLF 化（14 976 处），`patchOnce` 的锚点是 LF 字面量。同一处修复（§2.1）后全部补丁锚点重新命中，产物与主版本逐字节可复现（`node work/build-standalone.mjs --check` 通过）。

> 影响面：三处缺陷全部源于检出行尾，任何 Windows 上的干净 clone 都会复现；Linux/macOS 不受影响。这是「既有复用可复现」目标在本机的前置条件，故在基线阶段先修。

## 3. 基线期提交

| 提交 | 内容 |
|---|---|
| `a2e7179` | 原始基线（标签 `pre-oss-refactor`） |
| `c7516f4` | `chore(baseline): 重建单文件预览产物，内联 SDG 快照追平 data/climate` |
