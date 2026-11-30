# 密钥处理说明（SECURITY）

本项目的密钥模型与边界约定，以及恢复 Git 仓库后可用的密钥扫描与处置流程。

## 1. 密钥模型（三类）

| 类别 | 密钥 | 存放位置 | 通路 |
|---|---|---|---|
| 服务端密钥 | `CLIMATE_FIRMS_MAP_KEY`、`CLIMATE_WAQI_TOKEN`、`LLM_API_KEY` 等 | `.env` 或进程环境变量；当前目录没有 `.gitignore`，不能声称已被 Git 忽略 | 仅由 `serve.mjs` / Edge Function 在服务端内存中读取并转发给对应功能上游；不落盘、不写日志、不回传浏览器 |
| 用户密钥 | NASA FIRMS MAP_KEY、OpenAI `sk-`（语音问答）、LLM 自带密钥 | 用户浏览器 localStorage：`earth.ge_key_firms`、`earth.ge_key_openai`、`earth.ma_key`（逻辑键 `ge_key_firms` / `ge_key_openai` 由 store 添加 `earth.` 前缀） | 长期密钥仅经 `x-ge-key` 交给本机 `serve.mjs` 换取功能或短期令牌；后续 `/api/llm/chat` 的 `authorization` 携带 Bearer 短期令牌。正式长期密钥不回传浏览器、不落盘 |
| 无密钥公开数据 | Open-Meteo、USGS、GDACS、NHC、CelesTrak、NIFC、OSRM 等 | — | 浏览器直连或本机代理白名单中转，出站 URL 统一过 `assertPublicHttpUrl`（拒绝环回/私有/保留地址） |

要点：

- 短期令牌：LLM 对话使用 30 分钟 HMAC 短期令牌（`/api/llm/exchange` 换发），长期密钥不出服务端。
- 日志与错误详情只允许 provider/模型/会话哈希等非敏感字段；上游错误出站前过 `scrubKey` 撇除密钥形态字符串。
- 录制离线样例（`work/build-sample-data.mjs`）时自动禁用密钥子源，URL 含 `token/key` 形态参数的响应一律不落盘——样例文件中不存在密钥。

## 2. 自动化 Agent 的硬性禁令（详见 AGENTS.md）

Agent（自动化编码助手）不得读取、展示、复制、记录或转发真实密钥值（含 `.env` 内容）；不得将密钥发送到对应功能上游以外的任何目标；文档、日志、截图与响应同样不得包含真实密钥。运行时数据通路（用户界面 → 本机代理 → 上游）是既有代码行为，Agent 无需也不得参与。

## 3. 仓库卫生

- 当前目录不是 Git 仓库，不存在 `.git`、`.gitignore`、`.gitattributes`、`.zcodeignore`；不能声称任何文件已被 Git 或 Agent 忽略。
- `pack.mjs` 对环境文件有独立排除规则，但不会自动排除日志、PDF/PPTX、本地工具状态或 GUI 审计目录；交付前必须审查清单。
- 若恢复 Git 仓库，应建立并核验 `.gitignore` / `.zcodeignore`，至少覆盖 `.env` / `.env.*`（保留 `.env.example`）、`*.log`、IDE 配置及 `*.pem` / `*.key` / `*.p12` / `*.pfx` / `*.jks`；提交前检查 `git status` 与 `git diff --staged`。

## 4. 密钥扫描命令

> 以下 Git 历史扫描命令仅适用于保留 `.git` 元数据的克隆或已初始化仓库。当前源码目录不是 Git 仓库，不能据此宣称已完成历史扫描；当前应使用文件系统扫描工具检查交付目录。

工作区扫描（推荐 gitleaks，检测 150+ 种密钥模式，含熵值启发式）：

```bash
# 仅适用于含 .git 的仓库：当前工作区 + 全部 git 历史
gitleaks detect --source . --redact -v
# 或仅扫描当前文件系统
gitleaks detect --source . --no-git --redact -v
```

> gitleaks v8.19+ 另有 `git` 子命令（只扫提交历史），但它用位置参数而非 `--source`；本机未安装该版本、参数形态未实测，故此处不作为推荐入口。

或 trufflehog（含历史与 verify 能力）：

```bash
# 仅适用于含 .git 的仓库
trufflehog git file://. --only-verified
# 当前文件系统
trufflehog filesystem . --only-verified
```

零依赖手工兜底（模式化正则）：

```bash
# 仅适用于含 .git 的仓库；vendor/、data/samples/、offline-preview/ 含大量已知 SHA-256/十六进制误报
git grep -I -nE '(sk-[A-Za-z0-9]{20,}|[0-9a-f]{32,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})' \
  -- ':(exclude)vendor' ':(exclude)data/samples' ':(exclude)offline-preview'

# 以下两条同样仅适用于恢复 Git 后：检查历史引入/删除过这些模式的提交
git log -S 'sk-' --oneline --all
git log -S 'MAP_KEY=' --oneline --all
```

> 正则命中不等于确认泄露；必须人工核查。当前源码目录不是 Git 仓库，上述 Git 命令不可用，也不能据此宣称已完成历史扫描。当前应使用文件系统扫描工具检查交付目录。

## 5. 发现密钥后的处置流程

> 本节中的 Git 命令仅适用于恢复并核实 Git 仓库之后；当前无 Git 环境，先执行吊销、轮换和文件系统排查。

1. **立即吊销**：在上游服务商控制台（FIRMS / OpenAI / LLM 服务商…）吊销或禁用该密钥——这是第一优先级，先于任何 Git 操作。
2. **轮换**：签发新密钥，更新本地 `.env`（不入库），确认新密钥未出现在任何会提交的文件中。
3. **评估暴露面**：`git log -S '<密钥前缀>'` / `gitleaks detect` 确认密钥进入过哪些提交、是否曾被推送到远端；视暴露范围通知必要的相关方。
4. **清理历史**（仅恢复 Git 后，且确认需要时）：使用 `git filter-repo`（或 BFG Repo-Cleaner）重写历史移除密钥文件/字符串，然后与所有协作者协调 force push 与重新克隆。示例：
   ```bash
   pip install git-filter-repo
   git filter-repo --invert-paths --path .env        # 移除整文件
   git filter-repo --replace-text <(echo 'sk-xxxx==>')  # 或按值替换
   ```
5. **复盘加固**：确认 `.gitignore` 覆盖该文件形态、`.env.example` 登记变量名、提交钩子（如 gitleaks pre-commit）按需启用。

## 6. 已知边界（如实声明）

- 本地 `serve.mjs` 为开发/演示服务器，当前只监听 `127.0.0.1`；仍请勿将端口主动暴露到不可信网络。
- 离线样例（`data/samples/`）为构建期冻结的真实上游公开数据快照，不含任何密钥；仅供演示，页面横幅标注“不可用于真实决策”。
