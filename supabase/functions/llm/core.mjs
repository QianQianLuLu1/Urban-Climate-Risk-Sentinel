/* 多智能体 LLM 代理核心（2026-10-05 接入，SDG 13 气候行动主线）。
   —— 沿 climate/core.mjs 先例：仅 Web 标准 API（fetch/Request/Response/AbortSignal/crypto.subtle），
      Node 18+ 与 Deno 双运行时；本地由 serve.mjs 以 /api/llm/* 转写注册，线上可部署为 Edge Function。

   路由（均 POST）：
   · /api/llm/exchange —— 长期密钥换 30min HMAC 短期令牌。密钥来源二选一：
       a) 服务端环境变量 LLM_API_KEY（serve.mjs 启动自动加载 .env，仅内存）；
       b) 用户自带密钥经 x-ge-key 请求头进入（沿 GE 密钥面板先例），服务端内存 Map 持有至令牌过期，
          不落盘、不写日志、不回传。两者皆无 → 200 {mode:'demo'}，前端据此进入离线演示模式（非错误）。
   · /api/llm/chat —— Bearer 短期令牌对话补全（OpenAI /chat/completions 兼容透传，支持 tools 与 SSE 流式）。

   安全矩阵：provider/模型双白名单（5 家国产 OpenAI 兼容服务商）；请求体 ≤256KB、messages ≤40、
   单条 content ≤16000 字符、tools ≤40、max_tokens 钳制 ≤2000、temperature 钳制 [0,1]；模型以令牌签发为准；
   限流 exchange 30 次/h/IP、chat 40 次/10min/会话 + 单会话串行；上游连续失败 5 次冷却 30s；
   错误映射 401/403→401、429→429、400→400、超时→504、其余→502；自定义 LLM_BASE_URL 必须过
   assertPublicHttpUrl（仅 http/https，拒绝环回/私有/保留地址）。

   密钥安全边界（对 Agent 的硬性禁令，与 GE 密钥面板 / 气候工具箱条目同款）：任何真实密钥值不得被读取、
   展示、复制、记录或转发到上游 LLM 端点以外目标；文档/日志/响应不得包含真实密钥，日志只允许
   provider/model/会话哈希；上游错误详情出站前撇除密钥（sk- 通用模式 + 当前密钥精确匹配）。 */

/* ------------------------------------------------------------ 基础工具 */
function envGet(name) {
  try {
    if (typeof Deno !== 'undefined' && Deno.env) return Deno.env.get(name) || '';
    if (typeof process !== 'undefined' && process.env) return process.env[name] || '';
  } catch (_) { /* 环境不可读时按未配置处理 */ }
  return '';
}

const TE = new TextEncoder();
const TD = new TextDecoder();

function b64urlEncode(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(str) {
  const pad = str.length % 4 ? 4 - (str.length % 4) : 0;
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const clampNum = (v, a, b) => (v < a ? a : v > b ? b : v);

function assertPublicHttpUrl(raw) {
  let u;
  try { u = new URL(raw); } catch (_err) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase(); /* WHATWG URL：IPv6 字面量保留方括号 */
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  /* IPv6 环回/ULA/link-local 直接拒绝（仅对含冒号的主机做 v6 判定，避免误伤 fc/fd 开头的普通域名） */
  if (bare.includes(':') && (bare === '::1' || bare === '::' || /^(f[cd]|fe80)/.test(bare))) return null;
  /* IPv4 映射/内嵌地址：WHATWG 把 ::ffff:127.0.0.1 归一化为十六进制 ::ffff:7f00:1，
     解出末两个 hextet 还原点分四段后再过私网/保留段判定 */
  const em = /^(::ffff:|::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(bare);
  if (em) {
    const hi = parseInt(em[2], 16), lo = parseInt(em[3], 16);
    const v4 = ((hi >> 8) & 255) + '.' + (hi & 255) + '.' + ((lo >> 8) & 255) + '.' + (lo & 255);
    if (/^127\.|^10\.|^192\.168\.|^169\.254\.|^0\.|^2[2-5]\d\./.test(v4)) return null;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(v4)) return null;
  }
  if (/^127\.|^10\.|^192\.168\.|^169\.254\.|^0\.|^2[2-5]\d\./.test(bare)) return null;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(bare)) return null;
  return u;
}

/* 上游错误详情撇除密钥样式（sk-…），防上游回显进入本地日志/前端 */
function scrubKey(text) {
  return String(text || '').replace(/sk-[A-Za-z0-9_\-]{4,}/g, 'sk-***');
}

/* ------------------------------------------------------------ provider 白名单 */
const LLM_PROVIDERS = {
  deepseek: {
    label: 'DeepSeek（深度求索）',
    base: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    keyRe: /^sk-[A-Za-z0-9]{16,}$/
  },
  glm: {
    label: '智谱 GLM',
    base: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    models: ['glm-4-flash', 'glm-4-air', 'glm-4-plus'],
    keyRe: /^[A-Za-z0-9.\-]{16,}$/
  },
  kimi: {
    label: 'Kimi（月之暗面）',
    base: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'kimi-latest'],
    keyRe: /^sk-[A-Za-z0-9]{16,}$/
  },
  qwen: {
    label: '通义千问（阿里云百炼）',
    base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    models: ['qwen-turbo', 'qwen-plus', 'qwen-max'],
    keyRe: /^sk-[A-Za-z0-9]{16,}$/
  },
  siliconflow: {
    label: 'SiliconFlow（硅基流动）',
    base: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3',
    models: ['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-V2.5', 'Qwen/Qwen2.5-72B-Instruct'],
    keyRe: /^sk-[A-Za-z0-9]{16,}$/
  }
};

