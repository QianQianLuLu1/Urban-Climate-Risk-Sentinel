#!/usr/bin/env node
/* work/check-offline.mjs —— 离线演示模式自测（Node 18+，零依赖，全程零外联）
 *
 * 断言三块：
 *   A. 离线子进程（GE_OFFLINE=1）：/api/health 模式语义、weather/rates/九气候路由契约、
 *      GE 代理端点（launches/perimeters/celestrak:starlink）样例重放、
 *      非法参数仍被拒绝（400/404，离线不放宽校验）、x-climate-cache 命中、时间戳保留原始时间和样例标记度。
 *   B. 在线子进程：/api/health mode=online；单请求 x-ge-mode:mock → effective=mock。
 *   C. 单文件离线预览版（offline-preview/ 存在时）：从产物 HTML 提取内联运行时与资源块，
 *      在 Node 以 Web 标准 Request/Response 直接驱动（file:// 语义，无 DOM、注入数据、
 *      零密钥环境）：health mock 语义、真实 core 契约、八城×八工具（六灾种+灾害聚合+SDG）
 *      样例覆盖与 risk_level、GE 专属代理不可达语义、校验不放宽、
 *      LLM demo 语义（密钥剥离）、保留原始时间和样例标记度、内嵌样例与 data/samples 逐字节一致。
 *   D. 主版本：从 index.html 抽出 visibilitychange 监听块，在 vm 中以真实回调语义驱动，
 *      断言隐藏页停掉全部图层轮询（不再产生新的 /api/* 请求）、恢复可见后重启、未开上帝视角时不动。
 * exit 0 = 全过。
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { sameText, toLf } from './eol.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8898;
const BASE = `http://127.0.0.1:${PORT}`;
const PREVIEW_DIR = path.join(ROOT, 'offline-preview');
const PREVIEW_HTML = path.join(PREVIEW_DIR, '城市气候风险哨兵-离线预览.html');

let n = 0;
function ok(cond, label, extra) {
  n++;
  console.log((cond ? '  ✓ ' : '  ✗ ') + label + (cond || extra === undefined ? '' : ' → ' + JSON.stringify(extra).slice(0, 200)));
  if (!cond) process.exitCode = 1;
  return !!cond;
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(pathname, opts = {}) {
  const res = await fetch(BASE + pathname, {
    signal: AbortSignal.timeout(15000),
    headers: opts.headers || {},
  });
  let body = null;
  try { body = await res.json(); } catch { /* 保留 null */ }
  return { status: res.status, body, headers: res.headers };
}

async function spawnServe(args, envExtra) {
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, GE_NO_ENV: '1', PORT: String(PORT), ...envExtra },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errTail = '';
  child.stderr.on('data', (d) => { errTail = (errTail + d.toString()).slice(-300); });
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return { child, errTail };
    } catch { /* 未就绪继续等 */ }
    await delay(250);
  }
  child.kill('SIGKILL');
  throw new Error('serve.mjs 未就绪：' + errTail.slice(-200));
}
const stopServe = async (child) => { child.kill('SIGTERM'); await delay(300); };

const RISKS = new Set(['low', 'moderate', 'high', 'severe']);
const CAPTURED = JSON.parse(readFileSync(path.join(ROOT, 'data/samples/manifest.json'), 'utf8')).captured_at;
const validAssessment = body => body.assessment_status === 'rated'
  ? RISKS.has(body.risk_level)
  : ['insufficient', 'background'].includes(body.assessment_status) && body.risk_level === null;
const originalSample = body => body.sample === true && body.data_mode === 'sample'
  && body.captured_at === CAPTURED && Number.isFinite(Date.parse(body.as_of))
  && Date.parse(body.as_of) <= Date.parse(CAPTURED) + 86400_000;
const MANDATORY = ['tool', 'sources', 'as_of', 'disclaimer'];
/* 仅状态面板使用当前时钟；冻结样例单独检查原始日期与采集时间。 */
const fresh = (iso, winMs = 48 * 3600_000) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) && Math.abs(Date.now() - t) < winMs;
};

