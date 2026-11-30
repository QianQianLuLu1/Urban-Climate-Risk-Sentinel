#!/usr/bin/env node
/* work/build-sample-data.mjs —— 构建期离线样例录制器（Node 18+，零依赖）
 *
 * 驱动 serve.mjs（GE_RECORD_SAMPLES=1）对真实上游发起一轮完整请求，把 JSON/纯文本响应冻结为
 * data/samples/upstream/ 固定样例 + manifest.json，供离线演示模式（GE_OFFLINE=1 / --offline /
 * ?offline=1 / 独立运行版）重放；重放时时间戳由 serve.mjs 统一重锚定到当前。
 * 录制走 serve.mjs 的真实核心代码（weather/rates/climate core）→ 上游 URL 天然一致，零猜测。
 *
 * 用法：
 *   node work/build-sample-data.mjs          # 录制（需真实网络；服务端密钥子源自动禁用防泄漏）
 *   node work/build-sample-data.mjs --check  # 零网络：校验清单/样例文件完整可解析 + REQUIRED 覆盖完备
 *
 * 注意：录制产物（含真实数值快照）提交入库；仅供演示，页面横幅固定标注"模拟数据，不可用于真实决策"。
 */

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { __test as climateTest } from '../supabase/functions/climate/core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = path.join(ROOT, 'data', 'samples', 'manifest.json');
const PORT = 8897;
const BASE = `http://127.0.0.1:${PORT}`;
const CHECK = process.argv.includes('--check');

const ALL_CITIES = [...climateTest.CLIMATE_CITIES.keys()];          /* 八城白名单 id */
const SAMPLE_CITIES = ALL_CITIES;                                    /* 气候工具样例城市（2026-10-06 起 八城全覆盖，单文件预览版逐城自有样例） */
const TLE_GROUPS = ['stations', 'visual', 'gps-ops', 'glo-ops', 'galileo', 'geo', 'starlink'];
/* P0 全部端点硬失败（2026-10-07 起）：气候六灾种 + 灾害聚合是 MA 研判主线，GE 代理
   （TLE 六组 / launches / perimeters）是主版本离线演示路径，失败一律非 0 退出——
   缺失必须显式暴露，禁止静默降级为"仅告警"。唯一例外 celestrak:starlink 为软失败：
   CelesTrak 对同组 2 小时内重复下载只返回限速通知页（上游政策，非本仓库可控），
   层本身默认不选装，离线语义保持诚实 502；限速窗口过后重跑本脚本即自动补录。
   NMC 台影子源为 best-effort 合并子源，缺样例只在响应 notes 注明，不合成、不伪造。 */
const STRICT = new Set([
  'weather', 'rates', 'heat', 'air', 'flood', 'earthquakes', 'disasters', 'wildfire', 'cyclones',
  'launches', 'perimeters', ...TLE_GROUPS.map((g) => `celestrak:${g}`),
]);
const SOFT_OK = new Set(['celestrak:starlink']); /* 允许软失败的已知上游政策项 */

/* REQUIRED 覆盖规格（P0/P1 样例完备性的单一事实源）：
   - 录制结束自检与 --check 用它校验 data/samples/manifest.json（缺失即非 0）；
   - work/build-standalone.mjs 复用为"内联完整性校验"（缺样例即构建失败）。
   匹配语义与 serve.mjs/预览桩 lookupSample 对齐（host+path 全等）；同一 host+path 存在
   多签名时（weather/heat 共用 forecast 端点、climate 野火与 GE 周界共用 WFIGS 服务）
   用 pin 子串区分。perCity 项按八城坐标逐城核对；global 项按路由条数核对。 */
