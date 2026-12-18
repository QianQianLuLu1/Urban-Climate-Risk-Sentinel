/* 气候风险工具箱自测：单元断言（阈值/距离/JSONP 解析/契约必填字段）+ 集成（子进程起 serve.mjs 逐路由断言）。
   集成断言接受两种合法结果：200+ok:true（上游可达）或 4xx/5xx+ok:false+error（数据源当前不可达——
   这本身即契约行为）；仅当成功响应时才追加断言 risk_level 取值域与 evidence.threshold。
   用法：node work/check-climate.mjs [--no-integration]   （exit 0 = 全过） */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { __test, handleClimateRoute } from '../supabase/functions/climate/core.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let pass = 0;
let fail = 0;

function ok(cond, label, extra) {
  if (cond) { pass += 1; console.log('  ✓ ' + label); } else { fail += 1; console.error('  ✗ ' + label + (extra !== undefined ? ' → ' + JSON.stringify(extra).slice(0, 200) : '')); }
}

function section(title) { console.log('\n—— ' + title + ' ——'); }

const fakeReq = (qs) => ({ url: 'http://localhost/api/climate/x' + (qs || ''), method: 'GET' });

/* ══════════ 单元断言 ══════════ */
section('单元：haversine 距离');
{
  const d = __test.haversineKm(39.9042, 116.4074, 31.2304, 121.4737); /* 北京→上海 */
  ok(Math.abs(d - 1067) < 30, '北京→上海 ≈ 1067km', d.toFixed(1));
  ok(__test.haversineKm(39.9, 116.4, 39.9, 116.4) < 0.001, '零距离');
}

section('单元：风险评估阈值表');
{
  const H = __test.assessHeat;
  ok(H(41, null, null) === 'severe', '当前温 41℃ → severe');
  ok(H(38, null, null) === 'high', '当前温 38℃ → high');
  ok(H(36, null, null) === 'moderate', '当前温 36℃ → moderate');
  ok(H(20, 40, 25) === 'severe', '今日最高 40℃ → severe');
  ok(H(20, 25, -22) === 'severe', '今日最低 -22℃ → severe');
  ok(H(20, 25, -12) === 'high', '今日最低 -12℃ → high');
  ok(H(-3, 10, 20) === 'moderate', '当前温 -3℃ → moderate');
  ok(H(22, 28, 18) === 'low', '常温 → low');
  const A = __test.assessAir;
  ok(A(20) === 'low' && A(35) === 'low' && A(36) === 'moderate' && A(80) === 'high' && A(160) === 'severe', 'PM2.5 35/75/150 分档');
  ok(__test.numOrNull(null) === null && __test.numOrNull('') === null && __test.numOrNull(0) === 0, '缺失值与真实零值区分');
  const Q = __test.quakeRisk;
  ok(Q(6.8, 80) === 'severe' && Q(6.8, 250) === 'moderate' && Q(7.5, 400) === null && Q(5.8, 150) === 'high' && Q(4.8, 200) === 'moderate' && Q(3, 50) === null, '地震震级×距离矩阵');
  const W = __test.wildfireRisk;
  ok(W(10, null) === 'severe' && W(40, 0) === 'high' && W(120, 0) === 'moderate' && W(null, 25) === 'severe' && W(null, 7) === 'high' && W(500, 0) === 'low', '野火周界/热点分档');
  const C = __test.cycloneRisk;
  ok(C(80, true) === 'severe' && C(80, false) === 'high' && C(200, true) === 'high' && C(300, false) === null && C(400, true) === 'moderate', '气旋距离×强度分档');
  const G = __test.gdacsRisk;
  ok(G('Red') === 'severe' && G('Orange') === 'high' && G('Green') === 'low' && G('') === null, 'GDACS alertlevel 映射');
  ok(__test.bandPm25Who(4) === 'low' && __test.bandPm25Who(10) === 'moderate' && __test.bandPm25Who(20) === 'high' && __test.bandPm25Who(40) === 'severe', 'SDG PM2.5 WHO 5/15/35 分档');
}

