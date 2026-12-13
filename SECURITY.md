# 密钥处理说明（SECURITY）

本项目的密钥模型与边界约定，以及本仓库可直接执行的密钥扫描与处置流程。

## 1. 密钥模型（三类）

| 类别 | 密钥 | 存放位置 | 通路 |
|---|---|---|---|
| 服务端密钥 | `CLIMATE_FIRMS_MAP_KEY`、`CLIMATE_WAQI_TOKEN`、`LLM_API_KEY` 等 | `.env` 或进程环境变量；`.env` 已被仓库 `.gitignore` 忽略且不受跟踪 | 仅由 `serve.mjs` / Edge Function 在服务端内存中读取并转发给对应功能上游；不落盘、不写日志、不回传浏览器 |
| 用户密钥 | NASA FIRMS MAP_KEY、OpenAI `sk-`（语音问答）、LLM 自带密钥 | 用户浏览器 localStorage：`earth.ge_key_firms`、`earth.ge_key_openai`、`earth.ma_key`（逻辑键 `ge_key_firms` / `ge_key_openai` 由 store 添加 `earth.` 前缀） | 长期密钥仅经 `x-ge-key` 交给本机 `serve.mjs` 换取功能或短期令牌；后续 `/api/llm/chat` 的 `authorization` 携带 Bearer 短期令牌。正式长期密钥不回传浏览器、不落盘 |
| 无密钥公开数据 | Open-Meteo、USGS、GDACS、NHC、CelesTrak、NIFC、OSRM 等 | — | 浏览器直连或本机代理白名单中转，出站 URL 统一过 `assertPublicHttpUrl`（拒绝环回/私有/保留地址） |

要点：

- 短期令牌：LLM 对话使用 30 分钟 HMAC 短期令牌（`/api/llm/exchange` 换发），长期密钥不出服务端。
- 日志与错误详情只允许 provider/模型/会话哈希等非敏感字段；上游错误出站前过 `scrubKey` 撇除密钥形态字符串。
- 录制离线样例（`work/build-sample-data.mjs`）时自动禁用密钥子源，URL 含 `token/key` 形态参数的响应一律不落盘——样例文件中不存在密钥。

## 2. 密钥使用禁令（本文件为唯一权威）

真实密钥值不得出现在源码、文档、日志、截图、样例或响应中，也不得发送到对应功能上游以外的任何目标。需要说明配置时只登记变量名与占位符（`.env.example`），不以“检查配置”为由读取 `.env`。

- 服务端密钥只在服务端内存中流转：`.env` 或进程环境变量 → `serve.mjs` / Edge Function → 对应功能上游；不落盘、不写日志、不回传浏览器。
- 用户长期密钥由浏览器持有，仅经 `x-ge-key` 交给本机代理换取功能或短期令牌（模型见第 1 节）。
- 离线样例、日志与错误详情一律不得携带密钥：录制时禁用密钥子源，上游错误出站前过 `scrubKey`。
- 文档、截图与提交信息同样适用本条。

`AGENTS.md` 的「密钥安全禁令」是本节的摘要，两处表述不一致时以本节为准。

## 3. 仓库卫生

- 当前目录是 Git 仓库，`.gitignore` 已受跟踪，覆盖 `.env` / `.env.*`（保留 `.env.example`）、`*.pem` / `*.key` / `*.p12` / `*.pfx` / `*.jks` / `id_rsa*`、`*.log` / `*.tmp`、`work/ui-audit-*/`、`gui-test-screenshots/`、本地 Agent 状态目录（`.mimosa/`、`.zcode/`、`.qoder/`）与 `node_modules/`。尚未建立 `.gitattributes` 与 `.zcodeignore`。
- `pack.mjs` 的排除规则独立于 `.gitignore`：环境文件（保留 `.env.example`）、`.git/`、`node_modules/`、本地 Agent 状态目录（`.mimosa/`、`.qoder/`、`.zcode/`）、`*.zip` 与 `w3c-result.json` 不入库；但**不会**自动排除日志、PDF/PPTX 或 GUI 审计截图目录（如 `work/ui-audit-*`），交付前必须审查清单。
- 忽略规则只对未跟踪文件生效，不会自动把已入库的文件移出历史。新增私密文件形态时先补 `.gitignore`，再用 `git check-ignore -v <路径>` 核验；提交前检查 `git status` 与 `git diff --staged`。

## 4. 密钥扫描命令

> 本仓库已初始化 Git，以下历史扫描命令可直接执行。`vendor/`、`data/samples/`、`offline-preview/` 含大量已知的 SHA-256 与十六进制字符串，扫描时须按路径排除后再判读命中项。

工作区扫描（推荐 gitleaks，检测 150+ 种密钥模式，含熵值启发式）：

```bash
# 工作区 + 全部 git 历史
gitleaks detect --source . --redact -v
# 或仅扫描当前文件系统
gitleaks detect --source . --no-git --redact -v
```

或 trufflehog（含历史与 verify 能力）：

```bash
# 含提交历史
trufflehog git file://. --only-verified
# 当前文件系统
trufflehog filesystem . --only-verified
```

零依赖手工兜底（模式化正则）：

```bash
# 工作区检索；vendor/、data/samples/、offline-preview/ 含大量已知 SHA-256/十六进制误报
git grep -I -nE '(sk-[A-Za-z0-9]{20,}|[0-9a-f]{32,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})' \
  -- ':(exclude)vendor' ':(exclude)data/samples' ':(exclude)offline-preview'

# 以下两条检查历史引入/删除过这些模式的提交
git log -S 'sk-' --oneline --all
git log -S 'MAP_KEY=' --oneline --all
```

> 正则命中不等于确认泄露；必须人工核查，并结合 `git log -S` 判断字符串是否仍存在于当前工作区、还是只留在历史提交中。

## 5. 发现密钥后的处置流程

> 吊销与轮换永远先于任何 Git 操作；下列命令用于确认暴露面。

1. **立即吊销**：在上游服务商控制台（FIRMS / OpenAI / LLM 服务商…）吊销或禁用该密钥——这是第一优先级，先于任何 Git 操作。
2. **轮换**：签发新密钥，更新本地 `.env`（不入库），确认新密钥未出现在任何会提交的文件中。
3. **评估暴露面**：`git log -S '<密钥前缀>'` / `gitleaks detect` 确认密钥进入过哪些提交、是否曾被推送到远端；视暴露范围通知必要的相关方。
4. **清理历史**（确认需要时）：使用 `git filter-repo`（或 BFG Repo-Cleaner）重写历史移除密钥文件/字符串。历史重写会改变其后全部提交哈希，需与所有协作者协调 force push 与重新克隆，属不可逆高风险操作，执行前必须确认远端状态并留存一份克隆备份。示例：
   ```bash
   pip install git-filter-repo
   git filter-repo --invert-paths --path .env        # 移除整文件
   git filter-repo --replace-text <(echo 'sk-xxxx==>')  # 或按值替换
   ```
5. **复盘加固**：确认 `.gitignore` 覆盖该文件形态、`.env.example` 登记变量名、提交钩子（如 gitleaks pre-commit）按需启用。

## 6. 已知边界（如实声明）

- 本地 `serve.mjs` 为开发/演示服务器，当前只监听 `127.0.0.1`；仍请勿将端口主动暴露到不可信网络。
- 离线样例（`data/samples/`）为构建期冻结的真实上游公开数据快照，不含任何密钥；仅供演示，页面横幅标注“不可用于真实决策”。
