#!/usr/bin/env node
/* ==========================================================================
   work/ui-audit-orbit.mjs — 日地视角专项黑盒验收（开发期工具，不进交付链路）
   与 ui-audit.mjs / gui-check.mjs 共用 Playwright 与截图口径，但不改动它们的默认行为。
   只依据 DOM 渲染结果、截图与命中测试判定；__ORBIT_TEST 仅用于记录机位与投影点（报告注明“诊断用”）。

   运行：
     node work/ui-audit-orbit.mjs --target=all|preview|main [--port=8791] [--headed]
                                  [--art=ui-audit-artifacts-orbit-before]
                                  [--out=ui-audit-results-orbit-before.json]
                                  [--only=O-01,O-03]
   产物：work/<art>/cells/<case>/*.png、work/<out>
   ========================================================================== */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

/* --help 先于依赖解析：无 playwright 的干净 clone 也要能看到用法（不因缺依赖报 MODULE_NOT_FOUND） */
if (process.argv.slice(2).some((a) => a === '--help' || a === '-h')) {
  console.log(`用法：node work/ui-audit-orbit.mjs --target=all|preview|main [--port=8791] [--headed]
                                  [--art=ui-audit-artifacts-orbit] [--out=ui-audit-results-orbit.json] [--only=O-01,O-03]
依赖：cd work/gui && npm ci && npx playwright install chromium（仅 GUI 验收，不进 npm start / npm run verify）
产物：work/<art>/cells/<case>/*.png、work/<out>`);
  process.exit(0);
}

const require = createRequire(path.join(ROOT, 'work', 'gui', 'package.json'));
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (err) {
  console.error('[ui-audit-orbit] 缺少 GUI 验收依赖 playwright（' + err.code + '）。请先一次性安装：\n'
    + '  cd work/gui && npm ci && npx playwright install chromium\n'
    + '根 package.json 保持零依赖；该安装不进 npm start / npm run verify。');
  process.exit(2);
}

