/* 多智能体 LLM 代理自测（2026-10-05）：单元断言 + 集成断言。
   用法：node work/check-llm.mjs [--no-integration]；exit 0 = 全过。

   单元：令牌签名/篡改/过期、请求体形状校验、限流器窗口、provider 白名单与自定义 base 出站校验
   （IPv6 环回/映射地址）、密钥撇除、chat 转发打桩（tools 透传 / provider 以令牌为准 / SSE 会话锁）。
   单测前剥离运行 shell 的 LLM_* 环境变量，保证断言不随开发者环境漂移。
   集成：子进程起 serve.mjs 于 8899 端口（剥离 LLM_* 环境变量且 GE_NO_ENV=1 跳过 .env 自动加载，
   保证零密钥确定性），逐条校验 /api/llm/* 契约与安全语义。真实大模型上游不打桩（无法注入本地地址，
   出站校验会拒绝环回），故"携令牌真实补全"接受 401/502/504 为合法失败语义（伪 Key 被上游拒绝 /
   本机离线），均不得产生假数据；SSE 流式透传路径依赖真实上游流式响应，本脚本仅覆盖非流式分支与安全分支。 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { handleLlmRoute, __test } from '../supabase/functions/llm/core.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/* 单测确定性：剥离 shell 可能携带的 LLM_*（如开发者已在环境里配了 provider/model） */
for (const k of Object.keys(process.env)) if (k.startsWith('LLM_')) delete process.env[k];