section('单元：JSONP 剥壳与定位解析');
{
  ok(__test.parseJsonp('cb(({"a":1}))').a === 1, '双层括号 JSONP（list_default 形态）');
  ok(__test.parseJsonp('cb({"a":2})').a === 2, '单层括号 JSONP（view_ 形态）');
  ok(__test.parseJsonp('{"a":3}').a === 3, '裸 JSON 透传');
  const pt = __test.resolvePoint(fakeReq('?city=beijing'));
  ok(pt && pt.lat === 39.9042 && pt.city === '北京', '八城白名单定位');
  const pt2 = __test.resolvePoint(fakeReq('?lat=39.9&lon=116.4'));
  ok(pt2 && pt2.city === '' && pt2.lat === 39.9, '自定义坐标保留原位置，不猜测附近的八城标签');
  const exact = __test.resolvePoint(fakeReq('?lat=39.9042&lon=116.4074'));
  ok(exact && exact.city === '北京', '精确匹配八城坐标才补展示标签');
  ok(__test.resolvePoint(fakeReq('?lat=999&lon=0')) === null, '非法坐标拒绝');
}

section('单元：契约强制字段（无上游请求的 400/404 分支）');
{
  const bad = await handleClimateRoute(fakeReq(''), async () => null); /* 空路径 → 404 */
  const badBody = await bad.json();
  ok(bad.status === 404 && badBody.ok === false && badBody.error === 'unknown_tool', '未知工具 404');
  ok(['tool', 'sources', 'as_of', 'disclaimer'].every((k) => k in badBody), '失败契约强制字段齐备');
  ok(badBody.disclaimer === __test.DISCLAIMER, 'disclaimer 文案一致');
  const req400 = { url: 'http://localhost/api/climate/heat', method: 'GET' };
  const r400 = await handleClimateRoute(req400, async () => null);
  const b400 = await r400.json();
  ok(r400.status === 400 && b400.error === 'invalid_params' && ['tool', 'sources', 'as_of', 'disclaimer'].every((k) => k in b400), 'heat 缺参 400 且契约齐备');
  const optReq = { url: 'http://localhost/api/climate/method', method: 'POST' };
  const r405 = await handleClimateRoute(optReq, async () => null);
  ok(r405.status === 405, '非 GET → 405');
}

section('单元：熔断器行为（stub fetch，不影响后续集成子进程）');
{
  const realFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls += 1; throw new Error('HTTP 503 (stub)'); };
  try {
    const req = () => ({ url: 'http://localhost/api/climate/flood?city=beijing', method: 'GET' });
    const statuses = [];
    for (let i = 0; i < 5; i++) {
      const r = await handleClimateRoute(req(), async () => null);
      statuses.push(r.status);
    }
    ok(calls === 3, '连续失败 3 次后熔断开启：5 次请求仅 3 次出站', calls);
    ok(statuses[2] === 502 && statuses[3] === 503 && statuses[4] === 503, '熔断窗口内快速 503（此前为 502）', statuses.join(','));
    const last = await (await handleClimateRoute(req(), async () => null)).json();
    ok(last.error === 'source_unreachable' && last.message.indexOf('数据源当前不可达') === 0 && last.disclaimer === __test.DISCLAIMER, '不可达契约语义与中文文案');
  } finally {
    global.fetch = realFetch;
  }
}