const argv = process.argv.slice(2);
const fileOpt = (name, def) => {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (!eq) return def;
  const v = eq.slice(name.length + 3).trim();
  return /^[\w.-]+$/.test(v) && !v.includes('..') ? v : def;
};
const opt = (name, def) => {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const has = (name) => argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const TARGET = opt('target', 'all');
const PORT = Number(opt('port', 8791));
const HEADED = has('headed');
const ONLY = (opt('only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const ART = path.join(ROOT, 'work', fileOpt('art', 'ui-audit-artifacts-orbit-before'));
const OUT = path.join(ROOT, 'work', fileOpt('out', 'ui-audit-results-orbit-before.json'));
const PREVIEW_HTML = path.join(ROOT, 'offline-preview', '城市气候风险哨兵-离线预览.html');
const PREVIEW_URL = pathToFileURL(PREVIEW_HTML).href + '?orbit_debug=1';
const BASE = `http://localhost:${PORT}`;
const BASE_DEBUG = BASE + '/?orbit_debug=1';
const LOG_DIR = path.join(ROOT, 'work', 'logs-orbit');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

/* 用例：每个用例独立上下文，环境（视口/主题/语言/来源）+ 交互脚本 */
const CASES = [
  { id: 'O-01', w: 1920, h: 1080, src: 'preview', theme: 'dark', lang: 'zh', act: 'panorama', note: '全景初态（对照用户截图）' },
  { id: 'O-02', w: 1920, h: 1080, src: 'preview', theme: 'dark', lang: 'zh', act: 'earthCard', note: '点选地球出卡片' },
  { id: 'O-03', w: 1920, h: 1080, src: 'preview', theme: 'dark', lang: 'zh', act: 'zoomSun', note: '压太阳连续向内滚轮至极限' },
  { id: 'O-04', w: 1920, h: 1080, src: 'preview', theme: 'dark', lang: 'zh', act: 'playYear', note: '播放一年运行中' },
  { id: 'O-05', w: 390, h: 844, src: 'preview', theme: 'dark', lang: 'zh', act: 'earthCard', note: '窄屏地球卡片停靠' },
  { id: 'O-06', w: 320, h: 568, src: 'preview', theme: 'dark', lang: 'zh', act: 'dwarf', note: '320 极窄屏 + 矮行星层' },
  { id: 'O-07', w: 1280, h: 800, src: 'main', theme: 'light', lang: 'en', act: 'ptexSaturn', note: '浅色 EN 写实贴图 + 土星特写' },
  { id: 'O-08', w: 900, h: 800, src: 'main', theme: 'dark', lang: 'ar', act: 'panorama', note: 'RTL 阿拉伯语全景' },
  { id: 'O-09', w: 1024, h: 768, src: 'main', theme: 'dark', lang: 'zh', act: 'neptune', note: '外行星卡片左右翻转' },
  { id: 'O-10', w: 1280, h: 800, src: 'main', theme: 'dark', lang: 'zh', act: 'keyboard', note: '键盘 Enter / Esc 与焦点' },
  { id: 'O-11', w: 1920, h: 1080, src: 'preview', theme: 'dark', lang: 'zh', act: 'zoomEarth', note: '放大后点地球（复现用户截图组合）' },
];

/* ---------------------------- 服务器 ---------------------------- */
const SERVERS = [];
async function startServer(port) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const fd = fs.openSync(path.join(LOG_DIR, `serve-${port}.log`), 'a');
  const child = spawn(process.execPath, ['serve.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(port), GE_NO_ENV: '1' }, stdio: ['ignore', fd, fd] });
  SERVERS.push(child);
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    try { const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(1200) }); if (r.ok) return; } catch { /* retry */ }
    await sleep(400);
  }
  throw new Error(`serve.mjs ${port} 25s 未就绪`);
}
const stopServers = () => { for (const p of SERVERS) { try { p.kill(); } catch { /* */ } } };

/* ---------------------------- 浏览器 ---------------------------- */
const BG_ARGS = ['--enable-unsafe-swiftshader', '--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage'];
async function launchBrowser() {
  let last;
  for (const a of [{ channel: 'msedge' }, { channel: 'chrome' }, {}]) {
    try { return await chromium.launch({ ...a, headless: !HEADED, args: BG_ARGS }); } catch (e) { last = e; }
  }
  throw last;
}

const issues = [];
function note(level, id, detail, extra) { issues.push({ id, level, detail, at: now(), ...(extra || {}) }); }

/* 舞台像素取色（与 gui-check.stagePixels 同一手法）：截图回页面解码，不引入 PNG 解码依赖。
   返回最大亮斑的包围盒与“纯白过曝”占比，供“太阳是否占屏/过曝”判定 */
async function sunBlob(p, viewW) {
  const box = await p.locator('#stage').boundingBox();
  const clip = { x: box.x, y: box.y, width: Math.max(1, Math.min(box.width, viewW)), height: box.height };
  const png = (await p.screenshot({ clip, animations: 'disabled' })).toString('base64');
  return p.evaluate(async ({ png, box }) => {    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('PNG_DECODE_FAILED')); img.src = 'data:image/png;base64,' + png; });
    const k = 4; // 1/4 降采样足够定位亮斑
    const w = Math.ceil(img.width / k), h = Math.ceil(img.height / k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    const on = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2];
      on[i] = (r > 205 && gg > 185 && b > 135) ? 1 : 0;
    }
    let best = { area: 0 };
    const seen = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      if (!on[i] || seen[i]) continue;
      const st = [i]; seen[i] = 1; let area = 0, l = w, r = 0, t = h, b = 0;
      while (st.length) {
        const q = st.pop(); area++;
        const x = q % w, y = (q - x) / w;
        if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y;
        const nb = [q - 1, q + 1, q - w, q + w];
        for (const n of nb) {
          if (n < 0 || n >= w * h || seen[n] || !on[n]) continue;
          const nx = n % w;
          if (Math.abs(nx - x) > 1) continue;
          seen[n] = 1; st.push(n);
        }
      }
      if (area > best.area) best = { area, l, r, t, b };
    }
    const out = { boxW: Math.round(box.width), boxH: Math.round(box.height), blob: null };
    if (best.area > 0) {
      let white = 0, n = 0;
      for (let y = best.t; y <= best.b; y++) for (let x = best.l; x <= best.r; x++) {
        const i = (y * w + x) * 4; n++;
        if (d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250) white++;
      }
      out.blob = {
        x: Math.round(best.l * k), y: Math.round(best.t * k),
        w: Math.round((best.r - best.l + 1) * k), h: Math.round((best.b - best.t + 1) * k),
        areaPx: best.area * k * k, whiteRatio: +(white / Math.max(1, n)).toFixed(3),
        hRatio: +(((best.b - best.t + 1) * k) / box.height).toFixed(3),
        wRatio: +(((best.r - best.l + 1) * k) / box.width).toFixed(3),
      };
    }
    return out;
  }, { png, box: { width: clip.width, height: clip.height } });
}