async function testOffline() {
  console.log('\n── A. 离线子进程（GE_OFFLINE=1）──');
  const { child } = await spawnServe(['serve.mjs'], { GE_OFFLINE: '1' });
  try {
    const h = await getJson('/api/health');
    ok(h.status === 200 && h.body && h.body.ok === true, '/api/health 200 ok');
    ok(h.body.mode === 'mock' && h.body.effective === 'mock', 'mode/effective = mock', h.body);
    ok(Array.isArray(h.body.sample_cities) && h.body.sample_cities.length === 8, 'health 登记样例城市 8', h.body.sample_cities);

    const w = await getJson('/api/weather?city=beijing&lat=39.9042&lon=116.4074');
    ok(w.status === 200 && w.body && w.body.ok === true, '离线天气 ok:true', w.body);
    ok(typeof (w.body && w.body.temp) === 'number' && typeof (w.body && w.body.cond) === 'string', '天气 temp/cond 真实形状', w.body);
    /* 白名单不放宽：未知城市且无合法经纬度 → 400（携带合法坐标是核心明示允许的全球首都模式） */
    const wb = await getJson('/api/weather?city=hackerville');
    ok(wb.status === 400 && wb.body && wb.body.error === 'invalid_city', '未知城市且无坐标 → 400 invalid_city', wb.body);

    const r = await getJson('/api/rates');
    ok(r.status === 200 && r.body && r.body.ok === true && r.body.rates && r.body.base, '离线汇率 ok:true + rates 表', r.body);

    /* 气候九路由：契约 + 成功语义 + 原始时间和样例标记（sdg/status 走本地，其余重放样例） */
    const routes = [
      ['heat', '/api/climate/heat?city=beijing', true],
      ['air', '/api/climate/air?city=beijing', true],
      ['flood', '/api/climate/flood?city=beijing', true],
      ['cyclones', '/api/climate/cyclones?city=beijing', true],
      ['earthquakes', '/api/climate/earthquakes?city=tokyo', true],
      ['wildfire', '/api/climate/wildfire?city=beijing', true],
      ['disasters', '/api/climate/disasters?city=beijing', true],
      ['sdg', '/api/climate/sdg?country=CHN', true],
      ['status', '/api/climate/status', true],
    ];
    for (const [tool, pathQ, wantOk] of routes) {
      const g = await getJson(pathQ);
      if (!ok(g.body && Object.keys(g.body).length > 0, `${tool} 有响应体`)) continue;
      for (const k of MANDATORY) ok(g.body[k] !== undefined, `${tool} 契约字段 ${k}`);
      /* SDG 保留快照构建时间，年份保留在每项指标中。 */
      if (tool === 'sdg') ok(!!g.body.as_of, `sdg as_of 存在（静态快照不做新鲜断言：${g.body.as_of}）`);
      else ok(tool === 'status' ? fresh(g.body.as_of) : originalSample(g.body), `${tool} as_of 原始时间与样例标记一致（${g.body.as_of}）`);
      /* status 是源健康面板（无 risk_level/evidence/stale 语义），其余按统一风险契约断言 */
      if (tool === 'status') continue;
      if (wantOk && g.status === 200 && g.body.ok === true) {
        ok(validAssessment(g.body), `${tool} risk_level 取值域`, g.body.risk_level);
        const ev = g.body.evidence || {};
        ok(ev.value !== undefined && ev.unit !== undefined && ev.as_of !== undefined, `${tool} evidence value/unit/as_of`, ev);
        ok(typeof g.body.stale === 'boolean', `${tool} stale 布尔`);
      } else {
        ok(g.status === 200, `${tool} 离线样例应成功（status=${g.status} error=${g.body && g.body.error}）`);
      }
    }

    /* 样例地震事件保留历史日期。 */
    const q = await getJson('/api/climate/earthquakes?city=tokyo&days=7');
    if (q.status === 200 && q.body.ok === true && Array.isArray(q.body.events) && q.body.events.length) {
      ok(Date.parse(q.body.events[0].at) <= Date.parse(CAPTURED), '地震事件时间保留采集时的历史事件日期', q.body.events[0].at);
    } else {
      ok(q.status === 200 && q.body.ok === true, '地震路由可用', q.body);
    }

    /* GE 代理端点（主版本离线演示路径）：冻结样例重放 + 真实缓存层 */
    const lj1 = await getJson('/api/launches');
    ok(lj1.status === 200 && lj1.body && Array.isArray(lj1.body.results) && lj1.body.results.length > 0,
      '离线 launches 样例重放（results 非空）', lj1.body && lj1.body.error);
    const lj2 = await getJson('/api/launches');
    ok((lj2.headers.get('x-launches-cache') || '') === 'HIT', '离线 launches 缓存 HIT', lj2.headers.get('x-launches-cache'));
    const pf = await getJson('/api/fires/perimeters?west=-125&south=35&east=-115&north=45');
    ok(pf.status === 200 && pf.body && pf.body.type === 'FeatureCollection' && Array.isArray(pf.body.features) && pf.body.features.length > 0,
      '离线火线周界样例重放（签名漂移已修复，features 非空）', pf.body && pf.body.error);
    /* 星链为选装层：样例录制受 CelesTrak 2h 限速政策约束（录制管线唯一软失败项）——
       离线语义必须二选一：有样例 → 200+轨道数据；无样例 → 502 不可达。不得伪造数据 */
    const tlRes = await fetch(BASE + '/api/celestrak/starlink', { signal: AbortSignal.timeout(15000) });
    const tlText = await tlRes.text();
    ok((tlRes.status === 200 && tlText.length > 100 && /^1 /m.test(tlText)) || tlRes.status === 502,
      '离线星链诚实语义（200+TLE 或 502 不可达，视样例录制状态）', tlRes.status);

    /* 校验不放宽：参数错误与未知工具在离线下与在线行为一致 */
    const bad1 = await getJson('/api/climate/heat');
    ok(bad1.status === 400 && bad1.body.error === 'invalid_params', 'heat 缺定位参数 → 400 invalid_params', bad1.body);
    const bad2 = await getJson('/api/climate/earthquakes?city=beijing&radius=9999');
    ok(bad2.status === 400 && bad2.body.error === 'invalid_params', 'earthquakes radius 越界 → 400', bad2.body);
    const bad3 = await getJson('/api/climate/nope');
    ok(bad3.status === 404 && bad3.body.error === 'unknown_tool', '未知工具 → 404 unknown_tool', bad3.body);
    const bad4 = await getJson('/api/climate/sdg?country=XXX');
    ok(bad4.status === 400 && bad4.body.error === 'unknown_country', 'sdg 未知国家 → 400', bad4.body);
    const bad5 = await getJson('/api/climate/heat?city=beijing', {});
    ok(bad5.status === 200, 'heat GET 正常', bad5.status);
    const post = await fetch(BASE + '/api/climate/heat?city=beijing', { method: 'POST', signal: AbortSignal.timeout(5000) });
    ok(post.status === 405, 'POST → 405 method_not_allowed', post.status);

    /* 缓存命中（离线沿用真实缓存层） */
    await getJson('/api/climate/heat?city=paris');
    const h2 = await getJson('/api/climate/heat?city=paris');
    ok((h2.headers.get('x-climate-cache') || '') === 'HIT', 'x-climate-cache HIT', h2.headers.get('x-climate-cache'));

    /* 单请求 mock 语义在离线进程下无差异，但请求头可被识别（effective 仍 mock） */
    const hj = await getJson('/api/health', { headers: { 'x-ge-mode': 'mock' } });
    ok(hj.body.effective === 'mock', '离线进程 + mock 头 effective=mock');
  } finally {
    await stopServe(child);
  }
}

