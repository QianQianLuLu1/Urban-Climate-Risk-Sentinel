#!/usr/bin/env node
/* fix-china-boundary.mjs — 主版本地球底图中国边界合规整改 / 自检
 *
 * 背景：index.html 内联 data-geo 来自 ne_110m_admin_0_countries，存在四项不合规：
 *   ① Taiwan 作为 "Sovereign country" 独立要素；② 藏南划入 India；
 *   ③ 南海诸岛整体缺失；④ 钓鱼岛/赤尾屿缺失。逐项证据见 MAP-COMPLIANCE-NOTES.md。
 *
 * 用法：
 *   node work/fix-china-boundary.mjs --check   零网络：对现有 index.html data-geo 跑全部合规断言，exit 0 = 全过
 *   node work/fix-china-boundary.mjs           构建期联网：拉取 DataV GeoAtlas 官方口径数据 → 断言 → 重写 data-geo
 *
 * 数据来源：https://geo.datav.aliyun.com/areas_v3/bound/100000.json
 *   （阿里云 DataV GeoAtlas，官方行政区划数据衍生集，中国边界口径含台湾省、藏南、
 *    南海诸岛、钓鱼岛、港澳；其余 176 国维持 Natural Earth 110m，公开领域。）
 * 诚实声明：审图号未经人工对照官方标准地图核实前不填；本脚本断言通过 ≠ 免于人工复核。
 *
 * 回归教训（2026-10-08）：India 重拼曾因 Polygon.coordinates 多包一层导致环退化，
 * 「印度不含藏南」PIP 恒 false 空真通过——故断言集必须含正向包含（印度含新德里等）
 * 与全要素外环健全性检查，杜绝空真。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = path.join(ROOT, 'index.html');
const SRC_URL = 'https://geo.datav.aliyun.com/areas_v3/bound/100000.json';
const DATA_GEO_RE = /<script id="data-geo" type="application\/json">([\s\S]*?)<\/script>/;

/* ---------------- 几何工具 ---------------- */
function pip(pt, ring) { // 射线法，单环
  const [x, y] = pt; let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
function polysOf(geom) {
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates];
  if (geom.type === 'MultiPolygon') return geom.coordinates;
  return [];
}
function inGeom(pt, geom) { // 含洞判定
  for (const poly of polysOf(geom)) {
    if (pip(pt, poly[0])) {
      let hole = false;
      for (let h = 1; h < poly.length; h++) if (pip(pt, poly[h])) hole = true;
      if (!hole) return true;
    }
  }
  return false;
}
function nearGeom(pt, geom, tolDeg) { // 小岛礁近邻判定（岛太小，PIP 测试点难保证落在环内）
  const t2 = tolDeg * tolDeg;
  for (const poly of polysOf(geom)) for (const ring of poly) {
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const [x, y] of ring) { if (x < lo[0]) lo[0] = x; if (y < lo[1]) lo[1] = y; if (x > hi[0]) hi[0] = x; if (y > hi[1]) hi[1] = y; }
    if (pt[0] < lo[0] - tolDeg || pt[0] > hi[0] + tolDeg || pt[1] < lo[1] - tolDeg || pt[1] > hi[1] + tolDeg) continue;
    for (const [x, y] of ring) { const dx = x - pt[0], dy = y - pt[1]; if (dx * dx + dy * dy <= t2) return true; }
  }
  return false;
}
function dpSimplify(ring, tol) { // Douglas-Peucker，保闭合（首尾相同）
  if (ring.length < 5) return ring;
  const closed = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
  const pts = closed ? ring.slice(0, -1) : ring;
  const keep = new Array(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const seg2 = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1]; return dx * dx + dy * dy; };
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    if (j <= i + 1) continue;
    const a = pts[i], b = pts[j];
    const L2 = seg2(a, b);
    let kMax = -1, dMax = -1;
    for (let k = i + 1; k < j; k++) {
      const p = pts[k];
      let d2;
      if (L2 === 0) { d2 = seg2(a, p); }
      else {
        let t = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / L2;
        t = Math.max(0, Math.min(1, t));
        const px = a[0] + t * (b[0] - a[0]), py = a[1] + t * (b[1] - a[1]);
        d2 = seg2([px, py], p);
      }
      if (d2 > dMax) { dMax = d2; kMax = k; }
    }
    if (dMax > tol * tol) { keep[kMax] = true; stack.push([i, kMax], [kMax, j]); }
  }
  const out = pts.filter((_, i) => keep[i]);
  if (closed) {
    // 闭合环简化结果不足 4 点（三角形下限）说明是微型岛礁被坍缩，保留原始环
    if (out.length < 4) return ring;
    out.push(out[0]);
  }
  return out;
}
function simplifyGeom(geom, tol) {
  const polys = polysOf(geom).map(poly => poly.map(ring => dpSimplify(ring, tol)));
  return { type: 'MultiPolygon', coordinates: polys };
}
function bboxOf(geom) {
  let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (const poly of polysOf(geom)) for (const ring of poly) for (const [x, y] of ring) {
    if (!isFinite(x) || !isFinite(y)) throw new Error('环坐标出现非有限值');
    if (x < lo[0]) lo[0] = x; if (y < lo[1]) lo[1] = y; if (x > hi[0]) hi[0] = x; if (y > hi[1]) hi[1] = y;
  }
  return [lo[0], lo[1], hi[0], hi[1]];
}