/* DOM 度量：舞台/面板/HUD/标签/卡片/太阳信息 */
const measure = (p) => p.evaluate(() => {
  const st = document.getElementById('stage').getBoundingClientRect();
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left - st.left, r: r.right - st.left, t: r.top - st.top, b: r.bottom - st.top, w: r.width, h: r.height }; };
  const shown = (el) => !!el && !el.hidden && el.style.visibility !== 'hidden' && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
  const labels = Array.from(document.querySelectorAll('#orbitLabels .ol-planet')).map((el) => ({ id: el.dataset.planet, shown: shown(el), text: el.textContent.trim(), pressed: el.getAttribute('aria-pressed'), l: rect(el) }));
  const panel = document.querySelector('.panel');
  const panelR = panel && !panel.hidden ? rect(panel) : null;
  /* 面板在右缘停靠时扣除其宽度；窄屏下面板改为底部抽屉（l=0），可视宽度取整个舞台 */
  const docked = panelR && panelR.l > st.width * 0.5 && panelR.w > 100;
  return {
    boot: document.documentElement.dataset.boot, theme: document.documentElement.getAttribute('data-theme'),
    lang: document.documentElement.getAttribute('lang'), orbitUi: document.documentElement.getAttribute('data-orbit-ui'),
    stage: { w: st.width, h: st.height },
    viewW: docked ? panelR.l : st.width,
    panel: panelR,
    hud: rect(document.querySelector('.stage-hud')),
    sunLabel: { text: (document.getElementById('olSun') || {}).textContent || '', shown: shown(document.getElementById('olSun')), l: rect(document.getElementById('olSun')) },
    sunInfo: { text: (document.getElementById('sunInfo') || {}).textContent || '', shown: shown(document.getElementById('sunInfo')), l: rect(document.getElementById('sunInfo')) },
    card: { hidden: document.getElementById('planetCard').hidden, name: (document.getElementById('pcName') || {}).textContent || '', l: rect(document.getElementById('planetCard')) },
    labels,
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});

const snap = (p) => p.evaluate(() => (window.__ORBIT_TEST ? window.__ORBIT_TEST.snapshot() : null));
const overlap = (a, b) => !!a && !!b && a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
const inside = (pt, r) => !!pt && !!r && pt.x >= r.l && pt.x <= r.r && pt.y >= r.t && pt.y <= r.b;
const dotIn = (pt, b) => pt && b && Math.hypot(pt.x - b.x, pt.y - b.y);