export const REQUIRED_COVERAGE = [
  { label: 'weather', perCity: true, host: 'api.open-meteo.com', path: '/v1/forecast', pin: 'current=temperature_2m,weather_code' },
  { label: 'heat', perCity: true, host: 'api.open-meteo.com', path: '/v1/forecast', pin: 'daily=temperature_2m_max,temperature_2m_min' },
  { label: 'air', perCity: true, host: 'air-quality-api.open-meteo.com', path: '/v1/air-quality', pin: 'current=pm2_5' },
  { label: 'flood', perCity: true, host: 'flood-api.open-meteo.com', path: '/v1/flood', pin: 'daily=river_discharge' },
  { label: 'earthquakes', perCity: true, host: 'earthquake.usgs.gov', path: '/fdsnws/event/1/query', pin: 'format=geojson' },
  { label: 'wildfire(WFIGS·climate)', host: 'services3.arcgis.com', path: '/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query', pin: 'maxallowableoffset=0.01', min: 1 },
  { label: 'cyclones(NHC)', host: 'www.nhc.noaa.gov', path: '/CurrentStorms.json', pin: null, min: 1 },
  { label: 'rates(主源)', host: 'open.er-api.com', path: '/v6/latest/CNY', pin: null, min: 1 },
  { label: 'rates(备源)', host: 'api.frankfurter.dev', path: '/v1/latest', pin: 'base=CNY', min: 1 },
  { label: 'launches(LL2)', host: 'll.thespacedevs.com', path: '/2.2.0/launch/upcoming/', pin: null, min: 1 },
  { label: 'perimeters(GE·WFIGS)', host: 'services3.arcgis.com', path: '/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query', pin: 'maxallowableoffset=0.001', min: 1 },
  ...TLE_GROUPS.filter((g) => g !== 'starlink').map((g) => ({ label: `celestrak:${g}`, host: 'celestrak.org', path: '/NORAD/elements/gp.php', pin: `group=${g}`, min: 1 })),
  /* GDACS 只要求 EQ/FL/WF/VO 四类：TC/DR 上游响应实测 1.7MB/47s 与 3.1MB/102s（2026-10-07），
     超出 climate core 统一 30s 上游超时契约（2026-10-07 实测时为 5s，2026-10-09 归一至 30s 后该量级仍超时）——在线主版本同样恒超时、按合并语义 okN>0 降级并
     在 evidence.notes 注明。列入 REQUIRED 会让管线永久红，放宽超时则改主版本行为，均不可取。 */
  ...['EQ', 'FL', 'WF', 'VO'].map((t) => ({ label: `disasters:${t}`, host: 'www.gdacs.org', path: '/gdacsapi/api/events/geteventlist/MAP', pin: `eventtype=${t}`, min: 1 })),
];

/* 对照 REQUIRED_COVERAGE 校验 manifest，返回缺失清单（空数组 = 覆盖完备） */
export function coverageGaps(manifest) {
  const routes = (manifest && Array.isArray(manifest.routes)) ? manifest.routes : [];
  const gaps = [];
  for (const req of REQUIRED_COVERAGE) {
    const hit = routes.filter((r) => r.host === req.host && r.path === req.path
      && (req.pin == null || (Array.isArray(r.pinned) && r.pinned.some((p) => String(p).includes(req.pin)))));
    if (req.perCity) {
      const missing = ALL_CITIES.filter((id) => {
        const c = climateTest.CLIMATE_CITIES.get(id);
        return !hit.some((r) => r.lat != null && Math.abs(r.lat - c.lat) < 1e-3 && Math.abs(r.lon - c.lon) < 1e-3);
      });
      if (missing.length) gaps.push(`${req.label}: 缺 ${missing.join('/')}`);
    } else if (hit.length < (req.min || 1)) {
      gaps.push(`${req.label}: 仅 ${hit.length} 条（需 ≥ ${req.min || 1}）`);
    }
  }
  return gaps;
}

function cityUrl(id, pathQ) {
  const c = climateTest.CLIMATE_CITIES.get(id);
  return `${BASE}${pathQ}?city=${id}&lat=${c.lat}&lon=${c.lon}`;
}

function buildTargets() {
  const t = [];
  for (const id of ALL_CITIES) t.push({ name: `weather:${id}`, url: cityUrl(id, '/api/weather'), kind: 'json' });
  t.push({ name: 'rates', url: `${BASE}/api/rates`, kind: 'json' });
  for (const id of SAMPLE_CITIES) {
    t.push({ name: `heat:${id}`, url: cityUrl(id, '/api/climate/heat'), kind: 'json' });
    t.push({ name: `air:${id}`, url: cityUrl(id, '/api/climate/air'), kind: 'json' });
    t.push({ name: `flood:${id}`, url: cityUrl(id, '/api/climate/flood'), kind: 'json' });
    t.push({ name: `earthquakes:${id}`, url: cityUrl(id, '/api/climate/earthquakes'), kind: 'json' });
    t.push({ name: `disasters:${id}`, url: cityUrl(id, '/api/climate/disasters'), kind: 'json' });
    /* 野火样例：geometry 参数不入签名 → 八城共享 1 份 WFIGS 样例（最近城语义不适用） */
    t.push({ name: `wildfire:${id}`, url: cityUrl(id, '/api/climate/wildfire'), kind: 'json' });
  }
  t.push({ name: 'cyclones', url: `${BASE}/api/climate/cyclones?city=beijing`, kind: 'json' });
  for (const g of TLE_GROUPS) {
    t.push({ name: `celestrak:${g}`, url: `${BASE}/api/celestrak/${g}`, kind: 'tle', soft: SOFT_OK.has(`celestrak:${g}`) });
  }
  /* GE 代理（主版本离线演示路径）：launches 为 LL2 裁剪前原始响应；perimeters 用加州内华达
     10° 窗口录制（bbox/geometry 不入签名，一份样例覆盖任意视野请求；>3MB 时收缩窗口重录） */
  t.push({ name: 'launches', url: `${BASE}/api/launches`, kind: 'rawjson', expect: (j) => Array.isArray(j.results) && j.results.length > 0 });
  t.push({ name: 'perimeters', url: `${BASE}/api/fires/perimeters?west=-125&south=35&east=-115&north=45`, kind: 'rawjson', expect: (j) => Array.isArray(j.features) && j.features.length > 0 });
  return t;
}