/* ---------------- 合规断言 ---------------- */
const STRICT_IN_CHINA = [
  ['台湾岛', [121.0, 23.7]], ['海南岛', [109.8, 19.2]],
  ['藏南-达旺', [91.87, 27.58]], ['藏南-西巴霞曲', [94.3, 28.2]], ['藏南-察隅县城', [97.47, 28.47]],
  ['阿克赛钦', [78.9, 34.9]], ['喀喇昆仑走廊', [77.2, 36.0]],
];
const NEAR_IN_CHINA = [ // 硬断言：近邻 0.25°
  ['钓鱼岛', [123.47, 25.75]], ['永兴岛(西沙)', [112.34, 16.83]],
  ['东沙岛', [116.73, 20.7]], ['太平岛(南沙)', [114.37, 10.37]],
  ['香港', [114.17, 22.32]], ['澳门', [113.55, 22.2]],
];
const NEAR_IN_CHINA_SOFT = [ // 软断言：缺失仅警告（上游粒度差异）
  ['赤尾屿', [123.55, 25.9]], ['美济礁', [115.5, 9.9]], ['曾母暗沙', [112.35, 3.98]], ['黄岩岛(中沙)', [117.75, 15.13]],
];
const NOT_IN_INDIA = [
  ['藏南-西巴霞曲', [94.3, 28.2]], ['藏南-察隅县城', [97.47, 28.47]],
  // 邻国波及防回归（2026-10-08 回归教训：窗口拼接曾把不丹东缘切进 India）
  ['不丹-中部', [90.4, 27.5]], ['不丹-东缘', [91.3, 27.4]], ['缅甸-葡萄镇', [97.5, 28.1]], ['缅甸-密支那', [96.0, 25.4]],
];
const IN_INDIA = [ // 正向断言：防止 India 环退化/消失时空真通过（回归教训见文件头）
  ['新德里', [77.2, 28.6]], ['孟买', [72.88, 19.07]], ['加尔各答', [88.36, 22.57]], ['阿萨姆-迪布鲁格尔', [94.9, 27.48]],
];