/* 配置解析：provider 以显式覆盖 > env LLM_PROVIDER > 默认 deepseek；
   模型只允许白名单内（env LLM_MODEL 不在白名单时回落默认）；base 以 provider 常量为默认，
   env LLM_BASE_URL 仅在服务端 env 密钥场景生效（用户自带密钥场景禁止自定义 base，防中转），且必须公网。 */
function resolveConfig(providerOverride) {
  const envProv = (envGet('LLM_PROVIDER') || '').trim().toLowerCase();
  const provName = LLM_PROVIDERS[providerOverride || ''] ? providerOverride
    : (LLM_PROVIDERS[envProv] ? envProv : 'deepseek');
  const prov = LLM_PROVIDERS[provName];
  let base = prov.base;
  const envBase = (envGet('LLM_BASE_URL') || '').trim();
  if (envBase && !providerOverride) {
    const u = assertPublicHttpUrl(envBase);
    if (u) base = envBase.replace(/\/+$/, '');
  }
  let model = prov.model;
  const envModel = (envGet('LLM_MODEL') || '').trim();
  if (envModel && prov.models.includes(envModel)) model = envModel;
  return { name: provName, label: prov.label, base, model, models: prov.models.slice(), keyRe: prov.keyRe };
}

/* ------------------------------------------------------------ 短期令牌（HMAC-SHA256） */
const TOKEN_TTL_S = 1800;
let tokenSecret = null;
function processSecret() {
  if (!tokenSecret) {
    const b = new Uint8Array(32);
    crypto.getRandomValues(b);
    tokenSecret = b; /* 进程级随机：重启即失效，令牌本身 30min TTL */
  }
  return tokenSecret;
}
async function hmacSign(payloadB64) {
  const key = await crypto.subtle.importKey('raw', processSecret(), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, TE.encode(payloadB64));
  return b64urlEncode(new Uint8Array(sig));
}
async function signToken(payload) {
  const body = b64urlEncode(TE.encode(JSON.stringify(payload)));
  return 'v1.' + body + '.' + (await hmacSign(body));
}
/* 常时时间比较：避免验签走 String !== 的短路边信道 */
function safeEqual(a, b) {
  const sa = String(a), sb = String(b);
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}
async function verifyToken(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) return null;
    if (!safeEqual(await hmacSign(parts[1]), parts[2])) return null;
    const payload = JSON.parse(TD.decode(b64urlDecode(parts[1])));
    if (!payload || typeof payload !== 'object') return null;
    if (!payload.exp || Date.now() / 1000 > payload.exp) return null;
    if (!LLM_PROVIDERS[payload.p]) return null;
    return payload;
  } catch (_err) { return null; }
}