const ok = (cond, label) => { console.log((cond ? '  ✓ ' : '  ✗ ') + label); return !!cond; };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJsonTle(target, tries = 2) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(target.url, { signal: AbortSignal.timeout(30000) });
      if (target.kind === 'tle') {
        const text = await res.text();
        if (res.ok && text.length > 100) return { good: true };
        throw new Error(`HTTP ${res.status} / ${text.length}B`);
      }
      if (target.kind === 'rawjson') {
        /* GE 代理原始响应（launches {results}/perimeters FeatureCollection），非统一契约 */
        const j = await res.json();
        if (res.ok && j && typeof j === 'object' && (!target.expect || target.expect(j))) return { good: true };
        throw new Error(`HTTP ${res.status} / 形状不符`);
      }
      const j = await res.json();
      if (res.ok && j && j.ok === true) return { good: true, risk: j.risk_level };
      throw new Error(`HTTP ${res.status} / ok=${j && j.ok} / ${j && j.error}`);
    } catch (err) { lastErr = err; await delay(800); }
  }
  return { good: false, err: String((lastErr && lastErr.message) || lastErr).slice(0, 120) };
}

async function waitReady() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return true;
    } catch { /* 未就绪继续等 */ }
    await delay(250);
  }
  return false;
}

async function main() {
  if (CHECK) {
    console.log('[samples] --check：零网络校验 data/samples/manifest.json 与样例文件');
    if (!existsSync(MANIFEST)) { console.error('  ✗ manifest.json 不存在'); process.exit(1); }
    const man = JSON.parse(readFileSync(MANIFEST, 'utf8'));
    let bad = 0, bytes = 0;
    if (!ok(Array.isArray(man.routes) && man.routes.length >= 15, `路由条目 ${man.routes.length} ≥ 15`)) bad++;
    if (!ok(Array.isArray(man.cities) && man.cities.length === 8, `样例城市登记 ${man.cities.length} = 8`)) bad++;
    for (const r of man.routes) {
      const f = path.join(ROOT, 'data', 'samples', r.file);
      if (!existsSync(f)) { console.error(`  ✗ 缺失 ${r.file}`); bad++; continue; }
      bytes += statSync(f).size;
      if (r.kind === 'json') {
        try { JSON.parse(readFileSync(f, 'utf8')); } catch (e) { console.error(`  ✗ JSON 损坏 ${r.file}: ${e.message}`); bad++; }
      } else if (statSync(f).size < 50) { console.error(`  ✗ 文本样例过小 ${r.file}`); bad++; }
      if (r.kind === 'text' && r.host === 'celestrak.org') {
        /* 内容复核：CelesTrak 限速通知页为 HTTP 200 但非轨道数据，不得作为样例入库 */
        const body = readFileSync(f, 'utf8');
        if (!/^1 /m.test(body)) { console.error(`  ✗ TLE 样例非轨道数据（限速通知页？）${r.file}`); bad++; }
      }
    }
    /* slug 唯一性：不同请求签名不得共享同一文件（slug 截断时代 celestrak 四组/weather-heat 曾互相覆盖） */
    const byFile = new Map();
    for (const r of man.routes) {
      const sig = [r.host, r.path, (r.pinned || []).join('&'), r.lat, r.lon].join('|');
      if (byFile.has(r.file) && byFile.get(r.file) !== sig) { console.error(`  ✗ 同文件多签名 ${r.file}`); bad++; }
      byFile.set(r.file, sig);
    }
    /* REQUIRED 覆盖完备性：结构性缺失检测（应录未录的端点/城市/GDACS 类别在此暴露） */
    const gaps = coverageGaps(man);
    for (const g of gaps) { console.error('  ✗ 覆盖缺失 ' + g); bad++; }
    if (bad) { console.error(`[samples] --check 失败：${bad} 处问题`); process.exit(1); }
    console.log(`[samples] --check 通过：${man.routes.length} 条路由 / REQUIRED 覆盖 ${REQUIRED_COVERAGE.length} 项全过 / ${(bytes / 1048576).toFixed(1)} MB / 采集于 ${man.captured_at}`);
    return;
  }

  console.log('[samples] 录制开始：启动 serve.mjs（GE_RECORD_SAMPLES=1，零密钥，端口 ' + PORT + '）');
  const child = spawn(process.execPath, ['serve.mjs'], {
    cwd: ROOT,
    env: { ...process.env, GE_RECORD_SAMPLES: '1', GE_NO_ENV: '1', PORT: String(PORT) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errTail = '';
  child.stderr.on('data', (d) => { errTail = (errTail + d.toString()).slice(-400); });

  const targets = buildTargets();
  let pass = 0, warn = 0, fail = 0;
  const failures = [];
  try {
    if (!(await waitReady())) throw new Error('serve.mjs 未就绪：' + errTail.slice(-200));
    console.log('[samples] 服务就绪，开始逐端点录制（' + targets.length + ' 项）');
    for (const t of targets) {
      const r = await fetchJsonTle(t);
      await delay(300); /* 上游限速礼貌间隔 */
      const label = t.name + (r.risk ? `（${r.risk}）` : '');
      if (r.good) { ok(true, label); pass++; }
      else if (t.soft) { console.warn('  ⚠ 跳过（软失败，离线按不可达语义诚实降级）' + label + '：' + r.err); warn++; }
      else { ok(false, label + '：' + r.err); fail++; failures.push(t.name); }
    }
  } finally {
    child.kill('SIGTERM');
    await delay(600);
    if (!child.killed) child.kill('SIGKILL');
  }

  /* SIGTERM 触发 serve.mjs flush manifest；此处补登记样例城市供 /api/health 展示 */
  /* TLE 垃圾样例清理：CelesTrak 限速通知页为 HTTP 200 但非轨道数据，录制桩会照常落盘，
     重放时 fetchTle 校验必败——按内容复核，无效即删文件并从 manifest 注销 */
  const manSweep = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const badTle = manSweep.routes.filter((r) => r.kind === 'text' && r.host === 'celestrak.org'
    && !/^1 /m.test(readFileSync(path.join(ROOT, 'data', 'samples', r.file), 'utf8')));
  if (badTle.length) {
    for (const r of badTle) rmSync(path.join(ROOT, 'data', 'samples', r.file));
    manSweep.routes = manSweep.routes.filter((r) => !badTle.includes(r));
    writeFileSync(MANIFEST, JSON.stringify(manSweep, null, 2) + '\n');
    console.log(`[samples] 清理非 TLE 内容样例 ${badTle.length} 个（上游限速通知页，不入库）`);
  }
  const man = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  man.cities = ALL_CITIES;
  writeFileSync(MANIFEST, JSON.stringify(man, null, 2) + '\n');
  /* 清扫孤儿样例：slug 规则变更或上游变更后，manifest 未引用的旧文件一律移除 */
  const referenced = new Set(man.routes.map((r) => r.file));
  const upstreamDir = path.join(ROOT, 'data', 'samples', 'upstream');
  let swept = 0;
  if (existsSync(upstreamDir)) {
    for (const host of readdirSync(upstreamDir)) {
      const hostDir = path.join(upstreamDir, host);
      if (!statSync(hostDir).isDirectory()) continue;
      for (const f of readdirSync(hostDir)) {
        const fp = path.join(hostDir, f);
        if (statSync(fp).isDirectory()) continue;
        const rel = `upstream/${host}/${f}`;
        if (!referenced.has(rel)) { rmSync(fp); swept++; }
      }
    }
  }
  const bytes = man.routes.reduce((s, r) => s + statSync(path.join(ROOT, 'data', 'samples', r.file)).size, 0);

  /* REQUIRED 覆盖自检：目标级成功不等于样例完备（GDACS 逐类、逐城矩阵在此兜底） */
  const gaps = coverageGaps(man);
  for (const g of gaps) { console.error('  ✗ 覆盖缺失 ' + g); fail++; failures.push('coverage:' + g); }

  console.log(`\n[samples] 录制完成：成功 ${pass} · 告警 ${warn} · 失败 ${fail} · ${man.routes.length} 条路由 / ${(bytes / 1048576).toFixed(1)} MB` + (swept ? ` · 清扫孤儿样例 ${swept} 个` : ''));
  console.log('[samples] 采集时刻 ' + man.captured_at + '（重放时时间戳自动重锚定到当前）');
  if (fail) { console.error('[samples] 演示主链路存在失败项：' + failures.join(', ')); process.exit(1); }
}

/* 仅 CLI 直跑执行 main；被 work/build-standalone.mjs 以 import 复用 REQUIRED_COVERAGE/coverageGaps 时不产生副作用 */
const IS_CLI = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (IS_CLI) main().catch((err) => { console.error('[samples] 失败：', err && err.message); process.exit(1); });