function runAssertions(geo, log) {
  const results = [];
  const add = (name, pass, detail = '') => { results.push({ name, pass, detail }); log(`  ${pass ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`); };

  const taiwanFeats = geo.features.filter(f => ['Taiwan'].includes(f.properties?.ADMIN) || ['Taiwan'].includes(f.properties?.TYPE) || ['Taiwan'].includes(f.properties?.SOVEREIGNT));
  add('不存在 Taiwan 独立国家要素', taiwanFeats.length === 0, taiwanFeats.length ? `命中 ${taiwanFeats.length} 个` : '');
  // 环健全性：任一要素外环 < 4 顶点即数据损坏（防退化环空真）
  const degenerate = geo.features.filter(f => polysOf(f.geometry).some(poly => !poly[0] || poly[0].length < 4));
  add('全部要素外环 ≥ 4 顶点', degenerate.length === 0, degenerate.length ? `退化要素：${degenerate.map(f => f.properties?.ADMIN).join('、')}` : '');
  const china = geo.features.find(f => f.properties?.ADMIN === 'China');
  const india = geo.features.find(f => f.properties?.ADMIN === 'India');
  add('存在 China 要素', !!china);
  add('存在 India 要素', !!india);
  if (!china) return results;
  for (const [name, pt] of STRICT_IN_CHINA) add(`中国含 ${name}`, inGeom(pt, china.geometry));
  for (const [name, pt] of NEAR_IN_CHINA) add(`中国近邻含 ${name}`, nearGeom(pt, china.geometry, 0.25));
  for (const [name, pt] of NEAR_IN_CHINA_SOFT) add(`中国近邻含 ${name}(软)`, nearGeom(pt, china.geometry, 0.3));
  if (india) {
    for (const [name, pt] of NOT_IN_INDIA) add(`印度不含 ${name}`, !inGeom(pt, india.geometry));
    for (const [name, pt] of IN_INDIA) add(`印度含 ${name}`, inGeom(pt, india.geometry));
  }
  return results;
}

/* ---------------- 印度要素藏南段手术 ---------------- */
// 用官方藏南段界线替换 India 环上的「麦克马洪线」隆起段。
// 拼接锚点 = 官方界线与 India 环的真实交点（线段求交），保证两要素严格共享同一段官方线，
// 不在过渡处切割第三国（不丹/缅甸）领土。
function segX(a, b, c, d) { // 线段 ab 与 cd 交点，无交点返回 null
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) return [a[0] + t * r[0], a[1] + t * r[1]];
  return null;
}

function patchIndia(indiaFeat, chinaGeom, log) {
  const BOX = { lonLo: 91.2, lonHi: 98.0, latLo: 26.8, latHi: 29.8 }; // 仅用于从中国环提取官方藏南段
  const inBox = ([x, y]) => x >= BOX.lonLo && x <= BOX.lonHi && y >= BOX.latLo && y <= BOX.latHi;

  // 1) 从中国（DataV）环里取窗口内的连续子径 C（官方藏南段界线，西→东）
  let segC = null;
  for (const poly of polysOf(chinaGeom)) {
    const ring = poly[0];
    for (let i = 0; i < ring.length; i++) {
      if (!inBox(ring[i])) continue;
      let j = i;
      while (j < ring.length && inBox(ring[j])) j++;
      const run = ring.slice(i, j);
      if (!segC || run.length > segC.length) segC = run;
      i = j;
    }
  }
  if (!segC || segC.length < 4) throw new Error(`未能从中国界线提取藏南段（窗口内顶点 ${segC ? segC.length : 0} 个）`);
  log(`  中国界线藏南段提取：${segC.length} 顶点（${segC[0].map(v => v.toFixed(2))} → ${segC[segC.length - 1].map(v => v.toFixed(2))}）`);

  // 2) 官方界线与 India 环求交：交点即拼接锚点
  const indiaRing = polysOf(indiaFeat.geometry)[0][0];
  const open = (indiaRing[0][0] === indiaRing[indiaRing.length - 1][0] && indiaRing[0][1] === indiaRing[indiaRing.length - 1][1])
    ? indiaRing.slice(0, -1) : indiaRing.slice();
  const crossings = [];
  for (let i = 0; i < open.length; i++) {
    const a = open[i], b = open[(i + 1) % open.length];
    for (let k = 0; k < segC.length - 1; k++) {
      const x = segX(a, b, segC[k], segC[k + 1]);
      if (x) crossings.push({ i, k, pt: x });
    }
  }
  crossings.sort((p, q) => p.i - q.i || p.k - q.k);
  if (crossings.length < 2) {
    throw new Error(`官方界线与 India 环交点不足（${crossings.length} 个），无法安全拼接；交点：` +
      crossings.map(c => `环边${c.i}×C${c.k}@${c.pt.map(v => v.toFixed(2))}`).join(' '));
  }
  const t0 = crossings[0], t1 = crossings[crossings.length - 1];
  // C 上的两交点（按 C 方向排序）
  const byK = crossings.slice().sort((p, q) => p.k - q.k || p.i - q.i);
  const c0 = byK[0], c1 = byK[byK.length - 1];
  log(`  交点锚定：环边 ${t0.i}（${t0.pt.map(v => v.toFixed(2))}）↔ 环边 ${t1.i}（${t1.pt.map(v => v.toFixed(2))}）；C 段 ${c0.k}→${c1.k}`);

  // 3) 方向对齐：环上从 t0 到 t1 走西→东则 C 段用原向，否则反向
  const westToEast = t0.pt[0] <= t1.pt[0];
  const Cseg = (() => {
    const lo = Math.min(c0.k, c1.k), hi = Math.max(c0.k, c1.k);
    const inner = segC.slice(lo + 1, hi + 1); // 两交点间的 C 顶点
    const piece = westToEast ? [t0.pt, ...inner, t1.pt] : [t1.pt, ...inner.slice().reverse(), t0.pt];
    return piece;
  })();

  // 4) 拼接：环上剔除隆起段（t0→t1），换成交点间的官方界线段
  const newOpen = [
    ...open.slice(0, t0.i + 1),
    ...(westToEast ? [t0.pt] : [t1.pt]),
    ...Cseg.slice(1, -1),
    ...(westToEast ? [t1.pt] : [t0.pt]),
    ...open.slice(t1.i + 1),
  ];
  // 去除连续重复点
  const dedup = [newOpen[0]];
  for (let i = 1; i < newOpen.length; i++) {
    const p = newOpen[i], q = dedup[dedup.length - 1];
    if (Math.abs(p[0] - q[0]) > 1e-9 || Math.abs(p[1] - q[1]) > 1e-9) dedup.push(p);
  }
  dedup.push(dedup[0]);
  const finalRing = dpSimplify(dedup, 0.05);
  if (finalRing.length < 4) throw new Error(`India 重拼后环退化（${finalRing.length} 顶点）`);
  indiaFeat.geometry = { type: 'Polygon', coordinates: [finalRing] };
  log(`  India 环重拼完成：${indiaRing.length} → ${finalRing.length} 顶点（替换段含官方界线 ${Cseg.length} 顶点）`);
}