/* 用户自带密钥：仅存内存，随令牌过期清理（jti → key），不落盘不写日志 */
const userKeys = new Map();
/* 硬容量上限：清过期后仍超限时按插入序淘汰最旧，防伪造 XFF / 合法格式密钥刷爆内存 */
function capOldest(map, cap) {
  for (const k of map.keys()) { if (map.size <= cap) break; map.delete(k); }
}
function stashUserKey(jti, key, expMs) {
  const now = Date.now();
  for (const [k, v] of userKeys) if (v.expMs <= now) userKeys.delete(k);
  capOldest(userKeys, 512);
  userKeys.set(jti, { key, expMs });
}
function takeUserKey(jti) {
  const v = userKeys.get(jti);
  if (!v || v.expMs <= Date.now()) { userKeys.delete(jti); return ''; }
  return v.key;
}

/* ------------------------------------------------------------ 限流 / 冷却 */
const rateExchange = new Map(); /* ip → {win, n} */
const rateChat = new Map();    /* session → {win, n} */
const busySessions = new Set();
const EXCHANGE_LIMIT = 30, EXCHANGE_WIN_MS = 3600_000;
const CHAT_LIMIT = 40, CHAT_WIN_MS = 600_000;
let llmFailStreak = 0, llmCoolUntil = 0;

function pruneRate(map, winMs, now) {
  for (const [k, v] of map) if (now - v.win >= winMs) map.delete(k);
}
function hitRate(map, key, limit, winMs, now) {
  if (map.size > 512) { pruneRate(map, winMs, now); capOldest(map, 512); }
  const rec = map.get(key);
  if (!rec || now - rec.win >= winMs) { map.set(key, { win: now, n: 1 }); return true; }
  if (rec.n >= limit) return false;
  rec.n += 1;
  return true;
}

/* ------------------------------------------------------------ 请求体校验 */
const LLM_LIMITS = { body: 262144, exchangeBody: 2048, messages: 40, content: 16000, toolCalls: 16, tools: 40, maxTokens: 2000 };
const MESSAGE_ROLES = ['system', 'user', 'assistant', 'tool'];

function validateChatBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return '请求体需为 JSON 对象';
  if (body.stream !== undefined && typeof body.stream !== 'boolean') return 'stream 需为布尔值';
  if (body.model !== undefined && typeof body.model !== 'string') return 'model 需为字符串';
  if (body.temperature !== undefined && (typeof body.temperature !== 'number' || !isFinite(body.temperature))) return 'temperature 需为数字';
  if (body.max_tokens !== undefined && (typeof body.max_tokens !== 'number' || !isFinite(body.max_tokens))) return 'max_tokens 需为数字';
  const msgs = body.messages;
  if (!Array.isArray(msgs) || msgs.length < 1) return 'messages 需为非空数组';
  if (msgs.length > LLM_LIMITS.messages) return 'messages 不能超过 ' + LLM_LIMITS.messages + ' 条';
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m || typeof m !== 'object' || Array.isArray(m)) return 'messages[' + i + '] 需为对象';
    if (!MESSAGE_ROLES.includes(m.role)) return 'messages[' + i + '].role 非法';
    if (typeof m.content === 'string') {
      if (m.content.length > LLM_LIMITS.content) return 'messages[' + i + '].content 超长（≤' + LLM_LIMITS.content + ' 字符）';
    } else if (!(m.role === 'assistant' && m.content == null && Array.isArray(m.tool_calls))) {
      return 'messages[' + i + '] 缺少 content';
    }
    if (m.role === 'tool' && typeof m.tool_call_id !== 'string') return 'messages[' + i + '] 为 tool 消息时缺少 tool_call_id';
    if (m.tool_calls !== undefined) {
      if (!Array.isArray(m.tool_calls) || m.tool_calls.length > LLM_LIMITS.toolCalls) return 'messages[' + i + '].tool_calls 非法';
      for (const c of m.tool_calls) {
        if (!c || typeof c !== 'object' || typeof c.id !== 'string' || c.type !== 'function'
          || !c.function || typeof c.function.name !== 'string' || typeof c.function.arguments !== 'string') {
          return 'messages[' + i + '].tool_calls 元素形状非法';
        }
      }
    }
  }
  if (body.tools !== undefined) {
    if (!Array.isArray(body.tools) || body.tools.length > LLM_LIMITS.tools) return 'tools 需为数组且 ≤' + LLM_LIMITS.tools + ' 项';
    for (const t of body.tools) {
      if (!t || typeof t !== 'object' || t.type !== 'function' || !t.function
        || typeof t.function.name !== 'string' || !/^[A-Za-z0-9_\-]{1,64}$/.test(t.function.name)) return 'tools 元素需为合法 function 定义';
      if (t.function.description !== undefined && typeof t.function.description !== 'string') return 'tools description 非法';
      if (t.function.parameters !== undefined && (typeof t.function.parameters !== 'object' || t.function.parameters === null)) return 'tools parameters 非法';
    }
  }
  return '';
}

