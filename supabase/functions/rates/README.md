# 实时汇率 Edge Function（ExchangeRate-API / Frankfurter 代理）

展签面板的「实时汇率」通过共享 `core.mjs` 获取白名单货币兑人民币（CNY）的汇率。本地主版本使用同源 `/api/rates`，Supabase Edge 使用 `/functions/v1/rates`；两者调用同一核心逻辑。

主源为 [ExchangeRate-API open 端点](https://www.exchangerate-api.com/docs/free)，备源为 [Frankfurter / 欧洲央行参考汇率](https://frankfurter.dev/)。两者当前免费、无需注册、无需密钥；ExchangeRate-API 每日更新，Frankfurter 按工作日更新。前端不直接访问第三方 API。

```text
index.html
  ├─ 本地：GET /api/rates ──▶ serve.mjs ──┐
  └─ Edge：GET /functions/v1/rates ──────┤
                                        ▼
                        open.er-api.com/v6/latest/CNY（主源）
                                        │ 失败
                                        ▼
                        api.frankfurter.dev/v1/latest?base=CNY（备源）
                                        │
                                        ▼
                         白名单中上游实际提供的有效币种
```

## 文件与运行边界

| 文件 | 职责 |
|---|---|
| `index.ts` | Supabase Deno 入口，仅以 `Deno.serve` 包装共享核心。 |
| `core.mjs` | 141 种货币白名单、主备源切换、响应过滤、CORS 与错误契约；同时供 Node `serve.mjs` 和 Deno Edge 使用。 |
| `../../../serve.mjs` | 本地静态托管与 `/api/rates` 代理；离线模式可重放冻结样例。 |
| `../../../index.html` | `RATES_ENDPOINT` 端点常量、30 分钟前端缓存、在途请求去重、取消与降级展示。 |

`core.mjs` 只依赖 Web 标准 API。新增运行时环境变量读取时不得破坏 Node/Deno 双运行时兼容。

## 当前接口契约

### 请求

| 项目 | 当前规则 |
|---|---|
| 方法 | `GET`；`OPTIONS` 返回 204 预检响应。其他方法返回 405。 |
| 参数 | 业务请求不使用参数，一次返回该上游可提供的白名单币种。 |
| 基准货币 | 固定 `CNY`。 |
| 币种白名单 | `SYMBOLS` 固定 141 种，不接受调用方指定任意币种。 |
| 主源 | ExchangeRate-API open 端点；校验 `result=success`、`base_code=CNY` 和 `rates` 对象。 |
| 备源 | 主源失败后尝试 Frankfurter；拉取全部支持币种，再由核心统一过滤，避免冷门币种导致整次请求失败。 |
| 输出过滤 | 仅保留白名单中类型为 number、有限且大于 0 的值，按 6 位小数取整；过滤后为空则返回 502。 |

示例：

```bash
curl http://localhost:8787/api/rates
```

### 成功响应

```json
{
  "ok": true,
  "base": "CNY",
  "rates": {
    "JPY": 21.28,
    "USD": 0.14,
    "EUR": 0.12,
    "GBP": 0.11,
    "SGD": 0.19,
    "BRL": 0.51,
    "AUD": 0.22
  },
  "updatedAt": "2026-01-01T00:00:00Z"
}
```

上方数值仅用于说明结构，不是实时汇率。

- `rates[X]` 表示 **1 人民币兑 X 货币的数量**，沿用两个上游的原始方向。
- 前端计算“1 外币约等于多少人民币”时取倒数；弱币种按 100 单位展示。
- 主源通常覆盖全部 141 种；Frankfurter 兜底可能只返回其支持的白名单子集。
- `updatedAt` 来自主源 `time_last_update_utc` 或备源 `date`。

### 错误响应

| 状态 | `error` | 触发条件 |
|---|---|---|
| 405 | `method_not_allowed` | 非 GET、OPTIONS 方法。 |
| 502 | `upstream_error` | 两个上游均失败，或成功响应过滤后没有有效币种。 |
| 504 | `upstream_timeout` | 两个上游最终均不可用，且至少一次失败被识别为超时或中止。 |

错误体均为 `{"ok":false,"error":"…"}`。每个上游请求超时为 5 秒；前端请求超时为 8 秒。

## CORS 与缓存

- `OPTIONS` 返回 204，允许 `GET, OPTIONS`，预检缓存 86400 秒。
- `Access-Control-Allow-Origin` 默认 `*`，可通过服务端 `ALLOWED_ORIGIN` 收紧。CORS 不是鉴权机制。
- 200 响应：`Cache-Control: public, max-age=1800`。
- JSON 错误响应（405/502/504）：`Cache-Control: no-store`，避免错误被缓存。
- `core.mjs` 没有服务端汇率数据内存缓存；HTTP 缓存由响应头控制，前端另缓存 30 分钟。
- 本地离线模式使用冻结样例，但保留同一白名单、错误和缓存语义。

## 部署到 Supabase

### 当前部署前提

- 当前没有 `supabase/config.toml`，也没有集中端点配置。
- Supabase Edge 默认启用 JWT 网关验证。前端不会自动获得或携带 Supabase JWT，不能把本地同源 `/api/rates` 的访问方式直接套用到 Edge URL。
- 替换端点是源码级修改：需要修改 `index.html` 的 `RATES_ENDPOINT` 常量并重新验证，不存在通过本地配置统一替换端点的前提。
- 单函数部署不等于整站上线。静态站点、端点来源、JWT/CORS、其他函数、密钥和构建产物都需单独安排。

### JWT 策略：二选一

**保留平台默认 JWT 验证：**

```bash
supabase login
supabase functions deploy rates --project-ref <project-ref>
```

前端必须显式取得并发送有效的用户访问令牌，例如 `Authorization: Bearer <用户访问令牌>`。当前核心的 CORS 允许头只有 `Content-Type`，跨域 JWT 请求还需要在 `core.mjs` 中加入 `Authorization` 允许头并核对 `ALLOWED_ORIGIN`；这属于源码级修改，须同时验证 Node 与 Edge。不得把 `service_role` 密钥放入前端。

**需要公开只读代理时：**

先评估滥用、费用、上游限速和隐私风险，并明确平台侧防护措施。关闭 JWT 验证是一项独立的公开端点决策，不属于当前项目的默认部署路径；未完成评估前不要执行，也不要仅凭 CORS 或参数校验把它当作安全边界。

可选地收紧跨域来源：

```bash
supabase secrets set ALLOWED_ORIGIN=https://your-site.example --project-ref <project-ref>
```

两个上游当前均无需密钥，因此不需要上游 API Secret；`ALLOWED_ORIGIN` 是可选 CORS 配置。

### 源码级端点替换

当前源码：

```js
const RATES_ENDPOINT = '/api/rates';
```

Edge 目标写法：

```js
const RATES_ENDPOINT = 'https://<project-ref>.supabase.co/functions/v1/rates';
```

修改 `index.html` 后必须验证实际请求路径、状态码、JWT 和 CORS。`offline-preview/城市气候风险哨兵-离线预览.html` 是构建产物，不手工改端点；需要同步时通过项目既有预览构建入口重建。

## 环境变量注入

当前汇率核心没有通用 `envGet`；`allowedOrigin()` 实际采用“Deno 优先、Node `process.env` 回退”的双运行时读取方式。未来若更换为需要密钥的上游，应沿用该模式，不能只写仅 Deno 可用的 `Deno.env.get`。跨 Node/Deno 的写法示例：

```js
function envGet(name) {
  try {
    if (typeof Deno !== 'undefined' && Deno.env) return Deno.env.get(name) || '';
    if (typeof process !== 'undefined' && process.env) return process.env[name] || '';
  } catch (_) {
    // 环境变量不可读时按未配置处理
  }
  return '';
}

const apiKey = envGet('RATES_API_KEY');
```

该示例是新增密钥时的实现模式，不表示当前已读取 `RATES_API_KEY`。Node `serve.mjs` 从项目根目录的可选 `.env` 注入未定义变量；Edge 使用 Supabase Secrets。密钥不得写入前端、源码、文档、日志或样例。

## 本地开发

在项目根目录执行：

```bash
node serve.mjs
# http://localhost:8787
curl http://localhost:8787/api/rates
```

装有 Supabase CLI 时可用 `supabase functions serve rates` 调试 Deno 入口；CLI 的 JWT 行为按所选部署策略处理，未携带令牌的 401 不能直接判定为核心逻辑故障。

## 前端行为

- 一次请求覆盖上游可提供的白名单币种，跨城市切换复用同一份数据。
- 30 分钟内复用前端缓存；重复调用复用在途请求，切换城市时取消旧请求，过期响应不得回写当前卡片。
- 加载中显示骨架屏；失败时优先展示已有缓存并标注「缓存数据」，否则显示「汇率数据暂不可用」和重试入口。
- 北京使用本币 CNY，不请求汇率接口，直接展示「1.00 CNY · 本币即人民币」。
- 重试会清除汇率缓存；错误响应不被浏览器缓存。

## 检查与相关文档

在项目根目录执行：

```bash
npm run check:backend
npm run validate
```

离线演示、健康出口、气候风险与 LLM 代理见项目根目录 [AGENTS.md](../../../AGENTS.md) 和 [ENVIRONMENT.md](../../../ENVIRONMENT.md)；数据归因见 [DATA_SOURCES.md](../../../DATA_SOURCES.md)。