async function waitBoot(p, timeout = 30000) {
  await p.waitForFunction(() => document.documentElement.dataset.boot === 'ready', null, { timeout }).catch(() => {});
  await sleep(600);
}
async function setLang(p, lang) {
  if (!lang || lang === 'zh') return;
  const opened = !(await p.locator('#settings').isVisible().catch(() => false));
  if (opened) {
    await p.click('#btnSettings', { timeout: 4000 }).catch(() => {});
    await sleep(400);
  }
  await p.selectOption('#settings #langSelect', lang).catch(() => {});
  await sleep(500);
  if (opened) {
    await p.click('#btnSettings', { timeout: 3000 }).catch(() => {});
    await sleep(300);
  }
}
async function setTheme(p, theme) {
  const cur = await p.evaluate(() => document.documentElement.getAttribute('data-theme'));
  if (cur === theme) return;
  await p.click('#btnSettings', { timeout: 4000 }).catch(() => {});
  await sleep(400);
  await p.click('#tglLight', { timeout: 3000 }).catch(() => {});
  await sleep(600);
  await p.click('#btnSettings', { timeout: 3000 }).catch(() => {});
  await sleep(300);
  const got = await p.evaluate(() => document.documentElement.getAttribute('data-theme'));
  if (got === theme) return;
  /* 兜底：直接写持久化键再重载（系统配色会把刚点过的开关又拉回去） */
  await p.evaluate((t) => localStorage.setItem('earth.light', t === 'light' ? 'on' : 'off'), theme);
  await p.reload({ waitUntil: 'domcontentloaded' });
  await waitBoot(p);
}
async function openOrbit(p) {
  await p.click('#viewEarth', { timeout: 3000 }).catch(() => {});
  await sleep(400);
  await p.click('#viewOrbit', { timeout: 5000 }).catch(() => {});
  const ok = await p.waitForFunction(() => document.documentElement.getAttribute('data-orbit-ui') === 'on', null, { timeout: 12000 }).then(() => true).catch(() => false);
  await sleep(ok ? 1800 : 600);
  await p.mouse.move(2, 2);
  await sleep(500);
  return ok;
}
async function waitTween(p, timeout = 6000) {
  await p.waitForFunction(() => document.documentElement.getAttribute('data-transition') !== 'on', null, { timeout }).catch(() => {});
  await sleep(700);
}
const shotDir = (c) => { const d = path.join(ART, 'cells', c.id); fs.mkdirSync(d, { recursive: true }); return d; };
async function shot(p, c, name) {
  const f = path.join(shotDir(c), `${c.id}-${String(name).replace(/[^\w\u4e00-\u9fa5]+/g, '-')}.png`);
  await p.screenshot({ path: f, animations: 'disabled', timeout: 20000 }).catch((e) => note('P2', 'shot', `${c.id}/${name} 截图失败：${e.message.split('\n')[0]}`));
  return path.relative(ROOT, f).replace(/\\/g, '/');
}