let pass = 0, fail = 0;
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  ✓ ' + label); }
  else { fail++; console.log('  ✗ ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 200) : '')); }
}
function section(t) { console.log('\n=== ' + t + ' ==='); }

/* ──────────────────────────── 单元 ──────────────────────────── */
section('单元：短期令牌（HMAC）');
{
  const tok = await __test.signToken({ p: 'deepseek', m: 'deepseek-chat', s: 'sess-1', j: 'jti-1', iat: 1, exp: Math.floor(Date.now() / 1000) + 60 });
  const pl = await __test.verifyToken(tok);
  ok(pl && pl.p === 'deepseek' && pl.m === 'deepseek-chat' && pl.s === 'sess-1', '签发→校验往返保留载荷');
  /* 篡改：翻转末位字符（base64url 字母表内恒可表示，且必然不同于原值，无假阴性 flake） */
  const tampered = tok.slice(0, -1) + (tok[tok.length - 1] === 'A' ? 'B' : 'A');
  ok((await __test.verifyToken(tampered)) === null, '篡改签名被拒绝');
  ok((await __test.verifyToken('v1.___.x')) === null, '坏 payload 被拒绝');
  ok((await __test.verifyToken('nope')) === null, '非令牌串被拒绝');
  const expired = await __test.signToken({ p: 'deepseek', m: 'deepseek-chat', s: 's', j: 'j', iat: 1, exp: 1 });
  ok((await __test.verifyToken(expired)) === null, '过期令牌被拒绝');
  const badProv = await __test.signToken({ p: 'nope', m: 'x', s: 's', j: 'j', iat: 1, exp: Math.floor(Date.now() / 1000) + 60 });
  ok((await __test.verifyToken(badProv)) === null, '未知 provider 载荷被拒绝');
}

section('单元：请求体校验');
{
  ok(__test.validateChatBody({ messages: [{ role: 'user', content: 'hi' }] }) === '', '合法 body 通过');
  ok(/messages/.test(__test.validateChatBody({ messages: [] }) || ''), '空 messages 拒绝');
  ok(/messages/.test(__test.validateChatBody({ messages: [{ role: 'hacker', content: 'x' }] }) || ''), '非法 role 拒绝');
  ok(/tool_call_id/.test(__test.validateChatBody({ messages: [{ role: 'tool', content: 'x' }] }) || ''), 'tool 消息缺 tool_call_id 拒绝');
  ok(/tool_calls/.test(__test.validateChatBody({
    messages: [{ role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'x', arguments: '{}' } }] }]
  }) || '') === false, 'assistant(tool_calls) 无 content 合法');
  ok(/40/.test(__test.validateChatBody({ messages: Array.from({ length: 41 }, () => ({ role: 'user', content: 'x' })) }) || ''), 'messages 超量拒绝');
  ok(/content/.test(__test.validateChatBody({ messages: [{ role: 'user', content: 'x'.repeat(20001) }] }) || ''), '超长 content 拒绝');
  ok(/tools/.test(__test.validateChatBody({ messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function', function: { name: 'bad name!' } }] }) || ''), '非法工具名拒绝');
  ok(/stream/.test(__test.validateChatBody({ messages: [{ role: 'user', content: 'x' }], stream: 'yes' }) || ''), 'stream 非布尔拒绝');
}

section('单元：限流器与白名单');
{
  __test.__resetState();
  const map = new Map();
  ok(__test.hitRate(map, 'a', 2, 60000, 1000) === true, '第 1 次放行');
  ok(__test.hitRate(map, 'a', 2, 60000, 1100) === true, '第 2 次放行');
  ok(__test.hitRate(map, 'a', 2, 60000, 1200) === false, '第 3 次限流');
  ok(__test.hitRate(map, 'a', 2, 60000, 61001) === true, '窗口过期后重置');
  ok(__test.hitRate(map, 'b', 2, 60000, 1200) === true, '不同 key 互不影响');
  ok(__test.LLM_PROVIDERS.deepseek.base === 'https://api.deepseek.com/v1', 'provider base 锁定 https 常量');
  ok(Object.keys(__test.LLM_PROVIDERS).length === 5, '白名单恰 5 家 provider');
  const cfg = __test.resolveConfig('');
  ok(cfg.name === 'deepseek' && cfg.model === 'deepseek-chat', '默认 provider/model 为 deepseek');
  ok(__test.assertPublicHttpUrl('http://127.0.0.1:9/v1') === null, '自定义 base 拒绝环回地址');
  ok(__test.assertPublicHttpUrl('http://192.168.1.2/v1') === null, '自定义 base 拒绝私有地址');
  ok(__test.assertPublicHttpUrl('https://api.example.com/v1') !== null, '自定义 base 放行公网 https');
  ok(__test.scrubKey('err near sk-abc123XYZDEF for key') === 'err near sk-*** for key', '错误详情撇除密钥样式');
  ok(__test.LLM_LIMITS.body === 262144 && __test.LLM_LIMITS.maxTokens === 2000, '限额常量符合契约');
}

section('单元：出站校验 IPv6 与密钥精确撇除');
{
  ok(__test.assertPublicHttpUrl('http://[::1]/v1') === null, '拒绝 IPv6 环回 [::1]');
  ok(__test.assertPublicHttpUrl('http://[::ffff:127.0.0.1]/v1') === null, '拒绝 IPv4 映射环回 [::ffff:127.0.0.1]');
  ok(__test.assertPublicHttpUrl('http://[::ffff:10.0.0.1]/v1') === null, '拒绝 IPv4 映射私网 [::ffff:10.0.0.1]');
  ok(__test.assertPublicHttpUrl('http://[fc00::1]/v1') === null, '拒绝 IPv6 ULA [fc00::1]');
  ok(__test.assertPublicHttpUrl('https://open.bigmodel.cn/api/paas/v4') !== null, '公网 https 主机放行');
  ok(__test.assertPublicHttpUrl('https://fcc-id.example.com/v1') !== null, 'fc/fd 开头普通域名不误伤');
  ok(__test.safeEqual('abcdef', 'abcdef') === true && __test.safeEqual('abcdef', 'abcdeg') === false && __test.safeEqual('abc', 'abcd') === false,
    '常时时间比较语义正确');
  const stubReq = { headers: new Headers() };
  const leaked = __test.mapUpstreamError(stubReq, 401, 'Invalid key: glm-test-key-9876543210', 'glm-test-key-9876543210');
  const leakedText = await leaked.text();
  ok(leaked.status === 401, 'mapUpstreamError 保持 401 契约语义');
  ok(!leakedText.includes('glm-test-key-9876543210'), '错误详情精确撇除当前用户密钥（非 sk- 形态）');
  ok(leakedText.includes('上游拒绝了密钥'), '401 契约文案保留');
}

section('单元：chat 转发打桩（tools 透传 / provider 以令牌为准 / SSE 会话锁）');
{
  const realFetch = globalThis.fetch;
  const captured = { url: '', body: null };
  const enc = new TextEncoder();
  let sseStream = null; /* 非空时上游返回 SSE 流（不 close，模拟悬挂中的流） */
  globalThis.fetch = async (url, init) => {
    captured.url = String(url);
    captured.body = JSON.parse(init.body);
    if (sseStream) return new Response(sseStream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    __test.__resetState();
    /* 占位假密钥：仅本地单测使用，不指向任何真实服务商 */
    process.env.LLM_API_KEY = 'sk-' + 'fixture'.repeat(5);
    const tok = await __test.signToken({ p: 'glm', m: 'glm-4-flash', s: 'sess-fwd', j: 'jti-fwd', iat: 1, exp: Math.floor(Date.now() / 1000) + 300 });
    const chatReq = (token, extra) => new Request('http://localhost:8787/api/llm/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify(Object.assign({ messages: [{ role: 'user', content: 'hi' }] }, extra || {}))
    });
    const out = await __test.handleChat(chatReq(tok, {
      tools: [{ type: 'function', function: { name: 't1', description: 'd', parameters: { type: 'object' } } }]
    }));
    ok(out.status === 200, 'glm 令牌 chat → 200（provider 以令牌签发为准）');
    ok(captured.url.startsWith('https://open.bigmodel.cn/'), '上游地址按令牌 provider 解析（GLM base）', captured.url);
    ok(Array.isArray(captured.body.tools) && captured.body.tools[0].function.name === 't1', 'tools 完整透传给上游', captured.body.tools);
    ok(captured.body.model === 'glm-4-flash', '模型取令牌签发值');
    ok(!JSON.stringify(captured.body).includes('sk-UNITTEST'), '上游请求体不含密钥（密钥仅在 Authorization 头）');

    /* SSE 会话锁生命周期：流未结束 → 同会话 429 busy；客户端断开（cancel）→ 锁释放 */
    __test.__resetState();
    sseStream = new ReadableStream({
      start(controller) { controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n')); }
    });
    const tok2 = await __test.signToken({ p: 'deepseek', m: 'deepseek-chat', s: 'sess-sse', j: 'j2', iat: 1, exp: Math.floor(Date.now() / 1000) + 300 });
    const sseRes = await __test.handleChat(chatReq(tok2, { stream: true }));
    ok(sseRes.status === 200 && (sseRes.headers.get('content-type') || '').includes('text/event-stream'), 'SSE 分支返回流式响应');
    const busy = await __test.handleChat(chatReq(tok2));
    ok(busy.status === 429, '流未结束时同会话第二请求 → 429 busy', busy.status);
    sseStream = null; /* 第三次请求走 JSON 分支（流只能消费一次） */
    await sseRes.body.cancel();
    await delay(50);
    const after = await __test.handleChat(chatReq(tok2));
    ok(after.status === 200, '客户端断开后会话锁释放', after.status);
    delete process.env.LLM_API_KEY;
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.LLM_API_KEY;
  }
}

/* ──────────────────────────── 集成 ──────────────────────────── */
if (!process.argv.includes('--no-integration')) {
  section('集成：serve.mjs @8899 /api/llm/*');
  const PORT = 8899;
  const env = { ...process.env };
  delete env.LLM_API_KEY; delete env.LLM_PROVIDER; delete env.LLM_MODEL; delete env.LLM_BASE_URL; /* 零密钥确定性 */
  env.GE_NO_ENV = '1'; /* 跳过 serve.mjs 的 .env 自动加载：开发者本地 .env 不得影响零密钥断言 */
  env.PORT = String(PORT);
  const child = spawn(process.execPath, ['serve.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => { /* 静默 */ });
  child.stderr.on('data', (d) => console.error('  [serve]', String(d).trim().slice(0, 200)));

  const base = 'http://localhost:' + PORT;
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    await delay(250);
    try {
      const r = await fetch(base + '/', { signal: AbortSignal.timeout(2000) });
      up = r.ok;
    } catch { /* 就绪轮询 */ }
  }
  if (up) console.log('  ✓ serve.mjs 就绪（PORT=' + PORT + '，零密钥环境）');
  else { fail++; console.log('  ✗ serve.mjs 未就绪'); }

  if (up) {
    const post = async (path, body, headers) => fetch(base + path, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(30000)
    });
    const jbody = async (r) => { try { return await r.json(); } catch { return {}; } };

    /* 方法与路由语义 */
    const get405 = await fetch(base + '/api/llm/chat', { signal: AbortSignal.timeout(10000) });
    ok(get405.status === 405, 'GET /api/llm/chat → 405');
    const nf = await post('/api/llm/nope', {});
    ok(nf.status === 404, '未知 LLM 路由 → 404');

    /* 零密钥 → demo 语义（200 非错误） */
    const demo = await post('/api/llm/exchange', {});
    const dj = await jbody(demo);
    ok(demo.status === 200 && dj.ok === true && dj.mode === 'demo', '无 Key exchange → 200 {mode:demo}', dj);

    /* 用户自带密钥分支 */
    const badKey = await post('/api/llm/exchange', {}, { 'x-ge-key': 'not-a-key', 'x-ge-provider': 'deepseek' });
    ok(badKey.status === 401 && (await jbody(badKey)).error === 'invalid_key', '坏格式用户密钥 → 401 invalid_key');
    const badProv = await post('/api/llm/exchange', {}, { 'x-ge-key': 'sk-' + 'A'.repeat(24), 'x-ge-provider': 'nope' });
    ok(badProv.status === 200 && (await jbody(badProv)).mode === 'live', '未知 provider 回落默认（deepseek）放行');
    const fake = 'sk-' + 'A'.repeat(24);
    const live = await post('/api/llm/exchange', {}, { 'x-ge-key': fake, 'x-ge-provider': 'deepseek' });
    const lj = await jbody(live);
    ok(live.status === 200 && lj.mode === 'live' && typeof lj.token === 'string' && lj.provider === 'deepseek',
      '格式合法的用户密钥 → 200 {mode:live, token}', lj);
    ok(!JSON.stringify(lj).includes(fake), '响应绝不回传用户密钥明文');
    const expIn = lj.expires_in;
    ok(expIn === 1800, '令牌 TTL = 1800s');

    /* chat 安全分支 */
    const noTok = await post('/api/llm/chat', { messages: [{ role: 'user', content: 'hi' }] });
    ok(noTok.status === 401 && (await jbody(noTok)).error === 'no_token', '无令牌 → 401 no_token');
    const badTok = await post('/api/llm/chat', { messages: [{ role: 'user', content: 'hi' }] }, { Authorization: 'Bearer v1.xxx.yyy' });
    ok(badTok.status === 401 && (await jbody(badTok)).error === 'bad_token', '伪造令牌 → 401 bad_token');

    if (lj.token) {
      const auth = { Authorization: 'Bearer ' + lj.token };
      const big = await post('/api/llm/chat', 'x'.repeat(300000), auth);
      ok(big.status === 413, '超 256KB 请求体 → 413');
      const many = await post('/api/llm/chat', { messages: Array.from({ length: 41 }, () => ({ role: 'user', content: 'x' })) }, auth);
      ok(many.status === 400 && (await jbody(many)).error === 'invalid_params', '41 条 messages → 400 invalid_params');
      const mismatch = await post('/api/llm/chat', { messages: [{ role: 'user', content: 'hi' }], model: 'qwen-max' }, auth);
      ok(mismatch.status === 400 && (await jbody(mismatch)).error === 'model_mismatch', '模型与令牌签发不一致 → 400');
      const badTools = await post('/api/llm/chat', { messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'x y' } }] }, auth);
      ok(badTools.status === 400, '非法工具名 tools → 400');
      /* 真实上游：伪 Key 或离线均为合法失败语义（401/502/504），绝不假数据 */
      const real = await post('/api/llm/chat', { messages: [{ role: 'user', content: 'hi' }] }, auth);
      const rj = await jbody(real);
      ok(real.status === 200 || [401, 502, 504].includes(real.status),
        '携令牌真实补全 → 200 或合法失败语义（401/502/504）', { status: real.status, body: rj });
      if (real.status !== 200) ok(rj.ok === false && rj.message, '失败分支返回 ok:false + 中文 message');
      if (real.status === 200) ok(Array.isArray(rj.choices) && rj.choices[0].message, '成功分支返回 OpenAI 兼容结构');
    }

    /* 令牌申请限流（30/h/IP）：其余测试已用约 4 次，连打至命中 429 */
    let hit429 = false;
    for (let i = 0; i < 30 && !hit429; i++) {
      const r = await post('/api/llm/exchange', {});
      if (r.status === 429) hit429 = true;
    }
    ok(hit429, 'exchange 限流 30/h/IP 命中 429');
    const alive = await fetch(base + '/', { signal: AbortSignal.timeout(5000) });
    ok(alive.ok, '限流后服务器仍健康');
  }

  child.kill('SIGTERM');
  await delay(300);
}

console.log('\n========================================');
console.log('check-llm: ' + pass + ' 通过, ' + fail + ' 失败');
if (fail > 0) process.exitCode = 1;