/* ------------------------------------------------------------ CORS / 响应 */
function allowedOrigin(req) {
  const allow = (envGet('ALLOWED_ORIGIN') || '*').trim();
  if (allow === '*') return '*';
  const origin = req.headers.get('origin') || '';
  return origin && origin === allow ? allow : '';
}
function json(req, body, status) {
  const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  const o = allowedOrigin(req);
  if (o) { h['Access-Control-Allow-Origin'] = o; h['Vary'] = 'Origin'; }
  return new Response(JSON.stringify(body), { status: status || 200, headers: h });
}
function preflightHeaders(req) {
  const h = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-ge-key, x-ge-provider',
    'Access-Control-Max-Age': '86400'
  };
  const o = allowedOrigin(req);
  if (o) h['Access-Control-Allow-Origin'] = o;
  return h;
}

/* ------------------------------------------------------------ 工具函数 */
function newId() {
  return (typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}
function keyHash(k) {
  /* 仅用于日志分桶展示，不还原明文：FNV-1a */
  let h = 0x811c9dc5;
  for (let i = 0; i < k.length; i++) { h ^= k.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
  return h.toString(36);
}

/* ------------------------------------------------------------ /api/llm/exchange */
async function handleExchange(req) {
  const now = Date.now();
  const ip = ((req.headers.get('x-forwarded-for') || '').split(',')[0].trim()) || 'local';
  if (!hitRate(rateExchange, ip, EXCHANGE_LIMIT, EXCHANGE_WIN_MS, now)) {
    return json(req, { ok: false, error: 'rate_limited', message: '令牌申请过于频繁，请稍后再试' }, 429);
  }
  /* Edge 侧无代理层 cap：先按粗字节上限拒收（exchangeBody 为 2048 字符，CJK 最多 3 字节/符，8KB 绰绰有余） */
  const cl = Number(req.headers.get('content-length') || 0);
  if (cl > 8192) return json(req, { ok: false, error: 'body_too_large', message: '请求体过大' }, 413);
  let body = {};
  try {
    const text = await req.text();
    if (text.length > LLM_LIMITS.exchangeBody) return json(req, { ok: false, error: 'body_too_large', message: '请求体过大' }, 413);
    if (text) body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
  } catch (_err) {
    return json(req, { ok: false, error: 'bad_request', message: '请求体不是合法 JSON' }, 400);
  }

  const cfg = resolveConfig((req.headers.get('x-ge-provider') || '').trim().toLowerCase());
  const envKey = envGet('LLM_API_KEY').trim();
  const userKey = (req.headers.get('x-ge-key') || '').trim();

  let key = '', fromUser = false;
  if (userKey) {
    if (!cfg.keyRe.test(userKey)) {
      return json(req, { ok: false, error: 'invalid_key', message: '密钥格式不符合所选服务商要求' }, 401);
    }
    key = userKey;
    fromUser = true;
  } else if (envKey) {
    key = envKey;
  }
  if (!key) {
    /* 零密钥：返回 demo 语义（200，非错误），前端据此进入离线演示模式 */
    return json(req, { ok: true, mode: 'demo', provider: cfg.name, model: cfg.model, message: '未配置大模型密钥，进入离线演示模式' });
  }

  const session = (typeof body.session === 'string' && body.session.length <= 64 && /^[\w\-]+$/.test(body.session)) ? body.session : newId();
  const jti = newId();
  const payload = { p: cfg.name, m: cfg.model, s: session, j: jti, iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + TOKEN_TTL_S };
  if (fromUser) stashUserKey(jti, key, now + TOKEN_TTL_S * 1000);
  const token = await signToken(payload);
  console.info('[llm] exchange provider=' + cfg.name + ' model=' + cfg.model + ' from=' + (fromUser ? 'user' : 'env') + ' session=' + keyHash(session));
  return json(req, { ok: true, mode: 'live', token, provider: cfg.name, model: cfg.model, session, expires_in: TOKEN_TTL_S, models: cfg.models });
}

/* ------------------------------------------------------------ /api/llm/chat */
function mapUpstreamError(req, status, detail, userKey) {
  let d = String(detail || '');
  /* 精确撇除当前密钥（覆盖 GLM 等非 sk- 形态），再过 sk- 通用模式兜底 */
  if (userKey) d = d.split(userKey).join('***');
  d = scrubKey(d);
  if (status === 401 || status === 403) return json(req, { ok: false, error: 'llm_auth', message: '上游拒绝了密钥' + (d ? '：' + d : '') }, 401);
  if (status === 429) return json(req, { ok: false, error: 'llm_rate_limited', message: '上游限流，请稍后再试' }, 429);
  if (status === 400) return json(req, { ok: false, error: 'llm_bad_request', message: '上游拒绝请求参数' + (d ? '：' + d : '') }, 400);
  return json(req, { ok: false, error: 'llm_upstream', message: '大模型上游不可达' + (d ? '：' + d : '') }, 502);
}

async function handleChat(req) {
  const now = Date.now();
  if (now < llmCoolUntil) {
    return json(req, { ok: false, error: 'llm_cooldown', message: '上游连续失败，冷却中，请稍后再试' }, 503);
  }
  const auth = req.headers.get('authorization') || '';
  const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  if (!m) return json(req, { ok: false, error: 'no_token', message: '缺少访问令牌' }, 401);
  const payload = await verifyToken(m[1]);
  if (!payload) return json(req, { ok: false, error: 'bad_token', message: '访问令牌无效或已过期，请重新获取' }, 401);
  if (!hitRate(rateChat, payload.s, CHAT_LIMIT, CHAT_WIN_MS, now)) {
    return json(req, { ok: false, error: 'rate_limited', message: '对话请求过于频繁，请稍后再试' }, 429);
  }
  if (busySessions.has(payload.s)) {
    return json(req, { ok: false, error: 'busy', message: '上一个请求仍在处理中' }, 429);
  }
  /* Edge 侧无代理层 cap：先按粗字节上限拒收（256K 字符 CJK 最多 ~768KB，1MB 预检不误伤合法体） */
  const cl = Number(req.headers.get('content-length') || 0);
  if (cl > 1048576) return json(req, { ok: false, error: 'body_too_large', message: '请求体过大（≤256KB）' }, 413);

  /* 单会话串行：准入即持锁，直至响应结束——非流式由 finally 释放；流式由流生命周期释放。
     持锁期间读体/校验产生的并发同会话请求一律 429 busy（即期望语义） */
  busySessions.add(payload.s);
  let streaming = false;
  try {
    let text = '';
    try { text = await req.text(); } catch (_err) {
      return json(req, { ok: false, error: 'bad_request', message: '无法读取请求体' }, 400);
    }
    if (text.length > LLM_LIMITS.body) return json(req, { ok: false, error: 'body_too_large', message: '请求体过大（≤256KB）' }, 413);
    let body;
    try { body = JSON.parse(text); } catch (_err) {
      return json(req, { ok: false, error: 'bad_request', message: '请求体不是合法 JSON' }, 400);
    }
    const shapeErr = validateChatBody(body);
    if (shapeErr) return json(req, { ok: false, error: 'invalid_params', message: shapeErr }, 400);
    if (body.model && body.model !== payload.m) {
      return json(req, { ok: false, error: 'model_mismatch', message: '模型与令牌签发不一致，请重新获取令牌' }, 400);
    }

    /* provider 以令牌签发为准（verifyToken 已对 payload.p 做白名单校验）；模型仍按 env 白名单复核漂移 */
    const cfg = resolveConfig(payload.p);
    if (cfg.model !== payload.m) {
      return json(req, { ok: false, error: 'model_mismatch', message: '服务端配置已变更，请重新获取令牌' }, 400);
    }
    const key = takeUserKey(payload.j) || envGet('LLM_API_KEY').trim();
    if (!key) return json(req, { ok: false, error: 'llm_not_configured', message: '服务端未配置大模型密钥' }, 503);

    const temperature = typeof body.temperature === 'number' ? clampNum(body.temperature, 0, 1) : 0.3;
    const maxTokens = typeof body.max_tokens === 'number' ? Math.max(1, Math.min(LLM_LIMITS.maxTokens, Math.floor(body.max_tokens))) : 1500;

    try {
      const upstream = await fetch(cfg.base + '/chat/completions', {
        method: 'POST',
        signal: AbortSignal.timeout(180000),
        headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: payload.m,
          messages: body.messages,
          tools: Array.isArray(body.tools) ? body.tools : undefined, /* tools 往返：透传给上游（无 tools 时 JSON.stringify 自动省略） */
          stream: !!body.stream,
          temperature,
          max_tokens: maxTokens
        })
      });
      if (!upstream.ok) {
        if (upstream.status >= 500) {
          llmFailStreak += 1;
          if (llmFailStreak >= 5) { llmCoolUntil = Date.now() + 30000; llmFailStreak = 0; }
        }
        let detail = '';
        try {
          const j = await upstream.json();
          detail = (j && j.error && (j.error.message || j.error)) || (j && j.message) || '';
        } catch (_err) { try { detail = (await upstream.text()).slice(0, 300); } catch (_e2) { /* 忽略 */ } }
        return mapUpstreamError(req, upstream.status, detail, key);
      }
      if (body.stream && (upstream.headers.get('content-type') || '').includes('text/event-stream')) {
        llmFailStreak = 0;
        const h = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' };
        const o = allowedOrigin(req);
        if (o) h['Access-Control-Allow-Origin'] = o;
        /* SSE 流式透传：包一层 ReadableStream，锁随流生命周期释放（读完/出错/客户端断开 cancel 三路径） */
        streaming = true;
        const reader = upstream.body.getReader();
        const wrapped = new ReadableStream({
          async pull(controller) {
            try {
              const rd = await reader.read();
              if (rd.done) { busySessions.delete(payload.s); controller.close(); return; }
              controller.enqueue(rd.value);
            } catch (err) { busySessions.delete(payload.s); controller.error(err); }
          },
          cancel() {
            try { reader.cancel(); } catch (_e) { /* 忽略 */ }
            busySessions.delete(payload.s);
          }
        });
        return new Response(wrapped, { status: 200, headers: h });
      }
      llmFailStreak = 0;
      return json(req, await upstream.json());
    } catch (err) {
      llmFailStreak += 1;
      if (llmFailStreak >= 5) { llmCoolUntil = Date.now() + 30000; llmFailStreak = 0; }
      const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return json(req, {
        ok: false,
        error: timeout ? 'llm_unreachable' : 'llm_upstream',
        message: timeout ? '大模型上游超时' : '大模型上游不可达'
      }, timeout ? 504 : 502);
    }
  } finally {
    if (!streaming) busySessions.delete(payload.s);
  }
}