/* 每个用例的核心判定 */
async function evaluateCase(c, p, steps) {
  const m = await measure(p);
  const s = await snap(p);
  const found = { case: c.id, env: `${c.w}×${c.h} ${c.theme} ${c.lang} ${c.src}`, note: c.note, steps, m, s: s && {
    focus: s.focus, sel: s.sel, fade: s.fade, fov: s.fov, cam: s.cam, target: s.target, sunPos: s.sunPos, viewW: s.viewW,
    cardOpen: s.cardOpen,
    earth: s.bodies && s.bodies.earth ? { sx: s.bodies.earth.sx, sy: s.bodies.earth.sy, px: s.bodies.earth.px, dist: s.bodies.earth.dist } : null,
    sunDist: s.cam && s.sunPos ? Math.round(Math.hypot(s.cam.x - s.sunPos.x, s.cam.y - s.sunPos.y, s.cam.z - s.sunPos.z)) : null,
  }, checks: [], shots: [], issues: [] };

  const add = (id, ok, level, detail, extra) => {
    found.checks.push({ id, ok, level, detail, ...(extra || {}) });
    if (!ok) found.issues.push(id + '：' + detail);
  };

  add('boot', m.boot === 'ready', 'P0', `boot=${m.boot}`);
  add('orbit-ui', m.orbitUi === 'on', 'P0', `data-orbit-ui=${m.orbitUi}`);
  add('overflow', m.docOverflow <= 1, 'P1', `文档横向溢出 ${m.docOverflow}px`);

  const vis = m.labels.filter((x) => x.shown);
  const panoramaLike = c.act === 'panorama' || c.act === 'dwarf' || c.act === 'playYear';
  if (panoramaLike) {
    const minLabels = c.w <= 360 ? 4 : 8;
    add('labels-count', vis.length >= minLabels, c.w <= 360 ? 'P3' : 'P2', `可见行星标签 ${vis.length} 个（期望 ≥${minLabels}）`);
  }
  let pair = null;
  for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) if (overlap(vis[i].l, vis[j].l)) pair = vis[i].id + '×' + vis[j].id;
  add('label-overlap', !pair, 'P2', pair ? `标签重叠 ${pair}` : '标签两两不重叠', { pair });

  const outOfView = vis.filter((x) => x.l && (x.l.l < 0 || x.l.r > m.viewW + 1 || x.l.t < 0 || x.l.b > m.stage.h + 1)).map((x) => x.id);
  add('label-in-view', outOfView.length === 0, 'P2', outOfView.length ? `标签越出可视区：${outOfView.join(',')}` : '标签均在可视区内', { outOfView });

  const hudHit = vis.filter((x) => x.l && overlap(x.l, m.hud)).map((x) => x.id);
  add('label-hud', hudHit.length === 0, 'P2', hudHit.length ? `行星标签被 HUD 遮挡：${hudHit.join(',')}` : '行星标签未被 HUD 遮挡', { hudHit });
  const hudRatio = m.stage.h ? m.hud.h / m.stage.h : 0;
  add('hud-ratio', hudRatio <= 0.35, 'P3', `HUD 占舞台高度 ${Math.round(hudRatio * 100)}%`, { hudRatio });

  if (m.sunLabel.shown && m.sunLabel.l) {
    const okL = m.sunLabel.l.t >= 0 && m.sunLabel.l.b <= m.stage.h && m.sunLabel.l.l >= 0 && m.sunLabel.l.r <= m.viewW;
    add('sun-label', okL, 'P2', okL ? '太阳标签在可视区内' : '太阳标签出画');
    const hudHit = overlap(m.sunLabel.l, m.hud);
    add('sun-label-hud', !hudHit, 'P2', hudHit ? '太阳标签被 HUD 按钮遮挡' : '太阳标签未被 HUD 遮挡');
  }

  if (!m.card.hidden) {
    const sel = s && s.sel ? s.bodies[s.sel] : null;
    const label = m.labels.find((x) => x.id === (s && s.sel));
    const selPt = sel && sel.sx != null ? { x: sel.sx, y: sel.sy } : null;
    add('planet-projection', !!selPt, 'P1', selPt ? `选中行星投影 (${Math.round(selPt.x)}, ${Math.round(selPt.y)})` : `选中行星 ${s && s.sel} 无屏幕投影（在相机背后或已出画），卡片只能停在默认 (0,0)`);
    add('card-in-view', m.card.l.l >= 0 && m.card.l.r <= m.viewW + 1 && m.card.l.t >= 0 && m.card.l.b <= m.stage.h + 1, 'P1',
      m.card.l.r <= m.viewW + 1 ? `卡片落在可视区内 ${JSON.stringify({ l: Math.round(m.card.l.l), t: Math.round(m.card.l.t), r: Math.round(m.card.l.r), b: Math.round(m.card.l.b) })}` : `卡片越出可视区：${JSON.stringify(m.card.l)} / viewW=${Math.round(m.viewW)}`);
    add('card-hud', !overlap(m.card.l, m.hud), 'P2', overlap(m.card.l, m.hud) ? '卡片压住 HUD（顶栏按钮被覆盖）' : '卡片未压 HUD');
    add('card-panel', !overlap(m.card.l, m.panel), 'P1', overlap(m.card.l, m.panel) ? '卡片压住右侧面板' : '卡片未压右侧面板');
    /* 窄屏卡片是底部浮层（vw<640 的既有停靠规则），允许覆盖球体；桌面端要求卡片不压本体 */
    const markerIn = inside(selPt, m.card.l);
    if (m.viewW >= 640) {
      add('card-planet', !markerIn, 'P1', markerIn ? `卡片覆盖选中行星投影点（${s && s.sel}）` : (selPt ? '卡片未覆盖行星投影点' : '无投影点可判（见 planet-projection）'), { selPt, card: m.card.l });
    } else {
      add('card-planet', true, 'P3', '窄屏卡片为底部浮层，允许覆盖球体（观测项）', { markerIn, selPt });
    }
    if (label && label.shown) {
      add('card-label', !overlap(m.card.l, label.l), 'P2', overlap(m.card.l, label.l) ? '卡片压住选中行星标签' : '卡片未压选中行星标签');
      const gap = selPt ? Math.hypot(Math.max(label.l.l - selPt.x, selPt.x - label.l.r, 0), Math.max(label.l.t - selPt.y, selPt.y - label.l.b, 0)) : null;
      add('label-gap', gap === null || gap <= 90, 'P3', `标签到投影点间隙 ${gap === null ? 'n/a' : Math.round(gap)}px`);
    }
  }

  /* 太阳占屏/过曝（像素实测） */
  if (c.act === 'panorama' || c.act === 'zoomSun' || c.act === 'zoomEarth' || c.act === 'earthCard') {
    const blob = await sunBlob(p, m.viewW);
    found.sun = blob;
    if (blob.blob) {
      add('sun-ratio', blob.blob.hRatio <= 0.6 && blob.blob.wRatio <= 0.9, 'P2',
        `太阳亮斑占舞台 ${Math.round(blob.blob.wRatio * 100)}% 宽 × ${Math.round(blob.blob.hRatio * 100)}% 高`);
      add('sun-white', blob.blob.whiteRatio <= 0.35, 'P2', `日面纯白（无细节）占比 ${Math.round(blob.blob.whiteRatio * 100)}%`, blob.blob);
    } else {
      /* 小视口下日面只有几像素，亮度阈值法不可靠：记为观测项而不是失败 */
      add('sun-ratio', m.stage.w < 1200, m.stage.w < 1200 ? 'P3' : 'P2', m.stage.w < 1200 ? '小视口下未检出太阳亮斑（观测项）' : '未检出太阳亮斑（可能被遮挡或已移出画面）');
    }
  }

  /* 环境一致性 */
  if (c.theme) add('theme', m.theme === c.theme, 'P3', `主题 ${m.theme} ≠ ${c.theme}`);
  if (c.lang) add('lang', m.lang === c.lang, 'P3', `语言 ${m.lang} ≠ ${c.lang}`);
  return found;
}