/* ══════════ 集成：子进程起 serve.mjs，逐路由断言 ══════════ */
if (!process.argv.includes('--no-integration')) {
  section('集成：serve.mjs 子进程（临时端口 8899）');
  const PORT = 8899;
  const child = spawn(process.execPath, ['serve.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (d) => console.error('  [serve]', String(d).trim().slice(0, 200)));

  const base = 'http://127.0.0.1:' + PORT;
  let up = false;
  for (let i = 0; i < 40 && !up; i++) {
    await delay(250);
    try {
      const r = await fetch(base + '/api/climate/status', { signal: AbortSignal.timeout(2000) });
      if (r.ok) up = true;
    } catch { /* 未就绪继续等 */ }
  }
  ok(up, '服务启动就绪');

  const ROUTES = [
    ['heat', '/api/climate/heat?city=beijing', true],
    ['air', '/api/climate/air?city=beijing', true],
    ['flood', '/api/climate/flood?city=beijing', true],
    ['cyclones', '/api/climate/cyclones?city=tokyo', false],
    ['earthquakes', '/api/climate/earthquakes?city=tokyo&radius=300&days=7', true],
    ['wildfire', '/api/climate/wildfire?city=newyork&radius=100', true],
    ['disasters', '/api/climate/disasters?city=beijing&radius=500', false],
    ['sdg', '/api/climate/sdg?country=CHN', true],
    ['sdg-zh', '/api/climate/sdg?country=%E4%B8%AD%E5%9B%BD', true]
  ];
  const RISKS = new Set(['low', 'moderate', 'high', 'severe']);
  const MANDATORY = ['tool', 'sources', 'as_of', 'disclaimer'];

  for (const [name, path] of ROUTES) {
    try {
      /* 客户端耐心须大于服务端上游预算（CLIMATE_TIMEOUT_MS=30s），否则慢源（GDACS 聚合实测 30.1s）
         会在服务端如实返回契约前被本测试自己的 AbortSignal 抢先中止——同值即竞态 */
      const res = await fetch(base + path, { signal: AbortSignal.timeout(45000) });
      const body = await res.json();
      const label = name + '（HTTP ' + res.status + '）';
      ok(MANDATORY.every((k) => k in body), label + ' 契约强制字段');
      if (res.status === 200 && body.ok === true) {
        ok((RISKS.has(body.risk_level) || (body.risk_level === null && ['insufficient', 'background'].includes(body.assessment_status))), label + ' risk_level 取值域', body.risk_level);
        ok(body.evidence && typeof body.evidence.threshold === 'string' && body.evidence.threshold.length > 0, label + ' evidence.threshold');
        ok(['value', 'unit', 'as_of'].every((k) => k in body.evidence), label + ' evidence 四件套');
        ok(body.stale === false || body.stale === true, label + ' stale 标志');
        console.log('    → ' + name + ': risk=' + body.risk_level + ' value=' + JSON.stringify(body.evidence.value) + ' cache=' + (res.headers.get('x-climate-cache') || '—'));
      } else if (body.ok === false) {
        ok(typeof body.error === 'string' && body.error.length > 0, label + ' 失败语义 error 字段', body.error);
        ok(body.error === 'source_unreachable' || body.error === 'snapshot_missing' || body.error === 'invalid_params', label + ' 失败语义取值域', body.error);
        console.log('    → ' + name + ': 失败分支 ' + body.error + '（上游可达性相关，属合法契约行为）');
      } else {
        ok(false, label + ' ok 字段缺失', body);
      }
    } catch (err) {
      ok(false, name + ' 请求异常', String(err && err.message || err));
    }
  }

  /* 缓存 MISS→HIT（heat 路由 TTL 10min，两次连续请求第二次必 HIT） */
  try {
    await fetch(base + '/api/climate/heat?city=paris', { signal: AbortSignal.timeout(30000) });
    const r2 = await fetch(base + '/api/climate/heat?city=paris', { signal: AbortSignal.timeout(30000) });
    ok(r2.headers.get('x-climate-cache') === 'HIT', 'heat 二次请求 x-climate-cache=HIT', r2.headers.get('x-climate-cache'));
  } catch (err) {
    ok(false, '缓存 HIT 断言请求异常', String(err && err.message || err));
  }

  /* sdg：中文名与 ISO3 均命中 + 未知国家 400 */
  try {
    const a = await (await fetch(base + '/api/climate/sdg?country=CHN', { signal: AbortSignal.timeout(10000) })).json();
    const b = await (await fetch(base + '/api/climate/sdg?country=' + encodeURIComponent('中国'), { signal: AbortSignal.timeout(10000) })).json();
    if (a.ok === true && b.ok === true) {
      ok(a.country.iso3 === 'CHN' && b.country.iso3 === 'CHN', 'sdg country=CHN/中国 均命中');
      ok(Array.isArray(a.evidence.indicators) && a.evidence.indicators.length >= 8, 'sdg 指标条数 ≥8', a.evidence.indicators && a.evidence.indicators.length);
    } else {
      ok(a.error === 'snapshot_missing' && b.error === 'snapshot_missing', 'sdg 快照缺失语义（未生成快照时）', a.error);
    }
    const bad = await (await fetch(base + '/api/climate/sdg?country=nosuchland', { signal: AbortSignal.timeout(10000) })).json();
    ok(bad.ok === false && bad.error === 'unknown_country' && bad.status === undefined, 'sdg 未知国家 ok:false');
    const badRes = await fetch(base + '/api/climate/sdg?country=nosuchland', { signal: AbortSignal.timeout(10000) });
    ok(badRes.status === 400, 'sdg 未知国家 HTTP 400');
  } catch (err) {
    ok(false, 'sdg 断言请求异常', String(err && err.message || err));
  }

  /* status 路由 */
  try {
    const st = await (await fetch(base + '/api/climate/status', { signal: AbortSignal.timeout(10000) })).json();
    ok(st.ok === true && Array.isArray(st.sources) && st.sources.length >= 10, 'status 源健康面板（≥10 源）', st.sources && st.sources.length);
    ok(st.breaker && st.breaker.fail_threshold === 3 && st.breaker.open_ms === 60000, 'status 熔断参数可见');
  } catch (err) {
    ok(false, 'status 请求异常', String(err && err.message || err));
  }

  child.kill('SIGTERM');
  await delay(300);
}

console.log('\n════════════════════════════');
console.log(`自测结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