/* ---------------- 主流程 ---------------- */
const modeCheck = process.argv.includes('--check');
const log = (s) => console.log(s);

async function fetchJson(url, tries = 3) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'earth-showroom-compliance/1.0' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return JSON.parse(await res.text());
    } catch (e) {
      console.error(`  拉取失败(${i}/${tries})：${e.message}`);
      if (i === tries) throw e;
      await new Promise(r => setTimeout(r, 1500 * i));
    }
  }
}

async function main() {
  if (modeCheck) {
    log('[fix-china-boundary] --check 自检（零网络）');
    const html = fs.readFileSync(HTML, 'utf8');
    const m = html.match(DATA_GEO_RE);
    if (!m) throw new Error('未找到 data-geo 数据块');
    let geo;
    try { geo = JSON.parse(m[1]); } catch (e) { throw new Error('data-geo JSON 解析失败：' + e.message); }
    const results = runAssertions(geo, log);
    const hard = results.filter(r => !r.name.endsWith('(软)'));
    const soft = results.filter(r => r.name.endsWith('(软)') && !r.pass);
    const failed = hard.filter(r => !r.pass);
    console.log(`断言 ${results.length} 项：硬断言通过 ${hard.filter(r => r.pass).length}/${hard.length}，软断言未满足 ${soft.length}`);
    if (failed.length) throw new Error('合规断言未全过');
    log('[fix-china-boundary] 自检通过（exit 0）');
    return;
  }

  /* 构建期：联网取源 → 手术 → 断言 → 写回 */
  console.log('[fix-china-boundary] 构建期整改开始');
  const html = fs.readFileSync(HTML, 'utf8');
  const m = html.match(DATA_GEO_RE);
  if (!m) throw new Error('未找到 data-geo 数据块');
  const geo = JSON.parse(m[1]);
  const oldBytes = m[1].length;
  log(`  现有 data-geo：${geo.features.length} 要素，${oldBytes} 字节`);

  console.log('  拉取 ' + SRC_URL);
  const src = await fetchJson(SRC_URL);
  const cnSrc = src.features?.[0];
  if (!cnSrc?.geometry) throw new Error('DataV 源无中国要素');

  // 合规预断言：源数据本身必须满足全部硬项，否则拒绝写入
  // （dummy India 用有效小环：位于孟加拉湾附近、避开全部测试点，仅为通过环健全性检查）
  {
    console.log('  源数据合规预断言（PIP/近邻）：');
    const dummyIndia = { type: 'Polygon', coordinates: [[[88, 21], [92, 21], [92, 25], [88, 25], [88, 21]]] };
    // dummy India 与真实无关，「印度含/不含」行不回显，避免日志噪音
    const preLog = (s) => { if (!s.includes('印度')) log(s); };
    const pre = runAssertions({ features: [{ properties: { ADMIN: 'China' }, geometry: cnSrc.geometry }, { properties: { ADMIN: 'India' }, geometry: dummyIndia }] }, preLog);
    const need = pre.filter(r => (r.name !== '不存在 Taiwan 独立国家要素') && (r.name !== '存在 India 要素') && (r.name !== '存在 China 要素') && !r.name.startsWith('印度') && !r.name.endsWith('(软)'));
    const bad = need.filter(r => !r.pass);
    if (bad.length) throw new Error('DataV 源未通过合规预断言（' + bad.map(r => r.name).join('；') + '），拒绝写入');
  }

  // 中国要素：简化 + 最小属性 + 重算 bbox
  const TOL = 0.06;
  const cnGeom = simplifyGeom(cnSrc.geometry, TOL);
  const cnBbox = bboxOf(cnGeom);
  const cnFeat = {
    type: 'Feature',
    properties: {
      featurecla: 'Admin-0 country', ADMIN: 'China', ISO_A2: 'CN', ISO_A3: 'CHN', TYPE: 'Country',
      /* 合规注记：中国边界含台湾省、藏南地区、南海诸岛、钓鱼岛、港澳，依据官方标准地图口径整理
         （DataV GeoAtlas areas_v3，2026-10-08），审图号待人工核实，见 MAP-COMPLIANCE-NOTES.md */
      boundaries_note: 'China boundary (incl. Taiwan Prov., South China Sea Islands, Diaoyu Islands) per official standard map claims; rebuilt 2026-10-08',
    },
    bbox: cnBbox,
    geometry: cnGeom,
  };

  // India 要素：剔除藏南
  const indiaFeat = geo.features.find(f => f.properties?.ADMIN === 'India');
  if (!indiaFeat) throw new Error('未找到 India 要素');
  console.log('  India 藏南段手术：');
  patchIndia(indiaFeat, cnSrc.geometry, log);

  // 写回：替换 China 要素、删除 Taiwan 独立要素
  const taiwanIdx = geo.features.findIndex(f => ['Taiwan'].includes(f.properties?.ADMIN));
  if (taiwanIdx >= 0) { geo.features.splice(taiwanIdx, 1); log(`  已移除 Taiwan 独立要素（原下标 ${taiwanIdx}）`); }
  const chinaIdx = geo.features.findIndex(f => f.properties?.ADMIN === 'China');
  if (chinaIdx < 0) throw new Error('未找到 China 要素');
  geo.features[chinaIdx] = cnFeat;

  const next = JSON.stringify(geo);
  console.log(`  写入后 data-geo：${geo.features.length} 要素，${next.length} 字节（原 ${oldBytes}）`);
  const outHtml = html.replace(DATA_GEO_RE, `<script id="data-geo" type="application/json">${next}</script>`);
  if (outHtml === html) throw new Error('替换未生效');
  fs.writeFileSync(HTML, outHtml, 'utf8');

  // 写入后立即复检
  {
    const re = JSON.parse(fs.readFileSync(HTML, 'utf8').match(DATA_GEO_RE)[1]);
    console.log('  写入后复检：');
    const results = runAssertions(re, log);
    const hard = results.filter(r => !r.name.endsWith('(软)'));
    const failed = hard.filter(r => !r.pass);
    if (failed.length) throw new Error('写入后复检未过：' + failed.map(r => r.name).join('；'));
  }
  console.log('[fix-china-boundary] 整改完成并通过复检');
}

main().catch(e => { console.error('✗ ' + (e && e.message ? e.message : e)); process.exitCode = 1; });