/* ---------------------------- 主流程 ---------------------------- */
async function runCase(browser, c) {
  const s = c.src === 'preview' ? PREVIEW_URL : BASE_DEBUG;
  const ctx = await browser.newContext({
    viewport: { width: c.w, height: c.h }, deviceScaleFactor: 1, locale: c.lang === 'ar' ? 'ar' : 'zh-CN',
    colorScheme: c.theme === 'light' ? 'light' : 'dark', acceptDownloads: true,
    hasTouch: c.w <= 900, isMobile: c.w <= 900,
  });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push('pageerror: ' + e.message.split('\n')[0]));
  p.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 160)); });
  p.on('requestfailed', (r) => { if (r.url().startsWith('file:') || r.url().includes(`localhost:${PORT}`)) errs.push('fail: ' + r.url().slice(0, 120)); });

  let found;
  try {
    await p.goto(s, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitBoot(p);
    await setTheme(p, c.theme);
    await setLang(p, c.lang);
    const ok = await openOrbit(p);
    if (!ok) { note('P0', c.id, '日地视角未进入'); return { case: c.id, fatal: 'orbit-not-ready' }; }

    const steps = [];
    if (c.act === 'panorama') {
      await shot(p, c, 'panorama');
      steps.push('全景');
    } else if (c.act === 'earthCard') {
      await p.click('#olEarth', { timeout: 5000 }).catch(() => note('P2', c.id, '点选地球标签失败'));
      await waitTween(p);
      await shot(p, c, 'earth-card');
      steps.push('点选地球 → 卡片');
    } else if (c.act === 'zoomSun') {
      const sun = await p.evaluate(() => {
        const s = window.__ORBIT_TEST.snapshot(); const cam = window.__earthBoot.camera; const st = document.getElementById('stage');
        const v = cam.position.clone().set(s.sunPos.x, s.sunPos.y, s.sunPos.z).project(cam);
        return { x: (v.x + 1) / 2 * st.clientWidth, y: (1 - v.y) / 2 * st.clientHeight };
      });
      const box = await p.locator('#stage').boundingBox();
      await p.mouse.move(box.x + sun.x, box.y + sun.y);
      for (let i = 0; i < 10; i++) { await p.mouse.wheel(0, -120); await sleep(120); }
      await sleep(900);
      await shot(p, c, 'zoom-sun');
      steps.push('指针压太阳滚轮向内 ×10');
    } else if (c.act === 'zoomEarth') {
      const box = await p.locator('#stage').boundingBox();
      await p.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5);
      for (let i = 0; i < 7; i++) { await p.mouse.wheel(0, -120); await sleep(120); }
      await sleep(700);
      await p.click('#olEarth', { timeout: 5000 }).catch(() => note('P2', c.id, '放大后点地球失败'));
      await waitTween(p);
      await shot(p, c, 'zoom-earth-card');
      steps.push('滚轮放大 ×7 → 点选地球');
    } else if (c.act === 'playYear') {
      await p.click('#btnYear', { timeout: 4000 }).catch(() => note('P2', c.id, '播放一年不可点'));
      await sleep(1200);
      await shot(p, c, 'play-year-a');
      await sleep(1500);
      await shot(p, c, 'play-year-b');
      await p.click('#btnYear', { timeout: 4000 }).catch(() => {});
      steps.push('播放一年 → 两次取样 → 暂停');
    } else if (c.act === 'dwarf') {
      await p.click('#btnDwarf', { timeout: 4000 }).catch(() => note('P3', c.id, '矮行星按钮不可点'));
      await sleep(800);
      await shot(p, c, 'dwarf');
      steps.push('矮行星层开');
    } else if (c.act === 'ptexSaturn') {
      await p.click('#btnSettings', { timeout: 4000 }).catch(() => {});
      await sleep(300);
      await p.click('#tglPtex', { timeout: 3000 }).catch(() => note('P3', c.id, '写实贴图开关不可点'));
      await sleep(500);
      await p.click('#btnSettings', { timeout: 3000 }).catch(() => {});
      await sleep(300);
      await p.click('#olSaturn', { timeout: 5000 }).catch(() => note('P2', c.id, '点选土星失败'));
      await waitTween(p, 9000);
      await shot(p, c, 'saturn-ptex');
      steps.push('开写实贴图 → 土星特写');
    } else if (c.act === 'neptune') {
      await p.click('#olNeptune', { timeout: 5000 }).catch(() => note('P2', c.id, '点选海王星失败'));
      await waitTween(p, 9000);
      await shot(p, c, 'neptune-card');
      steps.push('点选海王星');
    } else if (c.act === 'keyboard') {
      await p.click('#olEarth', { timeout: 5000 }).catch(() => {});
      await waitTween(p);
      await p.keyboard.press('Escape');
      await sleep(500);
      await shot(p, c, 'kbd-esc');
      const cardHidden = await p.evaluate(() => document.getElementById('planetCard').hidden);
      foundKbd = cardHidden;
      await p.evaluate(() => document.getElementById('olEarth').focus());
      await p.keyboard.press('Enter');
      await sleep(300);
      await shot(p, c, 'kbd-enter');
      steps.push('Esc 关闭 → 焦点回标签 → Enter 重开');
    }

    found = await evaluateCase(c, p, steps);
    found.shots = fs.readdirSync(shotDir(c)).filter((f) => f.endsWith('.png')).map((f) => path.join('work', path.basename(ART), 'cells', c.id, f).replace(/\\/g, '/'));
    if (errs.length) { found.checks.push({ id: 'console', ok: false, level: 'P1', detail: errs.slice(0, 3).join('；') }); found.issues.push('console：' + errs.slice(0, 3).join('；')); }
    else found.checks.push({ id: 'console', ok: true, level: 'P3', detail: '无 console error / pageerror / 本机请求失败' });
    if (c.act === 'keyboard' && foundKbd !== true) { found.checks.push({ id: 'kbd-esc', ok: false, level: 'P2', detail: 'Esc 未关闭卡片' }); found.issues.push('Esc 未关闭卡片'); }
  } catch (e) {
    found = { case: c.id, fatal: e.message.split('\n')[0], checks: [], issues: ['异常：' + e.message.split('\n')[0]] };
    note('P1', c.id, '例程异常：' + e.message.split('\n')[0]);
  } finally {
    await ctx.close().catch(() => {});
  }
  return found;
}