/* ------------------------------------------------------------ 路由入口 */
export async function handleLlmRoute(req) {
  let path = '';
  try {
    /* 挂载点无关：本地 /api/llm/* 与 Edge /functions/v1/llm/* 均取尾段路由名 */
    const pm = new URL(req.url).pathname.match(/\/llm\/([a-z]+)\/?$/);
    path = pm ? pm[1] : '';
  } catch (_err) { /* 保空 */ }
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: preflightHeaders(req) });
  if (req.method !== 'POST') return json(req, { ok: false, error: 'method_not_allowed', message: '仅支持 POST' }, 405);
  if (path === 'exchange') return handleExchange(req);
  if (path === 'chat') return handleChat(req);
  return json(req, { ok: false, error: 'unknown_route', message: '未知 LLM 路由' }, 404);
}

/* ------------------------------------------------------------ 自测导出 */
export const __test = {
  LLM_PROVIDERS, LLM_LIMITS, TOKEN_TTL_S,
  signToken, verifyToken, resolveConfig, validateChatBody, hitRate,
  b64urlEncode, b64urlDecode, scrubKey, assertPublicHttpUrl, safeEqual, mapUpstreamError, handleChat, busySessions,
  __resetState() {
    rateExchange.clear(); rateChat.clear(); busySessions.clear(); userKeys.clear();
    llmFailStreak = 0; llmCoolUntil = 0;
  }
};