async function testOnline() {
  console.log('\n── B. 在线子进程（不发起上游请求，仅健康语义）──');
  const { child } = await spawnServe(['serve.mjs'], {});
  try {
    const h = await getJson('/api/health');
    ok(h.body.mode === 'online' && h.body.effective === 'online', 'mode/effective = online', h.body);
    ok(h.body.sample_cities.length === 0, '在线模式不登记样例城市', h.body.sample_cities);
    const hj = await getJson('/api/health', { headers: { 'x-ge-mode': 'mock' } });
    ok(hj.body.mode === 'online' && hj.body.effective === 'mock', '单请求 mock 头 → effective=mock / mode=online', hj.body);
    const hq = await getJson('/api/health?mock=1');
    ok(hq.body.effective === 'mock', '单请求 ?mock=1 → effective=mock', hq.body);
  } finally {
    await stopServe(child);
  }
}

async function testPreview() {
  console.log('\n── C. 单文件离线预览版（offline-preview/，Node 侧驱动内联运行时）──');
  if (!existsSync(PREVIEW_HTML)) {
    console.log('   offline-preview/ 产物不存在，跳过（先运行 node work/build-standalone.mjs）');
    return;
  }
  const html = readFileSync(PREVIEW_HTML, 'utf8');

  /* 结构断言：产物形态与诚实标注 */
  ok(!html.includes('import(CFG.THREE'), '预览版无 CDN 镜像 import（零外联回退链已禁用）');
  ok(html.includes('window.__GE_PREVIEW__') && html.includes('ge-preview-runtime'), '预览运行时已注入');
  ok(html.includes('window.THREE = Object.assign') && html.includes('window.__PREVIEW_CORES__'), 'three 全局化与真实 core 已内联');
  ok(html.includes('window.__GE_PREVIEW__ && on && !GE.active'), 'setGodsEye 预览版拦截就位');
  ok(!html.includes('src="./src/locales/') && !html.includes('src="./vendor/i18next/'), 'i18next 与六语资源已内联，无本地外链');
  ok(html.includes('id="i18n-resources"') && html.includes('id="i18next-runtime"'), 'i18next UMD 与六语 bundle 可提取');
  ok(html.includes('__I18N_PREVIEW_OVERRIDES__') && html.includes('单文件预览版') && html.includes('经 HTTP 打开时') && html.includes('透传真实数据与 LLM'), '六语预览覆盖与 file:///HTTP 模式横幅就位');
  ok(html.includes('城市气候风险哨兵 · 世界城市地球展厅 · 离线预览版'), '中文预览标题覆盖就位');
  const overrideMatch = html.match(/<script>window\.__I18N_PREVIEW_OVERRIDES__ = ([\s\S]*?);<\/script>/);
  let previewOverrides = null;
  try { previewOverrides = overrideMatch ? JSON.parse(overrideMatch[1]) : null; } catch { /* 下方断言报告 */ }
  ok(!!previewOverrides && ['ar', 'zh', 'en', 'fr', 'ru', 'es'].every((language) => previewOverrides[language]
    && previewOverrides[language]['banner.offline'] && previewOverrides[language]['preview.ge.disabled'] && previewOverrides[language]['app.title']), '预览覆盖对象六语三项完整');

  /* 提取内联运行时与资源块（JSON 中的 \u003c 还原为 <） */
  const grabScript = (id) => {
    const m = html.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'));
    return m && m[1];
  };
  const grabJson = (id) => {
    const m = html.match(new RegExp('<script type="application/json" id="' + id + '">([\\s\\S]*?)</script>'));
    return m ? JSON.parse(m[1].replace(/\\u003c/g, '<')) : null;
  };
  const runtimeSrc = grabScript('ge-preview-runtime');
  const i18nextSrc = grabScript('i18next-runtime');
  const localeSrc = grabScript('i18n-resources');
  const embedded = grabJson('ge-preview-data');
  const sdgSnap = grabJson('ge-preview-sdg');
  ok(!!runtimeSrc, '预览运行时脚本可提取');
  ok(!!i18nextSrc && !!localeSrc, 'i18next 与六语资源脚本可提取');
  if (i18nextSrc && localeSrc) {
    const sandbox = { console, setTimeout, clearTimeout };
    sandbox.window = sandbox;
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(i18nextSrc, sandbox, { filename: 'i18next.min.js' });
    vm.runInContext(localeSrc, sandbox, { filename: 'resources.generated.js' });
    sandbox.i18next.init({ resources: sandbox.__I18N_RESOURCES__, lng: 'ar', fallbackLng: ['en', 'zh'], initAsync: false, keySeparator: false, nsSeparator: false });
    ok(['ar', 'zh', 'en', 'fr', 'ru', 'es'].every((language) => !!sandbox.__I18N_RESOURCES__[language]) && sandbox.i18next.dir() === 'rtl', '预览版六语资源可执行且阿拉伯语 RTL');
    const localeCounts = ['ar', 'zh', 'en', 'fr', 'ru', 'es'].map((language) => Object.keys(sandbox.__I18N_RESOURCES__[language].translation).length);
    ok(localeCounts.every((count) => count === localeCounts[0] && count > 0), '预览版六语资源键数一致', localeCounts.join('/'));
  }
  ok(!!embedded && Array.isArray(embedded.manifest.routes) && embedded.manifest.routes.length > 0, '内联样例清单可解析', embedded && embedded.manifest && embedded.manifest.routes && embedded.manifest.routes.length);
  ok(!!sdgSnap && Array.isArray(sdgSnap.countries) && sdgSnap.countries.length >= 200, '内联 SDG 快照可解析（≥200 国）', sdgSnap && sdgSnap.countries && sdgSnap.countries.length);
  if (!runtimeSrc || !embedded || !sdgSnap) return;

  /* 内嵌样例/快照与源文件逐字节一致（构建内联无篡改）。比较前双边统一换行：
     仅有换行风格差异视为一致，其余仍全文逐字节（不降级为长度/哈希/抽样）。 */
  const manDisk = JSON.parse(readFileSync(path.join(ROOT, 'data', 'samples', 'manifest.json'), 'utf8'));
  ok(JSON.stringify(embedded.manifest) === JSON.stringify(manDisk), '内联 manifest 与 data/samples 一致');
  const diskFiles = Object.keys(embedded.files).filter((f) => existsSync(path.join(ROOT, 'data', 'samples', f)));
  ok(diskFiles.length === Object.keys(embedded.files).length
    && diskFiles.every((f) => sameText(readFileSync(path.join(ROOT, 'data', 'samples', f), 'utf8'), embedded.files[f])),
  `内联样例文件与磁盘一致（${diskFiles.length} 文件）`);
  const sdgInline = html.match(/<script type="application\/json" id="ge-preview-sdg">([\s\S]*?)<\/script>/);
  ok(!!sdgInline && toLf(readFileSync(path.join(ROOT, 'data', 'climate', 'sdg-indicators-v1.json'), 'utf8')).replace(/</g, '\\u003c') === toLf(sdgInline[1]),
  '内联 SDG 快照与 data/climate 一致');

  /* Node 侧驱动运行时：file:// 语义、注入数据（无 DOM）、零密钥环境（保证 LLM demo 语义确定性）
     四个内联 core 模块按产物原文经 data: URL 动态 import 执行（shim 挂到 fakeWindow）。 */
  const savedEnv = {
    k: process.env.LLM_API_KEY,
    f: process.env.CLIMATE_FIRMS_MAP_KEY,
    w: process.env.CLIMATE_WAQI_TOKEN,
  };
  delete process.env.LLM_API_KEY;
  delete process.env.CLIMATE_FIRMS_MAP_KEY;
  delete process.env.CLIMATE_WAQI_TOKEN;
  const fakeWindow = {
    fetch: () => { throw new Error('no-network'); },
    location: { protocol: 'file:' },
    __GE_PREVIEW_INJECT__: { manifest: embedded.manifest, files: embedded.files, sdg: sdgSnap },
  };
  const coreBlocks = [...html.matchAll(/<script type="module">\s*\/\* \[预览版内联 (supabase\/[^\]]+)\][\s\S]*?<\/script>/g)]
    .map((m) => m[0].replace(/^<script type="module">/, '').replace(/<\/script>$/, ''));
  ok(coreBlocks.length === 4, '内联 core 模块恰 4 个', coreBlocks.length);
  globalThis.window = fakeWindow;
  /* core 模块内裸 fetch 在浏览器经作用域链命中 window.fetch 包装器；Node 的 data: 模块命中
     globalThis.fetch——同样指到包装器，保证测试零外联（上游一律内联样例重放/合成 503）。 */
  const savedGlobalFetch = globalThis.fetch;
  try {
    new Function('window', 'document', runtimeSrc)(fakeWindow, { getElementById: () => { throw new Error('no-dom'); } });
    globalThis.fetch = fakeWindow.fetch;
    for (const src of coreBlocks) await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(src));
  } catch (err) {
    ok(false, '预览运行时/core 在 Node 可执行：' + String(err && err.message).slice(0, 120));
    globalThis.fetch = savedGlobalFetch;
    delete globalThis.window;
    return; /* 环境变量恢复由 finally 条件执行（原值未设置时不写回，防 'undefined' 污染） */
  }
  delete globalThis.window;
  const P = fakeWindow.__GE_PREVIEW__;
  const C = fakeWindow.__PREVIEW_CORES__;
  ok(!!P && typeof P.handleApi === 'function', '运行时在 Node 可执行（__GE_PREVIEW__ 就绪）');
  ok(!!C && !!C.climate && !!C.llm && !!C.weather && !!C.rates, '四个真实 core 模块已挂载（__PREVIEW_CORES__）');
  if (!P || !C) return; /* 环境变量恢复由 finally 条件执行 */

  const call = async (u, init) => {
    const r = await P.handleApi(u, null, init);
    let body = null;
    try { body = await r.json(); } catch { /* 保留 null */ }
    return { status: r.status, body, headers: r.headers };
  };

  try {
    const h = await call('/api/health');
    ok(h.status === 200 && h.body.ok === true, '预览 /api/health 200 ok');
    ok(h.body.mode === 'mock' && h.body.effective === 'mock', '预览 mode/effective = mock', h.body);
    ok(Array.isArray(h.body.sample_cities) && h.body.sample_cities.length === 8, '预览样例城市 8', h.body.sample_cities);

    const w = await call('/api/weather?city=beijing&lat=39.9042&lon=116.4074');
    ok(w.status === 200 && w.body.ok === true && typeof w.body.temp === 'number', '预览天气 ok + temp 真实形状', w.body);
    const wb = await call('/api/weather?city=hackerville');
    ok(wb.status === 400 && wb.body.error === 'invalid_city', '预览白名单不放宽：未知城市 → 400', wb.body);
    const r = await call('/api/rates');
    ok(r.status === 200 && r.body.ok === true && r.body.rates, '预览汇率可用', r.body && r.body.error);

    /* 真实 core 契约抽查（heat 全量 + sdg/status） */
    const heat = await call('/api/climate/heat?city=beijing');
    ok(heat.status === 200 && heat.body.ok === true, '预览 heat ok:true', heat.body && heat.body.error);
    for (const k of MANDATORY) ok(heat.body[k] !== undefined, `预览 heat 契约字段 ${k}`);
    ok(validAssessment(heat.body), '预览 heat risk_level 取值域', heat.body.risk_level);
    ok(heat.body.evidence && heat.body.evidence.value !== undefined && heat.body.evidence.unit !== undefined, '预览 heat evidence 形状');
    ok(typeof heat.body.stale === 'boolean', '预览 heat stale 布尔');
    ok(originalSample(heat.body), `预览 heat as_of 保留原始时间和样例标记（${heat.body.as_of}）`);
    const sdgC = await call('/api/climate/sdg?country=CHN');
    ok(sdgC.status === 200 && sdgC.body.ok === true && MANDATORY.every((k) => sdgC.body[k] !== undefined), '预览 sdg 本地快照 + 契约', sdgC.body && sdgC.body.error);
    const st = await call('/api/climate/status');
    ok(st.status === 200 && st.body.ok === true && MANDATORY.every((k) => st.body[k] !== undefined), '预览 status 源健康面板 + 契约', st.body && st.body.error);

    /* 八城 × 八工具覆盖矩阵（六灾种 + 灾害聚合 + SDG；MA 可研判城市全集，样例必须全部
       可用且 risk_level 落在统一契约取值域——预览件硬要求，2026-10-07 起含气旋/野火） */
    const CITIES8 = ['beijing', 'tokyo', 'singapore', 'paris', 'london', 'newyork', 'rio', 'sydney'];
    const TOOLS8 = ['heat', 'air', 'flood', 'cyclones', 'earthquakes', 'wildfire', 'disasters', 'sdg'];
    let covBad = 0, riskBad = 0;
    for (const c of CITIES8) {
      for (const t of TOOLS8) {
        const u = t === 'sdg' ? `/api/climate/sdg?country=${{ beijing: 'CHN', tokyo: 'JPN', singapore: 'SGP', paris: 'FRA', london: 'GBR', newyork: 'USA', rio: 'BRA', sydney: 'AUS' }[c]}`
          : `/api/climate/${t}?city=${c}`;
        const g = await call(u);
        if (!(g.status === 200 && g.body && g.body.ok === true)) { covBad++; ok(false, `覆盖 ${t}:${c}`, g.body && g.body.error); }
        else if (!validAssessment(g.body)) { riskBad++; ok(false, `覆盖 ${t}:${c} risk_level 越域`, g.body.risk_level); }
      }
    }
    ok(covBad === 0, `八城×八工具样例覆盖全过（${CITIES8.length * TOOLS8.length} 格）`, covBad);
    ok(riskBad === 0, `八城×八工具 risk_level 取值域全过（${CITIES8.length * TOOLS8.length} 格）`, riskBad);

    /* GE 专属代理在预览版按不可达语义 503（GE 整体禁用，代理不分发） */
    const geProxy = await call('/api/celestrak/stations');
    ok(geProxy.status === 503, '预览 GE 专属代理 → 503 不可达语义', geProxy.status);

    /* 校验不放宽：与在线/离线子进程同口径 */
    const bad1 = await call('/api/climate/heat');
    ok(bad1.status === 400 && bad1.body.error === 'invalid_params', '预览 heat 缺定位参数 → 400', bad1.body);
    const bad2 = await call('/api/climate/earthquakes?city=beijing&radius=9999');
    ok(bad2.status === 400 && bad2.body.error === 'invalid_params', '预览 earthquakes radius 越界 → 400', bad2.body);
    const bad3 = await call('/api/climate/nope');
    ok(bad3.status === 404 && bad3.body.error === 'unknown_tool', '预览未知工具 → 404', bad3.body);
    const bad4 = await call('/api/climate/sdg?country=XXX');
    ok(bad4.status === 400 && bad4.body.error === 'unknown_country', '预览 sdg 未知国家 → 400', bad4.body);
    const post = await call('/api/climate/heat?city=beijing', { method: 'POST' });
    ok(post.status === 405, '预览 POST → 405 method_not_allowed', post.status);

    /* LLM：恒 demo 语义（密钥在预览版被剥离，不出浏览器） */
    const ex = await call('/api/llm/exchange', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ge-key': 'SHOULD_BE_STRIPPED' }, body: '{}' });
    ok(ex.status === 200 && ex.body.mode === 'demo', '预览 exchange 携密钥仍 demo（密钥剥离）', ex.body);
    const chat = await call('/api/llm/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) });
    ok(chat.status === 401, '预览 chat 无令牌 → 401', chat.status);

    /* 缓存命中与样例地震事件原始日期。 */
    await call('/api/climate/heat?city=paris');
    const h2 = await call('/api/climate/heat?city=paris');
    ok((h2.headers.get('x-climate-cache') || '') === 'HIT', '预览 x-climate-cache HIT', h2.headers.get('x-climate-cache'));
    const q = await call('/api/climate/earthquakes?city=tokyo&days=7');
    if (q.status === 200 && q.body.ok === true && Array.isArray(q.body.events) && q.body.events.length) {
      ok(Date.parse(q.body.events[0].at) <= Date.parse(CAPTURED), '预览地震事件保留采集时的历史事件日期', q.body.events[0].at);
    } else {
      ok(q.status === 200 && q.body.ok === true, '预览地震路由可用', q.body && q.body.error);
    }
  } finally {
    globalThis.fetch = savedGlobalFetch;
    Object.assign(process.env, {
      ...(savedEnv.k !== undefined ? { LLM_API_KEY: savedEnv.k } : {}),
      ...(savedEnv.f !== undefined ? { CLIMATE_FIRMS_MAP_KEY: savedEnv.f } : {}),
      ...(savedEnv.w !== undefined ? { CLIMATE_WAQI_TOKEN: savedEnv.w } : {}),
    });
  }
}

/* D. 主版本隐藏页暂停图层轮询：从 index.html 抽出 visibilitychange 监听块，
   在 vm 里以真实回调语义驱动（注入 document.hidden 与 geStartTimers/geStopTimers 探针），
   断言隐藏页不再保留任何轮询计时器——即隐藏页不会再产生新的 /api/* 请求。 */
function testHiddenTabPause() {
  console.log('\n── D. 主版本：隐藏页暂停图层轮询 ──');
  const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  /* index.html 另有一处 visibilitychange 监听（渲染循环 fps 预热/风场时间戳），与本断言无关：
     这里只取「操作 GE 图层计时器」的那一块，保证主循环那段保持零改动。 */
  const blocks = [...html.matchAll(/document\.addEventListener\('visibilitychange',[\s\S]*?\n\}\);/g)]
    .map((m) => m[0])
    .filter((block) => block.includes('geStopTimers'));
  ok(blocks.length === 1, 'index.html 恰有 1 处 visibilitychange 监听负责暂停图层轮询', blocks.length);
  if (blocks.length !== 1) return;

  const drive = (active, hidden, { loading = false, tour = false } = {}) => {
    const calls = [];
    const listeners = [];
    const GE = {
      active, loading, booted:!loading, viewer:{useDefaultRenderLoop:active},
      tour:{on:tour, timer:tour ? 12 : 0, busy:tour && hidden, idx:3}, flight:tour && hidden
    };
    const document = {
      hidden,
      addEventListener: (type, fn) => { if (type === 'visibilitychange') listeners.push(fn); },
    };
    vm.runInNewContext(blocks[0], {
      document,
      GE,
      geStopTimers: () => calls.push('stop'),
      geStartTimers: () => calls.push('start'),
      clearTimeout: timer => { if (timer) calls.push('clear-' + timer); },
      geTourAllowed: () => true,
      geCancelFlight: () => calls.push('cancel'),
      geTourRun: resume => calls.push(resume ? 'resume' : 'restart'),
    });
    listeners.forEach((fn) => fn());
    return { calls: calls.join(','), registered: listeners.length, tour:GE.tour, rendering:GE.viewer.useDefaultRenderLoop };
  };

  const hiddenState = drive(true, true);
  ok(hiddenState.registered === 1 && hiddenState.calls === 'stop',
    '上帝视角开启时切到隐藏页 → 停掉全部图层轮询（无新增 /api 请求）', hiddenState);
  const visibleState = drive(true, false);
  ok(visibleState.calls === 'start',
    '恢复可见 → 重新启动轮询（geStartTimers 首行自带 geStopTimers，不叠加）', visibleState);
  const inactiveState = drive(false, true);
  ok(inactiveState.calls === '',
    '上帝视角未开启时隐藏 → 不触碰计时器，不介入 Three.js 主循环', inactiveState);
  const paused = drive(true, true, {tour:true});
  ok(paused.calls === 'stop,clear-12,cancel' && paused.tour.on && !paused.tour.timer &&
    !paused.tour.busy && paused.tour.idx === 2 && !paused.rendering,
    '隐藏时暂停导览并记住未完成的目标，不修改用户选择', paused);
  const resumed = drive(true, false, {tour:true});
  ok(resumed.calls === 'start,resume' && resumed.rendering,
    '恢复可见时接续原有导览，不从头播放', resumed);
  ok(drive(true, false, {loading:true}).calls === '', '引擎正在加载时不提前启动图层或导览');
}

async function main() {
  console.log('[check-offline] 离线演示模式自测（端口 ' + PORT + '，全程零外联）');
  await testOffline();
  await testOnline();
  testHiddenTabPause();
  await testPreview();
  console.log(`\n[check-offline] ${process.exitCode ? '存在失败项' : '全部通过'}（${n} 断言）`);
  if (process.exitCode) process.exit(1);
}

main().catch((err) => { console.error('[check-offline] 失败：', err && err.message); process.exit(1); });