let foundKbd = null;

async function main() {
  if (!['all', 'preview', 'main'].includes(TARGET)) throw new Error('--target 只能是 all|preview|main');
  fs.mkdirSync(ART, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  if (TARGET !== 'preview') await startServer(PORT);
  const browser = await launchBrowser();
  console.log(`  browser: ${browser.version()} ；产物 ${path.relative(ROOT, ART)}`);

  const list = CASES.filter((c) => (TARGET === 'all' || c.src === TARGET) && (!ONLY.length || ONLY.includes(c.id)));
  const results = { startedAt: now(), env: { browser: browser.version(), playwright: PWVER, target: TARGET, art: path.relative(ROOT, ART) }, cases: [] };
  for (const c of list) {
    const r = await runCase(browser, c);
    const fail = (r.checks || []).filter((x) => !x.ok && x.level !== 'P3').length;
    r.status = r.fatal ? 'fail' : fail ? 'fail' : (r.checks || []).some((x) => !x.ok) ? 'warn' : 'pass';
    r.failCount = fail;
    results.cases.push(r);
    console.log(`  ${c.id} ${r.status.toUpperCase()} ${c.note}${fail ? `（${fail} 项未过）` : ''}`);
  }
  await browser.close().catch(() => {});
  stopServers();

  const all = results.cases.flatMap((c) => c.checks || []);
  results.summary = {
    cases: results.cases.length, pass: results.cases.filter((c) => c.status === 'pass').length,
    warn: results.cases.filter((c) => c.status === 'warn').length, fail: results.cases.filter((c) => c.status === 'fail').length,
    checks: all.length, failed: all.filter((x) => !x.ok).length,
    shots: results.cases.reduce((n, c) => n + (c.shots || []).length, 0), finishedAt: now(),
  };
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));

  const lines = ['# 日地视角专项原始数据', '', `- 运行：${results.startedAt} → ${results.summary.finishedAt}`, `- 浏览器：${results.env.browser}（Playwright ${PWVER}）`, `- 统计：${results.summary.pass} pass / ${results.summary.warn} warn / ${results.summary.fail} fail（${results.summary.cases} 个用例，${results.summary.checks} 项判据）`, '', '| 用例 | 环境 | 场景 | 结果 | 判定 | 截图 |', '|---|---|---|---|---|---|'];
  for (const c of results.cases) {
    const bad = (c.checks || []).filter((x) => !x.ok).map((x) => `${x.id}:${x.detail}`).join('；');
    const snap = c.s ? `cam→sun ${c.s.sunDist}；fov ${c.s.fov}` : '-';
    lines.push(`| ${c.case} | ${c.env} | ${c.note} | ${c.status} | ${bad || '全部通过'} | ${(c.shots || []).length} |`);
  }
  lines.push('', '## 机位与太阳亮斑', '', '| 用例 | 相机到太阳 | 太阳亮斑（宽×高占比 / 纯白占比） |', '|---|---|---|');
  for (const c of results.cases) {
    const b = c.sun && c.sun.blob;
    lines.push(`| ${c.case} | ${c.s ? c.s.sunDist : '-'} | ${b ? `${Math.round(b.wRatio * 100)}% × ${Math.round(b.hRatio * 100)}% / ${Math.round(b.whiteRatio * 100)}%` : '-'} |`);
  }
  fs.writeFileSync(path.join(ROOT, 'work', fileOpt('report', 'ui-audit-orbit-data.md')), lines.join('\n'), 'utf8');
  console.log(`\ndone: ${results.summary.pass} pass / ${results.summary.warn} warn / ${results.summary.fail} fail`);
  console.log(`results: ${path.relative(ROOT, OUT)}`);
}

const PWVER = require('playwright/package.json').version;
main().catch(async (e) => { console.error(e.stack || e); stopServers(); process.exit(1); });
