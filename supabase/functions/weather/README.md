# 实时天气 Edge Function（Open-Meteo 代理）

展签面板的「实时天气」通过共享 `core.mjs` 获取当前温度与天气状况。本地主版本使用同源 `/api/weather`，Supabase Edge 使用 `/functions/v1/weather`；两者调用同一核心逻辑。

数据源为 [Open-Meteo Forecast](https://open-meteo.com/)，当前免费、无需注册、无需密钥，许可口径为 CC BY 4.0。前端不直接访问该第三方 API。

```text
index.html
  ├─ 本地：GET /api/weather ──▶ serve.mjs ──┐
  └─ Edge：GET /functions/v1/weather ──────┤
                                          ▼
                              api.open-meteo.com/v1/forecast
                                          │
                                          ▼
                              JSON：温度 / WMO 码 / 中文状况
```

## 文件与运行边界

| 文件 | 职责 |
|---|---|
| `index.ts` | Supabase Deno 入口，仅以 `Deno.serve` 包装共享核心。 |
| `core.mjs` | 城市白名单、参数校验、Open-Meteo 请求、WMO 中文映射、CORS 与错误契约；同时供 Node `serve.mjs` 和 Deno Edge 使用。 |
| `../../../serve.mjs` | 本地静态托管与 `/api/weather` 代理；离线模式可重放冻结样例。 |
| `../../../index.html` | `WEATHER_ENDPOINT` 端点常量、10 分钟前端缓存、在途请求去重、取消与降级展示。 |

`core.mjs` 只依赖 Web 标准 API。新增运行时环境变量读取时不得破坏 Node/Deno 双运行时兼容。

## 当前接口契约

### 请求

| 项目 | 当前规则 |
|---|---|
| 方法 | `GET`；`OPTIONS` 返回 204 预检响应。其他方法返回 405。 |
| `city` | 可选。先 `trim` 再转小写；命中白名单时直接使用服务端坐标，并优先于请求中的 `lat`/`lon`。 |
| 八城白名单 | `beijing`、`tokyo`、`singapore`、`paris`、`london`、`newyork`、`rio`、`sydney`。 |
| `lat` / `lon` | 可选。必须能解析为有限数，纬度范围 `[-90, 90]`，经度范围 `[-180, 180]`；坐标按 4 位小数取整后转发。 |
| 坐标模式 | 未命中白名单但提供合法坐标时接受请求；只提供未知 `city` 且没有合法坐标时返回 400。 |
| 上游地址 | 固定为 Open-Meteo，不接受调用方指定任意 URL。 |

示例：

```bash
curl 'http://localhost:8787/api/weather?city=beijing'
curl 'http://localhost:8787/api/weather?lat=39.9&lon=116.4'
```

### 成功响应

```json
{
  "ok": true,
  "city": "beijing",
  "temp": 18.4,
  "code": 2,
  "cond": "晴间多云",
  "observedAt": "2026-01-01T12:15"
}
```

- `temp` 为当前温度，保留 1 位小数。
- `code` 为 WMO 天气码；`cond` 使用核心中的中文映射，未知码映射为 `—`。
- `observedAt` 原样返回上游 `current.time`。
- 纯坐标请求未传 `city` 时，响应 `city` 为空串；未知 id 配合合法坐标时，响应保留该请求 id。

### 错误响应

| 状态 | `error` | 触发条件 |
|---|---|---|
| 400 | `invalid_city` | 白名单未命中，且缺少合法经纬度。 |
| 405 | `method_not_allowed` | 非 GET、OPTIONS 方法。 |
| 502 | `upstream_error` | 上游非 2xx、响应非 JSON、JSON 缺少有效的 `temperature_2m` 或 `weather_code`，或网络错误。 |
| 504 | `upstream_timeout` | 上游请求超时或被中止。 |

错误体均为 `{"ok":false,"error":"…"}`。核心上游超时为 5 秒；前端请求超时为 8 秒。

## CORS 与缓存

- `OPTIONS` 返回 204，允许 `GET, OPTIONS`，预检缓存 86400 秒。
- `Access-Control-Allow-Origin` 默认 `*`，可通过服务端 `ALLOWED_ORIGIN` 收紧。CORS 不是鉴权机制。
- 200 响应：`Cache-Control: public, max-age=600`。
- JSON 错误响应（400/405/502/504）：`Cache-Control: no-store`，避免错误被缓存。
- `core.mjs` 没有服务端天气数据内存缓存；HTTP 缓存由响应头控制，前端另按城市缓存 10 分钟。
- 本地离线模式使用冻结样例，但保留同一参数校验、错误和缓存语义。

## 部署到 Supabase

### 当前部署前提

- 当前没有 `supabase/config.toml`，也没有集中端点配置。
- Supabase Edge 默认启用 JWT 网关验证。前端不会自动获得或携带 Supabase JWT，不能把本地同源 `/api/weather` 的访问方式直接套用到 Edge URL。
- 替换端点是源码级修改：需要修改 `index.html` 的 `WEATHER_ENDPOINT` 常量并重新验证，不存在通过本地配置统一替换端点的前提。
- 单函数部署不等于整站上线。静态站点、端点来源、JWT/CORS、其他函数、密钥和构建产物都需单独安排。

### JWT 策略：二选一

**保留平台默认 JWT 验证：**

```bash
supabase login
supabase functions deploy weather --project-ref <project-ref>
```

前端必须显式取得并发送有效的用户访问令牌，例如 `Authorization: Bearer <用户访问令牌>`。当前核心的 CORS 允许头只有 `Content-Type`，跨域 JWT 请求还需要在 `core.mjs` 中加入 `Authorization` 允许头并核对 `ALLOWED_ORIGIN`；这属于源码级修改，须同时验证 Node 与 Edge。不得把 `service_role` 密钥放入前端。

**需要公开只读代理时：**

先评估滥用、费用、上游限速和隐私风险，并明确平台侧防护措施。关闭 JWT 验证是一项独立的公开端点决策，不属于当前项目的默认部署路径；未完成评估前不要执行，也不要仅凭 CORS 或参数校验把它当作安全边界。

可选地收紧跨域来源：

```bash
supabase secrets set ALLOWED_ORIGIN=https://your-site.example --project-ref <project-ref>
```

Open-Meteo 当前无需密钥，因此不需要上游 API Secret；`ALLOWED_ORIGIN` 是可选 CORS 配置。

### 源码级端点替换

当前源码：

```js
const WEATHER_ENDPOINT = '/api/weather';
```

Edge 目标写法：

```js
const WEATHER_ENDPOINT = 'https://<project-ref>.supabase.co/functions/v1/weather';
```

修改 `index.html` 后必须验证实际请求路径、状态码、JWT 和 CORS。`offline-preview/城市气候风险哨兵-离线预览.html` 是构建产物，不手工改端点；需要同步时通过项目既有预览构建入口重建。

## 环境变量注入

当前天气核心没有通用 `envGet`；`allowedOrigin()` 实际采用“Deno 优先、Node `process.env` 回退”的双运行时读取方式。未来若更换为需要密钥的上游，应沿用该模式，不能只写仅 Deno 可用的 `Deno.env.get`。跨 Node/Deno 的写法示例：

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

const apiKey = envGet('WEATHER_API_KEY');
```

该示例是新增密钥时的实现模式，不表示当前已读取 `WEATHER_API_KEY`。Node `serve.mjs` 从项目根目录的可选 `.env` 注入未定义变量；Edge 使用 Supabase Secrets。密钥不得写入前端、源码、文档、日志或样例。

## 本地开发

在项目根目录执行：

```bash
node serve.mjs
# http://localhost:8787
curl 'http://localhost:8787/api/weather?city=beijing'
```

装有 Supabase CLI 时可用 `supabase functions serve weather` 调试 Deno 入口；CLI 的 JWT 行为按所选部署策略处理，未携带令牌的 401 不能直接判定为核心逻辑故障。

## 前端行为

- 八城以 `city=<id>` 请求；全球首都同时携带 id 与坐标，由核心按白名单优先规则解析。
- 同一城市 10 分钟内复用前端缓存；同一城市的重复调用复用在途请求，切换城市时取消旧请求，过期响应不得回写当前卡片。
- 加载中显示骨架屏；失败时优先展示已有缓存并标注「缓存数据」，否则显示「天气数据暂不可用」和重试入口。
- 重试会清除该城缓存；错误响应不被浏览器缓存。

## 检查与相关文档

在项目根目录执行：

```bash
npm run check:backend
npm run validate
```

离线演示、健康出口、气候风险与 LLM 代理见项目根目录 [AGENTS.md](../../../AGENTS.md) 和 [ENVIRONMENT.md](../../../ENVIRONMENT.md)；数据归因见 [DATA_SOURCES.md](../../../DATA_SOURCES.md)。
