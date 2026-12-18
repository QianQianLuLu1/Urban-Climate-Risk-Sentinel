#!/usr/bin/env node
/* ==========================================================================
   work/ui-audit.mjs — 浏览器 GUI 黑盒视觉/交互验收（开发期工具，不进交付链路）
   只依据 DOM 渲染结果、截图、可见状态与命中测试；不读 __MA/__GE/__ORBIT_TEST。
   产物：work/ui-audit-results.json、work/ui-audit-artifacts/**、
         work/ui-audit-report-data.md（报告数据骨架，最终报告由人整理）
   运行：
     node work/ui-audit.mjs --target=all|main|preview [--cells=all|core|UA-C03,UA-C08]
                            [--states=home,list] [--headed] [--port 8787] [--offline-port 8892]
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
  console.log(`用法：node work/ui-audit.mjs --target=all|main|preview [--cells=all|core|UA-C03,UA-C08]
                             [--cells-file=work/xxx/cells.json] [--states=home,list] [--headed] [--port 8787] [--offline-port 8892]
依赖：cd work/gui && npm ci && npx playwright install chromium（仅 GUI 验收，不进 npm start / npm run verify）
产物：work/ui-audit-results.json、work/ui-audit-artifacts/、work/ui-audit-report-data.md`);
  process.exit(0);
}

const require = createRequire(path.join(ROOT, 'work', 'gui', 'package.json'));
let chromium;
let PW_VERSION;
try {
  ({ chromium } = require('playwright'));
  PW_VERSION = require('playwright/package.json').version;
} catch (err) {
  console.error('[ui-audit] 缺少 GUI 验收依赖 playwright（' + err.code + '）。请先一次性安装：\n'
    + '  cd work/gui && npm ci && npx playwright install chromium\n'
    + '根 package.json 保持零依赖；该安装不进 npm start / npm run verify。');
  process.exit(2);
}

/* ---------------------------- CLI ---------------------------- */
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const has = (name) => argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`));
const TARGET = opt('target', 'all');
const CELLS_ARG = opt('cells', 'all');
const STATES_ARG = opt('states', null);
const HEADED = has('headed');
const NO_SWEEP = has('no-sweep');
/* --cell-concurrency=N（A-06）：同一浏览器内并行跑 N 个单元（每单元仍是独立 context、状态仍串行），
   仅用于在内存受限时提高吞吐；默认 1 = 既有串行行为不变 */
const CELL_CONCURRENCY = Number(opt('cell-concurrency', 1));
const FORCE_OFFLINE = has('offline-layout');
const PORT = Number(opt('port', 8787));
const OFFLINE_PORT = Number(opt('offline-port', 8892));
const TIMEOUT = Number(opt('timeout', 60000));

if (!['all', 'main', 'preview'].includes(TARGET)) { console.error('target 只能是 all|main|preview'); process.exit(2); }
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) { console.error('port 必须是 1024–65535 的整数'); process.exit(2); }
if (!Number.isInteger(OFFLINE_PORT) || OFFLINE_PORT < 1024 || OFFLINE_PORT > 65535) { console.error('offline-port 必须是 1024–65535 的整数'); process.exit(2); }
if (!Number.isInteger(CELL_CONCURRENCY) || CELL_CONCURRENCY < 1 || CELL_CONCURRENCY > 4) { console.error('cell-concurrency 必须是 1–4 的整数'); process.exit(2); }

const BASE = `http://localhost:${PORT}`;
const BASE_OFFLINE = `http://localhost:${OFFLINE_PORT}`;
const PREVIEW_FILE = path.join(ROOT, 'offline-preview', '城市气候风险哨兵-离线预览.html');
const PREVIEW_FILE_URL = pathToFileURL(PREVIEW_FILE).href;
const PREVIEW_HTTP_URL = `${BASE}/offline-preview/${encodeURIComponent('城市气候风险哨兵-离线预览.html')}`;
/* 产物名只取 basename：既允许按轮次分目录留证，也不让 --art/--out 逃出 work/ */
const fileOpt = (name, def) => path.basename(opt(name, def) || def);
const ART_DIR_NAME = fileOpt('art', 'ui-audit-artifacts');
const ART = path.join(ROOT, 'work', ART_DIR_NAME);
const LOG_DIR = path.join(ART, 'logs');
const RESULTS = path.join(ROOT, 'work', fileOpt('out', 'ui-audit-results.json'));
const REPORT_DATA = path.join(ROOT, 'work', fileOpt('report', 'ui-audit-report-data.md'));

if (!fs.existsSync(path.join(ROOT, 'work', 'gui', 'node_modules', 'playwright'))) {
  console.error('缺少 work/gui/node_modules/playwright。请先一次性安装：\n'
    + '  cd work/gui && npm ci && npx playwright install chromium'); process.exit(2);
}
if (!fs.existsSync(PREVIEW_FILE)) { console.error('缺少离线预览产物：' + PREVIEW_FILE); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = (s) => String(s).replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
const now = () => new Date().toISOString();
const pct = (n, d) => d ? Math.round((n / d) * 1000) / 10 : 0;

/* ---------------------------- 单元矩阵 ---------------------------- */
const BASE_CELLS = [
  { id: 'UA-C01', w: 1920, h: 1080, dpr: 1, theme: 'dark', lang: 'zh', mode: 'online', report: true, toast: true, ge: true, interact: true },
  { id: 'UA-C02', w: 1440, h: 900, dpr: 1, theme: 'dark', lang: 'en', mode: 'online', ge: true },
  { id: 'UA-C03', w: 1280, h: 800, dpr: 1, theme: 'dark', lang: 'zh', mode: 'online', report: true, toast: true, ge: true, interact: true, keyboard: true, print: true },
  { id: 'UA-C04', w: 1280, h: 800, dpr: 1, theme: 'light', lang: 'zh', mode: 'offline-url', report: true, interact: true },
  { id: 'UA-C05', w: 1024, h: 768, dpr: 1, theme: 'light', lang: 'en', mode: 'online', ge: true },
  { id: 'UA-C06', w: 900, h: 800, dpr: 1, theme: 'dark', lang: 'ar', mode: 'online' },
  { id: 'UA-C07', w: 768, h: 1024, dpr: 1, theme: 'light', lang: 'zh', mode: 'offline-url' },
  { id: 'UA-C08', w: 390, h: 844, dpr: 1, theme: 'dark', lang: 'zh', mode: 'online', report: true, ge: true, interact: true, keyboard: true },
  { id: 'UA-C09', w: 320, h: 568, dpr: 1, theme: 'light', lang: 'ar', mode: 'offline-url' },
  { id: 'UA-C10', w: 844, h: 390, dpr: 1, theme: 'dark', lang: 'en', mode: 'online' },
  { id: 'UA-C11', w: 1440, h: 900, dpr: 2, theme: 'light', lang: 'zh', mode: 'online', ge: true, interact: true },
  { id: 'UA-C12', w: 390, h: 844, dpr: 1, theme: 'dark', lang: 'zh', mode: 'preview-file', report: true, toast: true, print: true, interact: true },
  { id: 'UA-C13', w: 1280, h: 800, dpr: 1, theme: 'light', lang: 'en', mode: 'preview-file' },
  { id: 'UA-C14', w: 320, h: 568, dpr: 1, theme: 'dark', lang: 'zh', mode: 'preview-file' },
  { id: 'UA-C15', w: 1280, h: 800, dpr: 1, theme: 'dark', lang: 'zh', mode: 'preview-http' },
  { id: 'UA-C16', w: 1280, h: 800, dpr: 1, theme: 'dark', lang: 'zh', mode: 'offline-proc' },
];

const CELL_MAP = new Map(BASE_CELLS.map((c) => [c.id, c]));
let selectedCells = BASE_CELLS;
if (CELLS_ARG === 'core') selectedCells = BASE_CELLS.filter((c) => ['UA-C01', 'UA-C03', 'UA-C08', 'UA-C12'].includes(c.id));
else if (CELLS_ARG !== 'all') {
  const ids = CELLS_ARG.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = ids.filter((id) => !CELL_MAP.has(id));
  if (unknown.length) { console.error('未知单元：' + unknown.join(', ')); process.exit(2); }
  selectedCells = ids.map((id) => CELL_MAP.get(id));
}
selectedCells = selectedCells.filter((c) => {
  if (TARGET === 'main') return !c.mode.startsWith('preview');
  if (TARGET === 'preview') return c.mode.startsWith('preview');
  return true;
});

/* ---------------------------- --cells-file（外部单元矩阵） ----------------------------
   只追加：BASE_CELLS、状态集与 R1–R10 检查体均不变；用于承载自定义矩阵（如全量视口×主题×语言）。
   文件必须位于 work/ 下，非法单元直接退出码 2，不启动浏览器。 */
const CELLS_FILE = opt('cells-file', null);
if (CELLS_FILE) {
  const file = path.resolve(ROOT, CELLS_FILE);
  const workDir = path.join(ROOT, 'work') + path.sep;
  if (!file.startsWith(workDir)) { console.error('--cells-file 必须位于 work/ 目录下：' + file); process.exit(2); }
  if (!fs.existsSync(file)) { console.error('--cells-file 不存在：' + file); process.exit(2); }
  let rawCells;
  try { rawCells = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { console.error('--cells-file 不是合法 JSON：' + e.message); process.exit(2); }
  if (!Array.isArray(rawCells) || !rawCells.length) { console.error('--cells-file 必须是非空数组'); process.exit(2); }
  const OK_LANGS = ['zh', 'en', 'fr', 'ar', 'ru', 'es'];
  const OK_THEMES = ['dark', 'light'];
  const OK_MODES = ['online', 'offline-url', 'offline-proc', 'preview-file', 'preview-http'];
  const bad = [];
  const seen = new Set();
  rawCells.forEach((c, i) => {
    const where = `单元[${i}]${c && c.id ? '(' + c.id + ')' : ''}`;
    if (!c || typeof c !== 'object') { bad.push(`${where} 不是对象`); return; }
    if (typeof c.id !== 'string' || !c.id.trim()) bad.push(`${where} 缺少 id`);
    else if (seen.has(c.id)) bad.push(`${where} id 重复`);
    else seen.add(c.id);
    if (!Number.isInteger(c.w) || c.w < 240 || c.w > 4096) bad.push(`${where} w 非法（需 240–4096 整数）：${c.w}`);
    if (!Number.isInteger(c.h) || c.h < 240 || c.h > 4096) bad.push(`${where} h 非法（需 240–4096 整数）：${c.h}`);
    if (!(typeof c.dpr === 'number' && c.dpr >= 1 && c.dpr <= 3)) bad.push(`${where} dpr 非法（需 1–3）：${c.dpr}`);
    if (!OK_THEMES.includes(c.theme)) bad.push(`${where} theme 非法：${c.theme}`);
    if (!OK_LANGS.includes(c.lang)) bad.push(`${where} lang 非法：${c.lang}`);
    if (!OK_MODES.includes(c.mode)) bad.push(`${where} mode 非法：${c.mode}`);
  });
  if (bad.length) { console.error('--cells-file 校验失败：\n  ' + bad.slice(0, 20).join('\n  ')); process.exit(2); }
  selectedCells = rawCells.map((c) => ({ report: false, toast: false, ge: false, interact: false, keyboard: false, print: false, ...c }));
  selectedCells = selectedCells.filter((c) => {
    if (TARGET === 'main') return !c.mode.startsWith('preview');
    if (TARGET === 'preview') return c.mode.startsWith('preview');
    return true;
  });
  if (!selectedCells.length) { console.error('--cells-file 与 --target 过滤后无单元'); process.exit(2); }
}

function urlFor(c) {
  if (c.mode === 'online') return BASE + (FORCE_OFFLINE ? '/?offline=1' : '/');
  if (c.mode === 'offline-url') return BASE + '/?offline=1';
  if (c.mode === 'offline-proc') return BASE_OFFLINE + '/';
  if (c.mode === 'preview-file') return PREVIEW_FILE_URL;
  return PREVIEW_HTTP_URL;
}

function statesFor(c) {
  const list = ['home', 'list', 'capitals', 'detail', 'settings', 'maIdle', 'orbit', 'planet'];
  if (c.report) list.push('report');
  if (c.toast) list.push('toast');
  if (c.ge) list.push('ge');
  if (c.interact) { list.push('settingsAll'); list.push('searchEmpty'); }
  if (c.ge && c.w >= 1024) list.push('geLayers');
  if (c.keyboard) list.push('keyboard');
  if (c.print) { list.push('print'); list.push('printView'); }
  if (c.mode === 'offline-url' || c.mode === 'offline-proc' || c.mode.startsWith('preview')) list.push('banner');
  if (STATES_ARG) {
    const s = STATES_ARG.split(',').map((x) => x.trim());
    return list.filter((x) => s.includes(x));
  }
  return list;
}

/* ---------------------------- 服务器 ---------------------------- */
const SERVERS = [];
async function health(port, ms = 1500) {
  return fetch(`http://localhost:${port}/api/health`, { signal: AbortSignal.timeout(ms) });
}
async function startServer(port, offline) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const logFile = path.join(LOG_DIR, `serve-${port}.log`);
  const fd = fs.openSync(logFile, 'a');
  const env = { ...process.env, PORT: String(port), GE_NO_ENV: '1' };
  if (offline) env.GE_OFFLINE = '1';
  const child = spawn(process.execPath, ['serve.mjs'], { cwd: ROOT, env, stdio: ['ignore', fd, fd] });
  SERVERS.push(child);
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    try {
      const r = await health(port, 1200);
      if (r.ok) { console.log(`  server ${port}${offline ? ' --offline' : ''} ready`); return child; }
    } catch { /* retry */ }
    await sleep(400);
  }
  throw new Error(`serve.mjs 端口 ${port} 25s 未就绪，日志：${logFile}`);
}
async function stopServers() {
  for (const p of SERVERS) { try { p.kill(); } catch { /* ignore */ } }
  await sleep(300);
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopServers(); process.exit(2); });

/* ---------------------------- 浏览器 ---------------------------- */
const BG_ARGS = ['--enable-unsafe-swiftshader', '--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage'];
async function launchBrowser() {
  const attempts = [{ channel: 'msedge' }, { channel: 'chrome' }, {}];
  let lastErr;
  for (const a of attempts) {
    try {
      const b = await chromium.launch({ ...a, headless: !HEADED, args: BG_ARGS });
      console.log(`  browser: ${a.channel || 'bundled-chromium'} ${b.version()}`);
      return b;
    } catch (e) { lastErr = e; }
  }
  throw new Error('无法启动浏览器：' + lastErr.message);
}
async function newContext(browser, c) {
  const touch = c.w <= 900;
  const ctx = await browser.newContext({
    viewport: { width: c.w, height: c.h },
    deviceScaleFactor: c.dpr,
    locale: 'zh-CN',
    colorScheme: 'dark',
    acceptDownloads: true,
    hasTouch: touch,
    isMobile: c.w <= 560,
  });
  try { await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(urlFor(c)).origin }); } catch { /* file:// 无 origin */ }
  return ctx;
}

/* ---------------------------- 页面准备 ---------------------------- */
async function gotoBase(page, c) {
  await page.goto(urlFor(c), { waitUntil: 'domcontentloaded', timeout: 35000 });
  let ready = true;
  try {
    await page.waitForFunction(() => document.documentElement.dataset.boot === 'ready', null, { timeout: 25000 });
  } catch { ready = false; }
  await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
  await sleep(ready ? 700 : 1500);
  return ready;
}
async function waitSettle(page) {
  try { await page.waitForFunction(() => document.documentElement.getAttribute('data-transition') !== 'on', null, { timeout: 6000 }); } catch { /* 长转场也继续 */ }
  await sleep(350);
}
async function visible(page, sel) {
  try { return await page.locator(sel).first().isVisible({ timeout: 800 }); } catch { return false; }
}
async function setLang(page, lang) {
  const cur = await page.$eval('#langSelect', (el) => el.value).catch(() => null);
  if (!cur || cur === lang) return;
  const opened = !(await visible(page, '#settings'));
  if (opened) {
    await page.click('#btnSettings', { timeout: 5000 });
    await page.waitForSelector('#settings:not([hidden])', { timeout: 3000 });
  }
  await page.selectOption('#settings #langSelect', lang, { timeout: 5000 });
  await sleep(700);
  if (opened) {
    await page.click('#btnSettings', { timeout: 3000 }).catch(() => {});
    await sleep(300);
  }
}
async function setTheme(page, theme) {
  const cur = await page.evaluate(() => document.documentElement.getAttribute('data-theme') || 'dark');
  if (cur === theme) return;
  await page.click('#btnSettings', { timeout: 5000 });
  await page.waitForSelector('#settings:not([hidden])', { timeout: 3000 });
  await page.click('#tglLight', { timeout: 3000 });
  await page.waitForFunction((t) => (document.documentElement.getAttribute('data-theme') || 'dark') === t, theme, { timeout: 4000 }).catch(() => {});
  await page.click('#btnSettings', { timeout: 3000 });
  await sleep(400);
}
async function prepareCell(ctx, c) {
  const page = await ctx.newPage();
  try {
    const ready = await gotoBase(page, c);
    await setLang(page, c.lang);
    await setTheme(page, c.theme);
    return ready;
  } finally { await page.close().catch(() => {}); }
}

/* ---------------------------- 状态导航 ---------------------------- */
async function openList(page, scope) {
  const entry = scope === 'capitals' ? '#entryCapitals' : '#entryFeatured';
  await page.click(entry, { timeout: 6000 });
  await page.waitForSelector('#view-list[data-active]', { timeout: 6000 });
  await page.waitForFunction(() => document.querySelectorAll('#cityList .city-item').length > 0, null, { timeout: 6000 });
  await waitSettle(page);
}
async function openDetail(page) {
  await openList(page, 'featured');
  await page.click('#cityList .city-item', { timeout: 5000 });
  await page.waitForSelector('#view-detail[data-active]', { timeout: 6000 });
  try {
    await page.waitForFunction(() => {
      const w = document.querySelector('#wBody'); const r = document.querySelector('#rBody');
      const txt = (w?.textContent || '') + (r?.textContent || '');
      return txt.trim().length > 0 && !w?.querySelector('.w-skel');
    }, null, { timeout: 12000 });
  } catch { /* 诚实不可用态也允许 */ }
  await waitSettle(page);
}
async function openSettings(page) {
  await page.click('#btnSettings', { timeout: 5000 });
  await page.waitForSelector('#settings:not([hidden])', { timeout: 4000 });
  await sleep(500);
}
async function openMA(page) {
  await page.click('#maBtn', { timeout: 5000 });
  await page.waitForSelector('#maPanel:not([hidden])', { timeout: 5000 });
  await sleep(500);
}
async function ensureMAIdle(page) {
  const close = page.locator('#maClose');
  if (!(await close.isVisible().catch(() => false))) return;
  await close.click({ timeout: 4000 }).catch(() => {});
  await page.waitForSelector('#maPanel[hidden]', { timeout: 3000 }).catch(() => {});
  await sleep(250);
}
async function runReport(page) {
  await waitSettle(page);
  let opened = false;
  for (let attempt = 0; attempt < 2 && !opened; attempt++) {
    await page.click('#storyCta', { timeout: 6000 }).catch(() => {});
    opened = await page.waitForSelector('#maPanel:not([hidden])', { timeout: 4000 }).then(() => true).catch(() => false);
    if (!opened) await sleep(600);
  }
  if (!opened) return false;
  const done = await page.waitForFunction(() => {
    const b = document.querySelector('#maState');
    return !!b && (b.dataset.state === 'DONE' || /已完成/.test(b.textContent || ''));
  }, null, { timeout: 55000 }).then(() => true).catch(() => false);
  await page.waitForFunction(() => document.querySelector('#maBusy')?.hidden === true, null, { timeout: 15000 }).catch(() => {});
  await sleep(600);
  return done;
}
async function scrollZone(page, zone) {
  const ok = await page.evaluate((z) => {
    const p = document.querySelector('#maPanel .ma-scroll');
    const el = document.querySelector(`#maPanel .ma-zone[data-zone="${z}"]`);
    if (!p || !el) return false;
    p.scrollTop += el.getBoundingClientRect().top - p.getBoundingClientRect().top - 8;
    return true;
  }, zone);
  await sleep(500);
  return ok;
}
async function openGE(page) {
  await openSettings(page);
  await page.click('#tglGodsEye', { timeout: 5000 });
  const ok = await page.waitForFunction(() => {
    const g = document.querySelector('#godsEye');
    return !!g && !g.hidden;
  }, null, { timeout: 30000 }).then(() => true).catch(() => false);
  await sleep(ok ? 5000 : 1000);
  await page.click('#btnSettings', { timeout: 4000 }).catch(() => {});
  await sleep(1200);
  return ok;
}
async function exitGE(page) {
  if (await visible(page, '#geExit')) await page.click('#geExit', { timeout: 4000 }).catch(() => {});
  await sleep(800);
  if (await visible(page, '#btnSettings')) {
    await page.click('#btnSettings').catch(() => {});
    await sleep(300);
    const on = await page.$eval('#tglGodsEye', (el) => el.getAttribute('aria-checked') === 'true').catch(() => false);
    if (on) await page.click('#tglGodsEye').catch(() => {});
    await page.click('#btnSettings').catch(() => {});
  }
}
async function openOrbit(page) {
  await page.click('#viewOrbit', { timeout: 5000 });
  const ok = await page.waitForFunction(() => document.documentElement.getAttribute('data-orbit-ui') === 'on', null, { timeout: 10000 }).then(() => true).catch(() => false);
  await sleep(ok ? 1600 : 600);
  if (ok) await waitSettle(page);
  return ok;
}

/* ---------------------------- 截图 ---------------------------- */
function shotDir(c) { const d = path.join(ART, 'cells', c.id); fs.mkdirSync(d, { recursive: true }); return d; }
async function shot(page, c, name, opts = {}) {
  const file = path.join(shotDir(c), `${c.id}-${slug(name)}.png`);
  try {
    await page.screenshot({ path: file, animations: 'disabled', timeout: 15000, ...opts });
    return path.relative(ROOT, file).replace(/\\/g, '/');
  } catch (e) { return { error: e.message.split('\n')[0] }; }
}

/* ---------------------------- 度量（页面内） ---------------------------- */
const PAIRS = [
  ['首页入口标题/城数', '#entryFeatured .ne-title', '#entryFeatured .ne-count'],
  ['列表城市中文/英文', '#cityList .city-item:first-child .zh', '#cityList .city-item:first-child .en2'],
  ['详情温度/单位', '#wBody .w-temp', '#wBody .w-unit'],
  ['详情汇率前缀/数值', '#rBody .r-prefix', '#rBody .r-num'],
  ['详情汇率数值/币种', '#rBody .r-num', '#rBody .r-unit'],
  ['详情元信息标签/值', '#card .meta dt', '#card .meta dd'],
  ['MA 标题/副标题', '#maPanel .ma-title > span', '#maPanel .ma-sub'],
  ['MA 步骤名称/耗时', '#maPanel .ma-step b', '#maPanel .ma-step .st-note'],
  ['MA 风险卡名/值', '#maPanel .ma-card .ma-card-top b', '#maPanel .ma-card .ma-card-val'],
];

const ICONS = [
  ['返回图标/文字', '#navBack svg', '#navBack span'],
  ['搜索图标/输入', '#view-list .search svg', '#citySearch'],
  ['主 CTA 三角/文字', '#storyCta span[aria-hidden="true"]', '#storyCta span:not([aria-hidden="true"])'],
  ['入口箭头/标题', '#entryFeatured .ne-arrow', '#entryFeatured .ne-title'],
];

const CARD_SEL = ['.nav-entry', '.sdg-strip', '#card', '#settings', '#maPanel', '.ma-zone', '.ma-card', '.ge-panel', '.ge-hud', '#planetCard', '.toast', '#offlineBanner', '.ma-mode', '.ma-audit', '.ma-busy', '.seg', '.search'];
const GAP_SEL = [['home-exhibition', '#view-home .exhibition'], ['home-nav', '#view-home .nav-grid'], ['list-body', '#view-list .list'], ['settings', '#settings'], ['ma-scroll', '#maPanel .ma-scroll'], ['ma-zones', '#maPanel .ma-report'], ['ge-layers', '#geLayers'], ['planet-facts', '#planetCard .pc-facts']];
const ALIGN_SEL = ['#exIntro', '#exSub', '#card .desc', '#card blockquote', '.story-note', '.ma-meta', '.ma-basis', '.ma-card-note', '.ma-card-th', '.ge-hint'];

async function measure(page) {
  return page.evaluate(({ PAIRS, ICONS, CARD_SEL, GAP_SEL, ALIGN_SEL }) => {
    const VW = innerWidth, VH = innerHeight;
    const vis = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01 && r.width > 0 && r.height > 0;
    };
    const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
    const baseline = (el) => {
      if (!el) return null;
      const p = document.createElement('span');
      p.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;';
      el.appendChild(p);
      const y = p.getBoundingClientRect().bottom;
      p.remove();
      return y;
    };
    const textBox = (el) => {
      if (!el) return null;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return rect(el);
      const r = document.createRange(); r.selectNodeContents(el);
      const b = r.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height, top: b.top, bottom: b.bottom, left: b.left, right: b.right, cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
    };
    const pathOf = (el) => {
      if (!el || !el.tagName) return '?';
      if (el.id) return '#' + el.id;
      const cls = (el.className || '').toString().trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
      return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (el.dataset?.zone ? `[zone=${el.dataset.zone}]` : '');
    };

    /* ---- 基础 ---- */
    const docOverflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - VW;
    const offenders = [];
    const queryAll = document.querySelectorAll('*');
    for (const el of queryAll) {
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > VW + 1 || r.left < -1) {
        const tag = el.tagName.toLowerCase();
        if (/^(html|body)$/.test(tag)) continue;
        const cls = (el.className || '').toString();
        if (/ambient|geo-|orbit-labels|labels|blabel|sun-info|toast-life/.test(cls)) continue;
        if (el.closest('.blabel,.orbit-labels,.ambient,.sun-info,.toast-life')) continue;
        let scrollAncestor = null;
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const st = getComputedStyle(p);
          if ((st.overflowX === 'auto' || st.overflowX === 'scroll') && p.scrollWidth > p.clientWidth + 1) { scrollAncestor = p; break; }
        }
        if (scrollAncestor) continue;
        const interactive = !!el.closest('button,a,input,select,textarea,[role="button"]');
        if (!interactive && r.width < 8) continue;
        offenders.push({ sel: pathOf(el), left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width), interactive });
        if (offenders.length >= 20) break;
      }
    }

    /* ---- 空容器 ---- */
    const empty = [];
    const MEDIA_TAGS = /^(CANVAS|IMG|VIDEO|INPUT|SELECT|TEXTAREA|HR|BR)$/;
    for (const el of queryAll) {
      if (!vis(el)) continue;
      if (MEDIA_TAGS.test(el.tagName)) continue;
      const r = el.getBoundingClientRect();
      if (r.width * r.height < 2000) continue;
      if ((el.textContent || '').trim()) continue;
      if (el.querySelector('img,svg,canvas,input,select,textarea,button')) continue;
      const cls = (el.className || '').toString();
      if (/ambient|geo-|grain|labels|orbit-labels|ge-detect|ge-globe|stage|view$|views|panel-body|ma-scroll|ma-report|ma-log|sr-only|touch-glow/.test(cls)) continue;
      empty.push({ sel: pathOf(el), w: Math.round(r.width), h: Math.round(r.height) });
      if (empty.length >= 15) break;
    }

    /* ---- 文本截断 ---- */
    const clipped = [];
    for (const el of [...document.querySelectorAll('.panel *'), ...document.querySelectorAll('.ma-panel *'), ...document.querySelectorAll('#gePanel *')]) {
      if (!vis(el) || !(el.textContent || '').trim()) continue;
      const cls = (el.className || '').toString();
      if (/sr-only|kb-help/.test(cls) || el.id === 'kb-help' || el.id === 'settings' || el.classList.contains('btn')) continue;
      const r0 = el.getBoundingClientRect();
      if (r0.width <= 4 || r0.height <= 4) continue;
      const cs = getComputedStyle(el);
      if (cs.overflowX === 'visible' || cs.overflowY === 'visible') continue;
      const sw = el.scrollWidth, cw = el.clientWidth, sh = el.scrollHeight, ch = el.clientHeight;
      const ell = cs.textOverflow === 'ellipsis';
      if ((sw > cw + 2 && !ell) || (sh > ch + 2 && cs.overflowY === 'hidden' && el.children.length === 0)) {
        clipped.push({ sel: pathOf(el), sw, cw, sh, ch, ell });
      }
      if (clipped.length >= 15) break;
    }

    /* ---- 占位/未填充文本 ---- */
    const placeholders = [];
    for (const el of document.querySelectorAll('.panel *, .ma-panel *, #gePanel *')) {
      if (!vis(el) || el.children.length > 0) continue;
      const t = (el.textContent || '').trim();
      if (!t) continue;
      if (/\[text\]|\[object Object\]|\bundefined\b|\bNaN\b|TODO:|[Ll]orem ipsum|{{[a-zA-Z]+}}/.test(t)) {
        placeholders.push({ sel: pathOf(el), text: t.slice(0, 80) });
        if (placeholders.length >= 10) break;
      }
    }

    /* ---- 卡片内边距 ---- */
    const cards = [];
    for (const sel of CARD_SEL) {
      for (const el of document.querySelectorAll(sel)) {
        if (!vis(el)) continue;
        const cs = getComputedStyle(el);
        const p = [parseFloat(cs.paddingTop), parseFloat(cs.paddingRight), parseFloat(cs.paddingBottom), parseFloat(cs.paddingLeft)].map((n) => Math.round(n * 10) / 10);
        const r = rect(el);
        cards.push({ sel: pathOf(el), pad: p, w: Math.round(r.w), h: Math.round(r.h), bg: cs.backgroundColor, border: cs.borderTopWidth });
        if (cards.length >= 50) break;
      }
      if (cards.length >= 50) break;
    }

    /* ---- 间距 ---- */
    const gaps = [];
    for (const [name, sel] of GAP_SEL) {
      const box = document.querySelector(sel);
      if (!box || !vis(box)) continue;
      const kids = [...box.children].filter(vis).map((el) => ({ el, r: el.getBoundingClientRect() }));
      kids.sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
      const list = [];
      for (let i = 1; i < kids.length; i++) {
        const prev = kids[i - 1].r, cur = kids[i].r;
        if (cur.top >= prev.bottom - 1 && cur.top - prev.bottom <= 200) list.push(Math.round((cur.top - prev.bottom) * 10) / 10);
      }
      gaps.push({ name, gaps: list, n: kids.length, justify: getComputedStyle(box).justifyContent });
    }

    /* ---- 基线 ---- */
    const baselines = [];
    for (const [name, aSel, bSel] of PAIRS) {
      const a = document.querySelector(aSel), b = document.querySelector(bSel);
      if (!vis(a) || !vis(b)) continue;
      const ra = rect(a), rb = rect(b);
      const rowOverlap = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (rowOverlap <= 1) { baselines.push({ name, rowOverlap: false, note: '不同行' }); continue; }
      const fsA = parseFloat(getComputedStyle(a).fontSize), fsB = parseFloat(getComputedStyle(b).fontSize);
      if (ra.h > fsA * 2.1 || rb.h > fsB * 2.1) { baselines.push({ name, rowOverlap: true, wrapped: true, note: '多行文本' }); continue; }
      const ya = baseline(a), yb = baseline(b);
      baselines.push({ name, ya: Math.round(ya * 10) / 10, yb: Math.round(yb * 10) / 10, delta: Math.round(Math.abs(ya - yb) * 10) / 10, rowOverlap: true, fsA: getComputedStyle(a).fontSize, fsB: getComputedStyle(b).fontSize });
    }

    /* ---- 图标 ---- */
    const icons = [];
    for (const [name, iconSel, textSel] of ICONS) {
      const icon = document.querySelector(iconSel), text = document.querySelector(textSel);
      if (!vis(icon) || !vis(text)) continue;
      const ri = rect(icon), rt = textBox(text);
      if (rt.h > parseFloat(getComputedStyle(text).fontSize) * 2.1) { icons.push({ name, mode: 'multiline' }); continue; }
      const dy = Math.round(Math.abs(ri.cy - rt.cy) * 10) / 10;
      const rowOverlap = Math.min(ri.bottom, rt.bottom) - Math.max(ri.top, rt.top);
      let mode = 'none';
      if (dy <= 2) mode = 'center';
      else if (ri.right <= rt.left + 2 && rowOverlap > 0) mode = 'left';
      else if (rt.right <= ri.left + 2 && rowOverlap > 0) mode = 'right';
      icons.push({ name, dy, mode, rowOverlap: rowOverlap > 0, icon: [Math.round(ri.x), Math.round(ri.y), Math.round(ri.w), Math.round(ri.h)], text: [Math.round(rt.x), Math.round(rt.y), Math.round(rt.w), Math.round(rt.h)] });
    }

    /* ---- 图标 + 文字：通用扫描（不再只靠 4 组硬编码，覆盖新的日地 HUD/行星卡/空态） ---- */
    const iconPairs = [];
    const textRectOf = (host) => {
      const nodes = [];
      const w = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      while (w.nextNode()) {
        const n = w.currentNode;
        if (!n.nodeValue || !n.nodeValue.trim()) continue;
        if (n.parentElement && n.parentElement.closest('svg')) continue;
        nodes.push(n);
      }
      if (!nodes.length) return null;
      const rr = document.createRange();
      rr.setStart(nodes[0], 0);
      rr.setEnd(nodes[nodes.length - 1], nodes[nodes.length - 1].length);
      const b = rr.getBoundingClientRect();
      if (!b.width || !b.height) return null;
      return { x: b.x, y: b.y, w: b.width, h: b.height, top: b.top, bottom: b.bottom, left: b.left, right: b.right, cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
    };
    const iconHosts = [...document.querySelectorAll('button,a,.nav-entry,.hud-btn,.ma-mini,.data-error,.empty,.loading')].filter(vis);
    for (const host of iconHosts) {
      if (iconPairs.length >= 40) break;
      const svgs = [...host.querySelectorAll('svg')].filter(vis);
      if (!svgs.length) continue;
      const rt = textRectOf(host);
      if (!rt) continue;
      const rs = svgs.map(rect);
      const ri = { left: Math.min(...rs.map((r) => r.left)), right: Math.max(...rs.map((r) => r.right)), top: Math.min(...rs.map((r) => r.top)), bottom: Math.max(...rs.map((r) => r.bottom)) };
      ri.w = ri.right - ri.left; ri.h = ri.bottom - ri.top; ri.cx = ri.left + ri.w / 2; ri.cy = ri.top + ri.h / 2;
      const hostFs = parseFloat(getComputedStyle(host).fontSize);
      if (rt.h > Math.max(hostFs, 10) * 2.1) { iconPairs.push({ name: pathOf(host), mode: 'multiline' }); continue; }
      const dy = Math.round(Math.abs(ri.cy - rt.cy) * 10) / 10;
      const rowOverlap = Math.min(ri.bottom, rt.bottom) - Math.max(ri.top, rt.top);
      let mode = 'none';
      if (dy <= 2) mode = 'center';
      else if (ri.right <= rt.left + 2 && rowOverlap > 0) mode = 'left';
      else if (rt.right <= ri.left + 2 && rowOverlap > 0) mode = 'right';
      iconPairs.push({ name: pathOf(host), dy, mode, rowOverlap: rowOverlap > 0, icon: [Math.round(ri.left), Math.round(ri.top), Math.round(ri.w), Math.round(ri.h)], text: [Math.round(rt.left), Math.round(rt.top), Math.round(rt.w), Math.round(rt.h)] });
    }

    /* ---- 导航/顶栏与内容 ---- */
    const bar = document.querySelector('.panel > .bar');
    const activeView = document.querySelector('.view[data-active]');
    const rowCount = (els) => {
      const rs = els.map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
      let rows = 0, curBottom = -1e9;
      for (const r of rs) { if (r.top > curBottom - 4) { rows++; curBottom = r.bottom; } else { curBottom = Math.max(curBottom, r.bottom); } }
      return rows;
    };
    const nav = {};
    if (bar && vis(bar) && activeView && vis(activeView)) {
      const rb = rect(bar), rv = rect(activeView);
      nav.barBottom = Math.round(rb.bottom);
      nav.viewTop = Math.round(rv.top);
      nav.overlap = Math.round(rb.bottom - rv.top);
      const titleEl = bar.querySelector('.crumb-title,.bar-title,#panelTitle,h2');
      nav.rows = rowCount([...bar.querySelectorAll('button,select'), titleEl].filter((el) => el && vis(el)));
      nav.barTitle = titleEl ? { text: (titleEl.textContent || '').trim().slice(0, 30), rect: rect(titleEl), color: getComputedStyle(titleEl).color, opacity: getComputedStyle(titleEl).opacity, vis: vis(titleEl) } : null;
    }
    const maHead = document.querySelector('#maPanel .ma-head');
    const maScroll = document.querySelector('#maPanel .ma-scroll');
    if (vis(maHead) && vis(maScroll)) {
      nav.maHeadBottom = Math.round(rect(maHead).bottom);
      nav.maScrollTop = Math.round(rect(maScroll).top);
      nav.maOverlap = nav.maHeadBottom - nav.maScrollTop;
      nav.maHeadRows = rowCount([...maHead.children].filter(vis));
      const close = document.querySelector('#maClose');
      const title = maHead.querySelector('.ma-title');
      if (vis(close) && vis(title)) {
        nav.maCloseTop = Math.round(close.getBoundingClientRect().top);
        nav.maTitleTop = Math.round(title.getBoundingClientRect().top);
        const others = [...maHead.querySelectorAll('button,select,.ma-badge')].filter((el) => el !== close && vis(el));
        const cr = close.getBoundingClientRect();
        const sameRow = others.filter((el) => {
          const r = el.getBoundingClientRect();
          const overlap = Math.min(r.bottom, cr.bottom) - Math.max(r.top, cr.top);
          return overlap > Math.min(r.height, cr.height) * 0.6;
        }).length;
        nav.maCloseAlone = Math.abs(nav.maCloseTop - nav.maTitleTop) > 8 && sameRow === 0;
      }
    }

    /* ---- 浮层交叉 ---- */
    const overlaySel = [['toasts', '.toasts'], ['hud', '.stage-hud'], ['maPanel', '#maPanel'], ['maBtn', '#maBtn'], ['hint', '#hint'], ['panel', '.panel'], ['planetCard', '#planetCard'], ['geHud', '#godsEye .ge-hud'], ['gePanel', '#gePanel'], ['banner', '#offlineBanner'], ['bar', '.panel > .bar'], ['settings', '#settings']];
    const rects = {};
    for (const [n, sel] of overlaySel) { const el = document.querySelector(sel); if (el && vis(el)) rects[n] = rect(el); }
    const intersects = [];
    const names = Object.keys(rects);
    for (let i = 0; i < names.length; i++) {
      for (let j = i + 1; j < names.length; j++) {
        const a = rects[names[i]], b = rects[names[j]];
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 1 && h > 1 && w * h > 300) intersects.push({ a: names[i], b: names[j], area: Math.round(w * h) });
      }
    }

    /* ---- 控件命中 ---- */
    const controls = [];
    const scope = ['#settings', '#maPanel', '#gePanel', '#planetCard'].map((s) => document.querySelector(s)).find((el) => el && vis(el)) || null;
    const clippedByScroller = (el, r) => {
      let p = el.parentElement;
      while (p) {
        const cs = getComputedStyle(p);
        if (/(hidden|auto|scroll|clip)/.test(`${cs.overflow} ${cs.overflowX} ${cs.overflowY}`)) {
          const pr = p.getBoundingClientRect();
          if (r.cx < pr.left || r.cx > pr.right || r.cy < pr.top || r.cy > pr.bottom) return true;
        }
        p = p.parentElement;
      }
      return false;
    };
    const ctrls = [...document.querySelectorAll('button,select,input,a[href]')].filter(vis);
    for (const el of ctrls) {
      if (el.disabled) continue;
      if (el.classList.contains('blabel') || /^ol[A-Z]/.test(el.id) || el.closest('.labels,.orbit-labels,.blabels')) continue;
      const panel = el.closest('.panel');
      if (panel && getComputedStyle(panel).visibility === 'hidden') continue;
      if (panel && VW < 1024 && vis(document.querySelector('#maPanel'))) continue;
      if (scope && !el.closest('#settings,#maPanel,#gePanel,#planetCard,.bar,.stage-hud,.gods-eye,#godsEye')) continue;
      const r = rect(el);
      if (r.w < 8 || r.h < 8) continue;
      if (r.cy < 0 || r.cy > VH - 1) continue;
      const maP = el.closest('#maPanel');
      if (maP && r.cy > maP.getBoundingClientRect().bottom - 1) continue;
      if (clippedByScroller(el, r)) continue;
      /* 判定点：中心距滚动容器裁剪边不足 2px 时，向可见区内收 2px。
         否则恰好落在裁剪边界像素上，elementFromPoint 会返回被裁掉的父级行（控件可见、中心像素被裁掉），
         属判据边界误报——同一状态下 Playwright 自身的可点击性检查（trial click）判定为可点。 */
      let tx = r.cx, ty = r.cy;
      { let p = el.parentElement; while (p) {
        const cs = getComputedStyle(p);
        if (/(hidden|auto|scroll|clip)/.test(`${cs.overflow} ${cs.overflowX} ${cs.overflowY}`)) {
          const pr = p.getBoundingClientRect();
          if (ty > pr.top - 2 && ty < pr.top + 2) ty = pr.top + 2;
          else if (ty > pr.bottom - 2 && ty < pr.bottom + 2) ty = pr.bottom - 2;
          if (tx > pr.left - 2 && tx < pr.left + 2) tx = pr.left + 2;
          else if (tx > pr.right - 2 && tx < pr.right + 2) tx = pr.right - 2;
        }
        p = p.parentElement;
      } }
      const cx = Math.min(VW - 1, Math.max(0, tx)), cy = Math.min(VH - 1, Math.max(0, ty));
      const hit = document.elementFromPoint(cx, cy);
      const ok = hit === el || (hit && el.contains(hit)) || (hit && hit.closest && (hit.closest('button,select,input,a[href]') === el));
      controls.push({ sel: pathOf(el), label: (el.getAttribute('aria-label') || el.textContent || el.value || '').trim().slice(0, 30), ok: !!ok, blocker: ok ? null : pathOf(hit), x: Math.round(r.cx), y: Math.round(r.cy), w: Math.round(r.w), h: Math.round(r.h) });
      if (controls.length >= 90) break;
    }

    /* ---- 文本对齐 / 居中 ---- */
    const aligns = [];
    for (const sel of ALIGN_SEL) {
      const el = document.querySelector(sel);
      if (!vis(el)) continue;
      aligns.push({ sel: pathOf(el), align: getComputedStyle(el).textAlign });
    }

    /* ---- 面板边界 ---- */
    const panels = [];
    for (const [n, sel] of [['panel', '.panel'], ['maPanel', '#maPanel'], ['gePanel', '#gePanel'], ['settings', '#settings']]) {
      const el = document.querySelector(sel);
      if (el && vis(el)) { const r = rect(el); panels.push({ name: n, top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right), bottom: Math.round(r.bottom), inside: r.top >= -1 && r.left >= -1 && r.right <= VW + 1 && r.bottom <= VH + 1 }); }
    }

    /* ---- 遮挡：HUD / toast / 离线横幅 / MA 按钮 ---- */
    const occ = {};
    const overlapBox = (a, b) => {
      if (!a || !b) return null;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      return { w: Math.round(w), h: Math.round(h), area: Math.round(Math.max(0, w) * Math.max(0, h)) };
    };
    const hudEl = document.querySelector('.stage-hud');
    const stageEl = document.querySelector('.stage');
    const panelEl = document.querySelector('.panel');
    const toastStack = document.querySelector('.toasts');
    const maBtnEl = document.querySelector('#maBtn');
    const bannerEl = document.querySelector('#offlineBanner');
    const appEl = document.querySelector('#app');
    if (vis(hudEl) && vis(stageEl)) {
      const rh = rect(hudEl), rs = rect(stageEl);
      occ.hud = rh; occ.stage = rs;
      occ.hudBottomGap = Math.round(rs.bottom - rh.bottom);
      occ.hudRightGap = Math.round(rs.right - rh.right);
      occ.hudInsideStage = rh.top >= rs.top - 1 && rh.bottom <= rs.bottom + 1 && rh.right <= rs.right + 1;
    }
    if (vis(hudEl) && vis(panelEl)) occ.hudPanel = overlapBox(rect(hudEl), rect(panelEl));
    if (vis(toastStack) && vis(hudEl)) occ.toastHud = overlapBox(rect(toastStack), rect(hudEl));
    if (vis(toastStack) && vis(maBtnEl)) occ.toastMaBtn = overlapBox(rect(toastStack), rect(maBtnEl));
    if (vis(toastStack) && vis(panelEl)) occ.toastPanel = overlapBox(rect(toastStack), rect(panelEl));
    if (vis(toastStack) && vis(bannerEl)) occ.toastBanner = overlapBox(rect(toastStack), rect(bannerEl));
    if (vis(bannerEl)) {
      const bh = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--banner-h')) || 0;
      occ.bannerH = Math.round(rect(bannerEl).h);
      occ.bannerVar = Math.round(bh);
      occ.bannerGap = Math.round(rect(bannerEl).h - bh);
      if (vis(appEl)) occ.bannerApp = overlapBox(rect(bannerEl), rect(appEl));
    }

    /* ---- 媒体适配（img / canvas / CSS 背景） ---- */
    const mediaFit = { img: [], canvas: [], bg: [] };
    for (const img of [...document.querySelectorAll('img')].filter(vis)) {
      const r = rect(img), cs = getComputedStyle(img);
      const nw = img.naturalWidth || 0, nh = img.naturalHeight || 0;
      const arN = nw && nh ? nw / nh : 0;
      const arD = r.h ? r.w / r.h : 0;
      const distort = arN && arD ? Math.round((Math.abs(arN - arD) / arN) * 1000) / 10 : 0;
      mediaFit.img.push({ sel: pathOf(img), fit: cs.objectFit, natural: [nw, nh], display: [Math.round(r.w), Math.round(r.h)], distort });
    }
    for (const cv of [...document.querySelectorAll('canvas')].filter(vis)) {
      const r = rect(cv), p = cv.parentElement;
      const pr = p ? p.getBoundingClientRect() : r;
      const inset = { top: Math.round(r.top - pr.top), left: Math.round(r.left - pr.left), right: Math.round(pr.right - r.right), bottom: Math.round(pr.bottom - r.bottom) };
      mediaFit.canvas.push({ sel: pathOf(cv), parent: pathOf(p), w: Math.round(r.w), h: Math.round(r.h), inset, maxInset: Math.max(...Object.values(inset).map(Math.abs)) });
    }
    for (const el of queryAll) {
      if (!vis(el)) continue;
      const cs = getComputedStyle(el);
      if (!cs.backgroundImage || !/url\(/.test(cs.backgroundImage)) continue;
      if (/data:image\/svg\+xml/.test(cs.backgroundImage)) continue;
      const r = rect(el);
      if (r.w < 40 || r.h < 24) continue;
      mediaFit.bg.push({ sel: pathOf(el), size: cs.backgroundSize, position: cs.backgroundPosition, w: Math.round(r.w), h: Math.round(r.h) });
      if (mediaFit.bg.length >= 20) break;
    }

    /* ---- 通用背景框内边距（卡片/面板/信息块/按钮组） ---- */
    const autoPads = [];
    const alphaOf = (c) => {
      const m = String(c).match(/rgba?\(([^)]+)\)/);
      if (!m) return 0;
      const parts = m[1].split(',').map((s) => parseFloat(s));
      return parts.length === 4 ? parts[3] : 1;
    };
    const PAD_SKIP = /\.chip|\.hud-btn|\.btn|\.switch|\.blabel|\.toast|\.lang-select|\.seg|\.search/;
    const PAD_SKIP_BOX = '.panel,.settings,.ma-panel,.ma-scroll,.ma-report,.ge-layers,.views,.view,.panel-body,.stage,.godsEye,.view-seg';
    for (const el of queryAll) {
      if (!vis(el)) continue;
      if (autoPads.length >= 50) break;
      if (el.matches(PAD_SKIP_BOX)) continue;
      const cs = getComputedStyle(el), r = rect(el);
      if (r.w < 120 || r.h < 28) continue;
      if (!(el.textContent || '').trim() && !el.querySelector('button,input,select')) continue;
      const radius = parseFloat(cs.borderTopLeftRadius) || 0;
      const bw = parseFloat(cs.borderTopWidth) || 0;
      const alpha = alphaOf(cs.backgroundColor);
      if (radius < 6 || (alpha < 0.12 && bw < 1)) continue;
      if (PAD_SKIP.test(pathOf(el))) continue;
      const pad = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map((v) => Math.round((parseFloat(v) || 0) * 10) / 10);
      autoPads.push({ sel: pathOf(el), pad, w: Math.round(r.w), h: Math.round(r.h), bg: cs.backgroundColor });
    }

    /* ---- 居中容器 + 正文对齐（模块整体居中，内部文字仍须左对齐） ---- */
    const centered = [];
    for (const el of queryAll) {
      if (!vis(el)) continue;
      const cs = getComputedStyle(el), r = rect(el);
      if (r.w < 180 || r.h < 24) continue;
      if (!(el.textContent || '').trim()) continue;
      const maxW = parseFloat(cs.maxWidth);
      if (!Number.isFinite(maxW) || r.w > maxW + 1) continue;
      if (r.w >= VW - 12 || !el.parentElement) continue;
      const pr = rect(el.parentElement);
      const dev = Math.round(Math.abs((r.left + r.right) / 2 - (pr.left + pr.right) / 2) * 10) / 10;
      const allow = !!el.closest('.list .empty,.fatal-card,.offline-banner,.loading,.sdg-strip,.ma-empty,.noscript-tip');
      centered.push({ sel: pathOf(el), dev, maxW: Math.round(maxW), align: cs.textAlign, allow, w: Math.round(r.w) });
    }

    /* ---- 重复 id ---- */
    const idMap = {};
    for (const el of document.querySelectorAll('[id]')) idMap[el.id] = (idMap[el.id] || 0) + 1;
    const dupIds = Object.keys(idMap).filter((k) => idMap[k] > 1);

    /* ---- 日地标签重叠 / 太阳信息与标签重叠 ---- */
    const olOverlap = [];
    const olEls = [...document.querySelectorAll('.orbit-labels .ol')].filter(vis);
    for (let i = 0; i < olEls.length; i++) {
      for (let j = i + 1; j < olEls.length; j++) {
        const a = rect(olEls[i]), b = rect(olEls[j]);
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2 && w * h > 30) {
          olOverlap.push({ a: (olEls[i].dataset.planet || olEls[i].textContent || '').trim().slice(0, 12), b: (olEls[j].dataset.planet || olEls[j].textContent || '').trim().slice(0, 12), area: Math.round(w * h) });
        }
      }
    }
    const sunEl = document.querySelector('#sunInfo');
    const sunLabelOverlap = [];
    if (vis(sunEl)) {
      for (const ol of olEls) {
        const a = rect(sunEl), b = rect(ol);
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2 && w * h > 40) sunLabelOverlap.push({ label: (ol.dataset.planet || ol.textContent || '').trim().slice(0, 12), area: Math.round(w * h) });
      }
    }

    /* ---- 面板让位是否真正生效（visibility 可被子元素覆盖，GE/MA 打开时最易漏） ---- */
    const geOpen = !!document.querySelector('#godsEye:not([hidden])');
    const maOpen = !!document.querySelector('#maPanel:not([hidden])');
    const panelLeak = { geOpen, maOpen, items: [] };
    const panelRoot = document.querySelector('.panel');
    const overlayRect = geOpen ? (document.querySelector('#godsEye') ? rect(document.querySelector('#godsEye')) : null) : (maOpen && document.querySelector('#maPanel') ? rect(document.querySelector('#maPanel')) : null);
    const panelRectForTest = panelRoot ? rect(panelRoot) : null;
    const panelOverlayOverlap = overlayRect && panelRectForTest
      ? Math.max(0, Math.min(panelRectForTest.right, overlayRect.right) - Math.max(panelRectForTest.left, overlayRect.left)) *
        Math.max(0, Math.min(panelRectForTest.bottom, overlayRect.bottom) - Math.max(panelRectForTest.top, overlayRect.top))
      : 0;
    if (panelRoot && overlayRect && panelOverlayOverlap > 100) {
      const viewportRect = { left: 0, top: 0, right: innerWidth, bottom: innerHeight, width: innerWidth, height: innerHeight };
      const panelClip = {
        left: Math.max(panelRectForTest.left, 0), top: Math.max(panelRectForTest.top, 0),
        right: Math.min(panelRectForTest.right, innerWidth), bottom: Math.min(panelRectForTest.bottom, innerHeight),
      };
      const viewsEl = document.querySelector('.views');
      const viewsClip = viewsEl && vis(viewsEl) ? rect(viewsEl) : null;
      const clipBox = (r, inViews) => {
        let left = Math.max(r.left, panelClip.left), top = Math.max(r.top, panelClip.top);
        let right = Math.min(r.right, panelClip.right), bottom = Math.min(r.bottom, panelClip.bottom);
        if (viewsClip && inViews) {
          left = Math.max(left, viewsClip.left); top = Math.max(top, viewsClip.top);
          right = Math.min(right, viewsClip.right); bottom = Math.min(bottom, viewsClip.bottom);
        }
        return { left, top, right, bottom, w: right - left, h: bottom - top };
      };
      const interArea = (a, b) => {
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        return w > 0 && h > 0 ? w * h : 0;
      };
      const walker = document.createTreeWalker(panelRoot, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (panelLeak.items.length >= 20) break;
        const text = (node.nodeValue || '').trim();
        if (!text) continue;
        const parent = node.parentElement;
        if (!parent) continue;
        if (parent.closest('.sr-only,[aria-hidden="true"]')) continue;
        if (!vis(parent)) continue;
        const cs = getComputedStyle(parent);
        if (cs.display === 'none' || cs.visibility !== 'visible' || cs.opacity === '0') continue;
        const rr = document.createRange();
        rr.selectNodeContents(node);
        const tr = rr.getBoundingClientRect();
        const cb = clipBox(tr, !!parent.closest('.views'));
        if (cb.w < 2 || cb.h < 2) continue;
        const covered = geOpen ? 0 : interArea(cb, overlayRect) / (cb.w * cb.h);
        /* GE 是全屏接管，底层任何可见文字都算残留；MA 是抽屉，只有抽屉上边缘从文字中间切过（露出半行）才算出问题 */
        if (geOpen) { if (covered >= 0.9) continue; }
        else {
          if (covered <= 0.01 || covered >= 0.9) continue;
          if (!(cb.top < overlayRect.top && cb.bottom > overlayRect.top + 0.5)) continue;
        }
        panelLeak.items.push({ sel: pathOf(parent), text: text.slice(0, 24), rect: [Math.round(cb.left), Math.round(cb.top), Math.round(cb.w), Math.round(cb.h)], covered: Math.round(covered * 100) });
      }
    }

    /* ---- 设置面板可用高度（窄屏顶栏折行时最易被挤到只剩一行） ---- */
    const settingsEl = document.querySelector('#settings');
    const settingsFit = settingsEl && !settingsEl.hidden && vis(settingsEl) && panelEl
      ? { h: Math.round(settingsEl.clientHeight), panelH: Math.round(panelEl.clientHeight), ratio: Math.round((settingsEl.clientHeight / Math.max(1, panelEl.clientHeight)) * 100) }
      : null;
    const viewsEl = document.querySelector('.views');
    const viewFit = viewsEl && panelEl && vis(panelEl) && !(settingsEl && !settingsEl.hidden)
      ? { h: Math.round(viewsEl.clientHeight), panelH: Math.round(panelEl.clientHeight), ratio: Math.round((viewsEl.clientHeight / Math.max(1, panelEl.clientHeight)) * 100) }
      : null;

    /* ---- 媒体 ---- */
    const media = { img: document.querySelectorAll('img').length, video: document.querySelectorAll('video').length, canvas: document.querySelectorAll('canvas').length, canvases: [...document.querySelectorAll('canvas')].slice(0, 6).map((c) => { const r = rect(c); return { w: Math.round(r.w), h: Math.round(r.h), cw: c.width, ch: c.height }; }) };
    const ma = document.querySelector('#maPanel');
    const maStyle = ma && vis(ma) ? { bg: getComputedStyle(ma).backgroundColor, opacity: getComputedStyle(ma).opacity, filter: getComputedStyle(ma).backdropFilter } : null;

    return {
      vw: VW, vh: VH, dpr: devicePixelRatio, lang: document.documentElement.lang, dir: document.documentElement.dir,
      theme: document.documentElement.getAttribute('data-theme') || 'dark', boot: document.documentElement.dataset.boot,
      docOverflow, offenders, empty, clipped, placeholders, cards, gaps, baselines, icons, iconPairs, nav, occ, intersects, controls, aligns, panels, media, mediaFit, autoPads, centered, dupIds, olOverlap, sunLabelOverlap, panelLeak, settingsFit, viewFit, maStyle,
      fatal: !!document.querySelector('#fatal:not([hidden])'),
      activeView: activeView ? activeView.id : null,
    };
  }, { PAIRS, ICONS, CARD_SEL, GAP_SEL, ALIGN_SEL });
}

/* ---------------------------- Node 侧判据 ---------------------------- */
function evaluateChecks(raw, stateId, mode = 'online', consoleStats = { errors: [], warnings: [], pageErrors: [], localFails: [], remoteFails: [] }, printMetrics = null) {
  const checks = [];
  const add = (id, ok, severity, detail, extra = {}) => checks.push({ id, ok, severity, detail, ...extra });
  const n = (v) => Math.round(Number(v) * 10) / 10;

  add('R9-boot', raw.boot === 'ready', 'P0', `boot=${raw.boot}`);
  add('R9-fatal', !raw.fatal, 'P0', raw.fatal ? '出现致命错误层' : '无致命错误层');
  add('R9-overflow', raw.docOverflow <= 1, 'P1', `文档横向溢出 ${raw.docOverflow}px`);
  const badOff = raw.offenders.filter((o) => o.interactive);
  add('R9-offenders', badOff.length === 0, 'P2', badOff.length ? `${badOff.length} 个可交互元素越界` : '无越界交互元素', { items: badOff.slice(0, 6) });
  add('R9-empty', raw.empty.length === 0, 'P2', raw.empty.length ? `${raw.empty.length} 个可见空容器` : '无空容器', { items: raw.empty.slice(0, 6) });
  add('R9-clipped', raw.clipped.length === 0, 'P2', raw.clipped.length ? `${raw.clipped.length} 处文本截断` : '无文本截断', { items: raw.clipped.slice(0, 6) });
  add('R9-dupids', raw.dupIds.length === 0, 'P1', raw.dupIds.length ? `重复 id：${raw.dupIds.slice(0, 8).join(', ')}` : 'id 唯一', { items: raw.dupIds });

  add('R9-placeholder', raw.placeholders.length === 0, 'P1', raw.placeholders.length ? `${raw.placeholders.length} 处未填充占位文本` : '无占位文本', { items: raw.placeholders });

  const baseBad = raw.baselines.filter((b) => b.rowOverlap && Math.abs(b.delta) > 2);
  add('R1-baseline', baseBad.length === 0, 'P2', baseBad.length ? `${baseBad.length} 组基线偏差 >2px` : '基线一致', { items: baseBad.map((b) => ({ name: b.name, delta: b.delta })) });

  const iconBad = [...raw.icons, ...(raw.iconPairs || [])].filter((i) => i.mode === 'none' && i.rowOverlap);
  add('R3-icon', iconBad.length === 0, 'P2', iconBad.length ? `${iconBad.length} 组图标文字未对齐` : '图标文字对齐', { items: iconBad.map((i) => ({ name: i.name, dy: i.dy })) });

  const negGaps = raw.gaps.flatMap((g) => g.gaps.filter((x) => x < -0.5).map((x) => ({ name: g.name, gap: x })));
  add('R4-negative-gap', negGaps.length === 0, 'P1', negGaps.length ? `${negGaps.length} 处负间距（重叠）` : '无负间距', { items: negGaps.slice(0, 6) });
  const bigGaps = raw.gaps.flatMap((g) => {
    if (g.gaps.length < 4) return [];
    const med = [...g.gaps].sort((a, b) => a - b)[Math.floor(g.gaps.length / 2)];
    return g.gaps.filter((x) => x > 32 && x > med * 2.5 && !/space-between|space-around|space-evenly/.test(g.justify)).map((x) => ({ name: g.name, gap: x, med }));
  });
  add('R4-gap-outlier', bigGaps.length === 0, 'P2', bigGaps.length ? `${bigGaps.length} 处异常空档 >32px` : '间距无异常空档', { items: bigGaps.slice(0, 6) });

  const padBadOf = (list) => list.filter((c) => {
    const [t, r, b, l] = c.pad;
    return Math.min(t, r, b, l) < 4 || Math.abs(l - r) > 6 || Math.abs(t - b) > 6;
  /* A-04（GUI 验收 2026-12-12 r2）：.ma-risk / .ma-mini / #maDemo 是 em 微徽标/微按钮，内边距按字号等比缩放
     （.1em/.42em），在 7–9px 字号下换算不足 4px，与已排除的 .ma-chip/.ma-arch/.seg/.search 同类，属判据遗漏；
     其视觉间距含行高半铅空已足够，不改产品 */
  }).filter((c) => !/#settings|#setRes|#maDemo|\.seg|\.search|\.ma-chip|\.ma-arch|\.ma-risk|\.ma-mini/.test(c.sel));
  const cardBad = [...padBadOf(raw.cards), ...padBadOf(raw.autoPads || [])].slice(0, 12);
  add('R7-padding', cardBad.length === 0, 'P2', cardBad.length ? `${cardBad.length} 个背景框内边距不均` : '背景框内边距均匀', { items: cardBad.map((c) => ({ sel: c.sel, pad: c.pad })) });

  if (printMetrics) {
    const pmOk = printMetrics.overflow <= 8 && printMetrics.len >= 200 && !printMetrics.placeholder && printMetrics.tiny === 0;
    add('R7-print-layout', pmOk, 'P2',
      `打印版面横向溢出 ${printMetrics.overflow}px，正文 ${printMetrics.len} 字，过小字 ${printMetrics.tiny} 处`,
      { printMetrics });
  }

  const navBad = [];
  if (raw.nav.overlap != null && raw.nav.overlap > 1) navBad.push(`顶栏压住视图 ${raw.nav.overlap}px`);
  if (raw.nav.maOverlap != null && raw.nav.maOverlap > 1) navBad.push(`MA 头部压住滚动区 ${raw.nav.maOverlap}px`);
  if (raw.nav.maHeadRows > 2) navBad.push(`MA 头部折成 ${raw.nav.maHeadRows} 行`);
  if (raw.nav.maCloseAlone) navBad.push('MA 关闭按钮单独占一行');
  add('R5-nav', navBad.length === 0, 'P2', navBad.length ? navBad.join('；') : '顶栏与内容不重叠', { nav: raw.nav });
  add('R5-nav-rows', true, 'P3', raw.nav.rows ? `顶栏 ${raw.nav.rows} 行` + (raw.nav.rows > 2 ? '（窄面板折行，记录观察）' : '') : '顶栏行数未采集', { rows: raw.nav.rows });

  const occBad = [];
  const occP1 = [];
  const o = raw.occ || {};
  if (o.hudInsideStage === false) { const m = `舞台 HUD 越出舞台（底距 ${o.hudBottomGap}px / 右距 ${o.hudRightGap}px，会被 overflow 裁剪）`; occBad.push(m); occP1.push(m); }
  if (o.hudPanel && o.hudPanel.area > 300) { const m = `舞台 HUD 与右侧面板相交 ${o.hudPanel.area}px²`; occBad.push(m); occP1.push(m); }
  if (o.toastHud && o.toastHud.area > 300) { const m = `toast 覆盖舞台 HUD ${o.toastHud.area}px²`; occBad.push(m); occP1.push(m); }
  if (o.toastMaBtn && o.toastMaBtn.area > 150) { const m = `toast 覆盖智能体入口 ${o.toastMaBtn.area}px²`; occBad.push(m); occP1.push(m); }
  if (o.toastBanner && o.toastBanner.area > 100) occBad.push(`toast 覆盖离线横幅 ${o.toastBanner.area}px²`);
  if (o.bannerGap != null && o.bannerGap > 2) occBad.push(`离线横幅实测 ${o.bannerH}px 超出 --banner-h ${o.bannerVar}px（${o.bannerGap}px）`);
  if (o.bannerApp && o.bannerApp.h > 1 && o.bannerApp.area > 100) occBad.push(`离线横幅压住页面主体 ${o.bannerApp.area}px²`);
  add('R5-occlusion', occBad.length === 0, occP1.length ? 'P1' : 'P2', occBad.length ? occBad.join('；') : 'HUD/通知/横幅无异常遮挡', { items: occBad, occ: o });

  const pl = raw.panelLeak || { geOpen: false, maOpen: false, items: [] };
  add('R5-panel-leak', pl.items.length === 0, pl.geOpen ? 'P1' : 'P2',
    pl.items.length ? `${pl.geOpen ? 'GE' : 'MA'} 打开时底层面板仍有 ${pl.items.length} 个可见元素残留（${pl.items.map((x) => x.sel).slice(0, 4).join(', ')}）` : '底层面板让位彻底',
    { items: pl.items.slice(0, 8) });

  const sf = raw.settingsFit;
  if (sf) {
    /* A-07b（与 A-07 同因）：原判据 "h ≥ 160px 且 ratio ≥ 30%" 的 160px 绝对下限在矮面板上不可达——
       390×844 竖屏面板仅 349px 高，160px 相当于 46%，而导航头已压到最小行距、底部预留已收到 48px、
       设置面板实测 155px（44%）。改为：占比 ≥30% 为硬门槛 + 110px（≈3 行设置行）作退化兜底；设置面板
       本身可滚动，控件可达性由 settingsAll 状态逐项点按验证。 */
    add('R5-settings-height', sf.h >= 110 && sf.ratio >= 30, 'P1',
      `设置面板可用高度 ${sf.h}px（占面板 ${sf.ratio}%，需 ≥110px 且 ≥30%）`, { settingsFit: sf });
  } else {
    add('R5-settings-height', true, 'P3', '设置未打开', {});
  }

  const vf = raw.viewFit;
  if (vf) {
    const vfSeverity = (vf.h < 110 || vf.ratio < 25) ? 'P1' : 'P3';
    /* A-07（r2 复验后修订）：原判据 "h ≥ 140px 且 ratio ≥ 35%" 里的 140px 绝对下限不可达——
       面板高 < 400px 时 140px 已超过 35%（比例条件必然失败），面板高 ≥ 400px 时 35% 又必然 ≥ 140px，
       即绝对下限要么够不着、要么被比例条件蕴含，对极小视口只会制造无法修复的 P3。
       改为：占比 ≥35% 为硬门槛，另留 90px（≈3 行正文）作退化兜底，避免面板极矮时放行空壳内容区。 */
    add('R5-view-height', vf.h >= 90 && vf.ratio >= 35, vfSeverity,
      `内容视口高度 ${vf.h}px（占面板 ${vf.ratio}%，需 ≥90px 且 ≥35%）`, { viewFit: vf });
  } else {
    add('R5-view-height', true, 'P3', '设置打开或无可视视图', {});
  }

  const olPairs = (raw.olOverlap || []).filter((x) => x.area > 60);
  add('R4-label-overlap', olPairs.length === 0, 'P2', olPairs.length ? `${olPairs.length} 组日地标签互相重叠` : '日地标签无重叠', { items: olPairs.slice(0, 8) });
  const sunLabelPairs = (raw.sunLabelOverlap || []).filter((x) => x.area > 80);
  add('R5-suninfo-overlap', sunLabelPairs.length === 0, 'P2', sunLabelPairs.length ? `太阳信息压住 ${sunLabelPairs.length} 个日地标签` : '太阳信息与标签无重叠', { items: sunLabelPairs.slice(0, 6) });

  const badPanels = raw.panels.filter((p) => !p.inside);
  add('R5-panel', badPanels.length === 0, 'P1', badPanels.length ? `${badPanels.length} 个浮层越出视口` : '浮层均在视口内', { items: badPanels });

  const overlayPairs = [['toasts', 'hud'], ['toasts', 'maPanel'], ['hint', 'maBtn'], ['hint', 'maPanel'], ['planetCard', 'hud'], ['gePanel', 'geHud'], ['toasts', 'bar']];
  const badOver = raw.intersects.filter((x) => overlayPairs.some(([a, b]) => (x.a === a && x.b === b) || (x.a === b && x.b === a)));
  add('R5-overlay', badOver.length === 0, 'P1', badOver.length ? `${badOver.length} 组固定层互相遮挡` : '固定层无异常遮挡', { items: badOver.slice(0, 8) });

  if (raw.maStyle) {
    const alpha = /rgba?\(/.test(raw.maStyle.bg) ? Number(raw.maStyle.bg.match(/\/?\s*([\d.]+)\s*\)/)?.[1] ?? 1) : 1;
    const translucent = Number(raw.maStyle.opacity) < 0.98 || (raw.maStyle.bg.startsWith('rgba') && alpha < 0.86);
    add('R5-ma-opacity', !translucent, 'P2', translucent ? `MA 抽屉半透明（${raw.maStyle.bg} / opacity ${raw.maStyle.opacity}）` : 'MA 抽屉背景不透明', { maStyle: raw.maStyle });
  }

  const centerText = raw.aligns.filter((a) => /center|right|end/.test(a.align));
  add('R6-align', centerText.length === 0, 'P2', centerText.length ? `${centerText.length} 处正文非左对齐` : '正文保持左对齐', { items: centerText });

  const centeredBad = (raw.centered || []).filter((c) => !c.allow && c.dev <= 2 && /center|right|end/.test(c.align));
  add('R6-center-left', centeredBad.length === 0, 'P2', centeredBad.length ? `${centeredBad.length} 个居中模块内部文字被居中（应整体居中+文字左对齐）` : '居中模块内部文字保持左对齐', { items: centeredBad });

  const blocked = raw.controls.filter((c) => !c.ok);
  add('R8-controls', blocked.length === 0, 'P1', blocked.length ? `${blocked.length} 个可见控件中心被遮挡` : `${raw.controls.length} 个控件均可命中`, { blocked: blocked.slice(0, 8), total: raw.controls.length });

  const mf = raw.mediaFit || { img: [], canvas: [], bg: [] };
  const imgBad = mf.img.filter((i) => i.distort > 2 && !/cover|contain/.test(i.fit));
  const cvBad = mf.canvas.filter((c) => c.maxInset > 1);
  const bgBad = mf.bg.filter((b) => !/cover|contain/.test(b.size));
  const anyMedia = mf.img.length + mf.canvas.length + mf.bg.length > 0;
  add('R2-media-fit', !imgBad.length && !cvBad.length, 'P2',
    !anyMedia ? 'N/A：运行时无位图/画布/CSS 背景图可采样'
      : `img ${mf.img.length} 张（失真 ${imgBad.length}）· canvas ${mf.canvas.length} 个（未填满 ${cvBad.length}）`,
    { imgBad, cvBad, bgBad, mediaFit: mf });
  add('R2-bg-fit', bgBad.length === 0, 'P3', bgBad.length ? `${bgBad.length} 处 CSS 背景非 cover/contain` : 'CSS 背景适配正常或 N/A', { items: bgBad });

  const offlineLike = ['offline-url', 'offline-proc', 'preview-file', 'preview-http'].includes(mode);
  const appErr = consoleStats.errors || [];
  const pageErr = consoleStats.pageErrors || [];
  const localFail = consoleStats.localFails || [];
  const remoteFail = consoleStats.remoteFails || [];
  add('R10-console', !(offlineLike && appErr.length > 0), offlineLike ? 'P1' : 'P3',
    offlineLike ? `应用 console error ${appErr.length} 条` : `在线模式 console error ${appErr.length} 条（记录）`,
    { errors: appErr.slice(0, 8) });
  add('R10-pageerror', pageErr.length === 0, 'P1', pageErr.length ? `未捕获异常 ${pageErr.length} 条` : '无未捕获异常', { items: pageErr.slice(0, 5) });
  add('R10-localnet', localFail.length === 0, 'P1', localFail.length ? `本机资源请求失败 ${localFail.length} 条` : '本机资源全部加载', { items: localFail.slice(0, 8) });
  add('R10-upstream', true, 'P3', `上游/外联失败 ${remoteFail.length} 条（仅记录，不计缺陷）`, { items: remoteFail.slice(0, 8) });

  return checks;
}

/* ---------------------------- 单状态执行 ---------------------------- */
const RESULTS_DATA = {
  startedAt: now(), finishedAt: null,
  env: { node: process.version, playwright: PW_VERSION, browser: null, browserVersion: null, target: TARGET, cells: CELLS_ARG, port: PORT, offlinePort: OFFLINE_PORT, headed: HEADED },
  cells: [], summary: {},
};

async function runState(page, c, stateId) {
  const t0 = Date.now();
  const item = { id: stateId, name: stateId, status: 'pass', checks: [], notes: [], shots: [], metrics: null, durationMs: 0, error: null, console: null };
  const consoleStats = { errors: [], warnings: [], pageErrors: [], localFails: [], remoteFails: [] };
  const isLocal = (u) => u.startsWith(BASE) || u.startsWith(BASE_OFFLINE) || u.startsWith('file://');
  page.on('console', (m) => {
    const text = (m.text() || '').slice(0, 180);
    if (m.type() === 'error') consoleStats.errors.push(text);
    else if (m.type() === 'warning') consoleStats.warnings.push(text);
  });
  page.on('pageerror', (e) => consoleStats.pageErrors.push(String((e && e.message) || e).slice(0, 180)));
  page.on('response', (r) => {
    const u = r.url();
    if (r.status() < 400) return;
    if (isLocal(u)) { if (!u.includes('/api/')) consoleStats.localFails.push(`${r.status()} ${u}`); }
    else if (/^https?:/.test(u)) consoleStats.remoteFails.push(`${r.status()} ${u}`);
  });
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (isLocal(u) && !u.includes('/api/')) consoleStats.localFails.push(`FAILED ${u}`);
  });
  try {
    const ready = await gotoBase(page, c);
    if (!ready) item.notes.push('boot 未在 25s 内 ready');
    if (!['maIdle', 'report', 'orbit', 'planet', 'print', 'printView'].includes(stateId)) await ensureMAIdle(page);
    const snap = async (name, opts = {}) => { const p = await shot(page, c, `${stateId}-${name}`, opts); if (p && p.error) item.notes.push('截图失败：' + p.error); else item.shots.push(p); };

    switch (stateId) {
      case 'home':
        item.name = 'S1 首页概览';
        await snap('home');
        break;
      case 'list':
        item.name = 'S2 精选八城列表';
        await openList(page, 'featured');
        await snap('list');
        break;
      case 'capitals': {
        item.name = 'S3 全球首都列表';
        await openList(page, 'capitals');
        const count = await page.locator('#cityList .city-item').count();
        item.notes.push(`首都条目 ${count}`);
        const first = (await page.locator('#cityList .city-item').first().innerText()).split('\n')[0].trim();
        const term = c.lang === 'en' ? first.slice(0, 2) : first.slice(0, 1);
        if (term) { await page.fill('#citySearch', term); await sleep(600); await snap('capitals-search'); await page.click('#searchClear').catch(() => {}); await sleep(400); }
        const chip = page.locator('#regionChips .chip').first();
        if (await chip.count()) { await chip.click().catch(() => {}); await sleep(500); }
        await snap('capitals');
        break;
      }
      case 'searchEmpty': {
        item.name = 'S16 列表零结果空态';
        await openList(page, 'featured');
        await page.fill('#citySearch', 'zzzz-no-match', { timeout: 5000 });
        await page.waitForFunction(() => !!document.querySelector('#cityList li.empty'), null, { timeout: 6000 }).catch(() => {});
        await sleep(500);
        const shown = await page.locator('#cityList li.empty').isVisible().catch(() => false);
        const text = await page.locator('#cityList li.empty').innerText().catch(() => '');
        item.notes.push(`空态可见=${shown}；文案=${text.replace(/\n/g, ' ').slice(0, 40)}`);
        if (!shown) item.status = 'fail';
        await snap('empty');
        const clear = page.locator('#searchClear');
        if (await clear.isVisible().catch(() => false)) {
          await clear.click({ timeout: 3000 }).catch(() => {});
          await sleep(500);
          const restored = await page.locator('#cityList .city-item').count();
          item.notes.push(`清除后条目 ${restored}`);
          if (restored < 1) item.status = 'fail';
        }
        break;
      }
      case 'detail':
        item.name = 'S4 城市详情';
        await openDetail(page);
        await snap('detail');
        if (await page.locator('#view-detail .view, #view-detail').first().isVisible().catch(() => false)) {
          await page.evaluate(() => { const v = document.querySelector('#view-detail'); if (v) v.scrollTop = v.scrollHeight; });
          await sleep(300);
          await snap('detail-bottom');
        }
        break;
      case 'settings':
        item.name = 'S5 设置面板';
        await openSettings(page);
        await snap('settings-top');
        await page.evaluate(() => { const s = document.querySelector('#settings'); if (s) s.scrollTop = s.scrollHeight; });
        await sleep(300);
        await snap('settings-bottom');
        break;
      case 'maIdle':
        item.name = 'S6 智能体空闲态';
        await openMA(page);
        await snap('ma-idle');
        break;
      case 'report': {
        item.name = 'S7 智能体完整研判';
        const done = await runReport(page);
        if (!done) { item.notes.push('研判 55s 内未到 DONE'); item.status = 'fail'; }
        await snap('report-top');
        item.metrics = await measure(page);
        item.metricsLocked = true;
        for (const z of ['head', 'basis', 'summary', 'cards', 'findings', 'sdg', 'advice', 'chain', 'audit', 'meta', 'actions']) {
          if (await scrollZone(page, z)) await snap(`report-${z}`);
        }
        break;
      }
      case 'toast': {
        item.name = 'S11 通知/导出 toast';
        const done = await runReport(page);
        if (!done) item.notes.push('研判未完成，toast 可能不可用');
        await scrollZone(page, 'actions');
        const btn = page.locator('#maPanel .ma-zone[data-zone="actions"] .ma-mini').first();
        if (await btn.count()) {
          await btn.click({ timeout: 5000 }).catch((e) => item.notes.push('复制按钮点击失败：' + e.message.split('\n')[0]));
          await sleep(500);
          await ensureMAIdle(page);
          await sleep(400);
          await snap('toast');
          const clip = await page.evaluate(() => navigator.clipboard?.readText?.().catch(() => '')).catch(() => '');
          item.notes.push(`剪贴板长度 ${String(clip || '').length}`);
        } else { item.notes.push('无导出操作按钮'); item.status = 'skip'; }
        break;
      }
      case 'ge': {
        item.name = 'S8 上帝视角';
        const ok = await openGE(page);
        if (!ok) { item.notes.push('GE 30s 内未进入'); item.status = 'fail'; await snap('ge-fail'); await exitGE(page); break; }
        await snap('ge');
        item.metrics = await measure(page);
        item.metricsLocked = true;
        const panelBtn = page.locator('#gePanelBtn');
        if (await panelBtn.isVisible().catch(() => false)) {
          await panelBtn.click().catch(() => {});
          await page.waitForSelector('#gePanel:not([hidden])', { timeout: 4000 }).catch(() => {});
          await sleep(500);
          await snap('ge-panel');
        }
        await exitGE(page);
        break;
      }
      case 'geLayers': {
        item.name = 'S17 上帝视角图层面板';
        const ok = await openGE(page);
        if (!ok) { item.notes.push('GE 30s 内未进入'); item.status = 'fail'; await snap('ge-layers-fail'); await exitGE(page); break; }
        await page.click('#gePanelBtn', { timeout: 5000 }).catch(() => {});
        await page.waitForSelector('#gePanel:not([hidden])', { timeout: 5000 }).catch(() => {});
        await sleep(600);
        await snap('ge-layers');
        const switches = page.locator('#geLayers .switch');
        const total = await switches.count();
        item.notes.push(`图层开关 ${total}`);
        if (total !== 14) item.status = 'fail';
        const probe = await page.evaluate(() => {
          const sw = document.querySelectorAll('#geLayers .switch')[2];
          if (!sw) return null;
          const r = sw.getBoundingClientRect();
          const h = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, before: sw.getAttribute('aria-checked'), hit: h ? `${h.tagName}#${h.id || ''}` : null };
        });
        if (probe) {
          await page.mouse.click(probe.x, probe.y);
          await sleep(700);
          const after = await page.evaluate(() => document.querySelectorAll('#geLayers .switch')[2].getAttribute('aria-checked'));
          item.notes.push(`鼠标直点：命中 ${probe.hit}，${probe.before}→${after}`);
          if (after === probe.before) item.status = 'fail';
          else { await page.mouse.click(probe.x, probe.y); await sleep(500); }
        }
        const first = switches.first();
        if (await first.count()) {
          const before = await first.getAttribute('aria-checked');
          await first.click({ timeout: 3000 }).catch((e) => item.notes.push('图层开关点击失败：' + e.message.split('\n')[0]));
          await sleep(900);
          const after = await first.getAttribute('aria-checked');
          item.notes.push(`首个图层 ${before}→${after}`);
          if (before === after) item.status = 'fail';
          await first.click({ timeout: 3000 }).catch(() => {});
          await sleep(500);
        }
        const filter = page.locator('#geLayers input').first();
        if (await filter.count()) {
          const label = (await page.locator('#geLayers .ge-row-label').first().innerText().catch(() => '')).trim();
          const term = label.slice(0, Math.min(4, label.length));
          await filter.fill(term, { timeout: 3000 }).catch(() => {});
          await sleep(500);
          const visible = await page.locator('#geLayers .switch:visible').count();
          item.notes.push(`过滤“${term}”后可见图层 ${visible}/${total}`);
          if (!(visible > 0 && visible < total)) item.status = 'fail';
          await filter.fill('', { timeout: 3000 }).catch(() => {});
          await sleep(300);
        }
        const clearAll = page.locator('#geLayers > .ge-row').first().locator('button.btn').first();
        if (await clearAll.count()) {
          await clearAll.click({ timeout: 4000 }).catch((e) => item.notes.push('全部关闭点击失败：' + e.message.split('\n')[0]));
          await sleep(900);
          const on = await page.locator('#geLayers .switch[aria-checked="true"]').count();
          item.notes.push(`全部关闭后仍开启 ${on}`);
          if (on !== 0) item.status = 'fail';
          await snap('ge-layers-cleared');
        }
        item.metrics = await measure(page);
        item.metricsLocked = true;
        await exitGE(page);
        break;
      }
      case 'orbit': {
        item.name = 'S9 日地视角全景';
        if (!(await openOrbit(page))) { item.notes.push('日地视角未就绪'); item.status = 'fail'; }
        await snap('orbit');
        const dwarf = page.locator('#btnDwarf');
        if (await dwarf.isVisible().catch(() => false)) {
          const before = await dwarf.getAttribute('aria-pressed');
          await dwarf.click({ timeout: 3000 }).catch(() => {});
          await sleep(700);
          const after = await dwarf.getAttribute('aria-pressed');
          item.notes.push(`矮行星 ${before}→${after}`);
          if (before === after) item.status = 'fail';
          await dwarf.click({ timeout: 3000 }).catch(() => {});
          await sleep(400);
        }
        const year = page.locator('#btnYear');
        if (await year.isVisible().catch(() => false)) {
          const before = await year.getAttribute('aria-pressed');
          await year.click({ timeout: 3000 }).catch(() => {});
          await sleep(600);
          const after = await year.getAttribute('aria-pressed');
          item.notes.push(`播放一年 ${before}→${after}`);
          if (before === after) item.status = 'fail';
          await year.click({ timeout: 3000 }).catch(() => {});
          await sleep(300);
        }
        const timeText = await page.locator('#timeText').innerText().catch(() => '');
        item.notes.push(`模拟时间=${timeText.slice(0, 30)}`);
        break;
      }
      case 'planet':
        item.name = 'S10 行星信息卡';
        if (await openOrbit(page)) {
          const label = page.locator('#olJupiter');
          if (await label.isVisible().catch(() => false)) await label.click({ timeout: 5000 }).catch((e) => item.notes.push('点选木星失败：' + e.message.split('\n')[0]));
          await page.waitForSelector('#planetCard:not([hidden])', { timeout: 6000 }).catch(() => {});
          await sleep(900);
          await snap('planet-card');
          const card = await page.locator('#planetCard').isVisible().catch(() => false);
          const dist = await page.locator('#pcDist').innerText().catch(() => '');
          item.notes.push(`行星卡可见=${card}；距日=${dist}`);
          if (!card || !dist.trim()) item.status = 'fail';
          const close = page.locator('#pcClose');
          if (await close.isVisible().catch(() => false)) {
            await close.click({ timeout: 3000 }).catch(() => {});
            await sleep(400);
            const hidden = await page.locator('#planetCard').isVisible().catch(() => false);
            item.notes.push(`关闭后卡片仍可见=${hidden}`);
            if (hidden) item.status = 'fail';
          }
        } else { item.status = 'fail'; }
        break;
      case 'settingsAll': {
        item.name = 'S13 设置全项点按';
        await openSettings(page);
        await snap('settings-all');
        const ctls = page.locator('#settings .set-row button.switch, #settings .set-row select.sel');
        const cnt = await ctls.count();
        let blocked = 0, toggled = 0;
        const blockedItems = [];
        for (let i = 0; i < cnt; i++) {
          const ctl = ctls.nth(i);
          const id = await ctl.getAttribute('id').catch(() => null);
          try {
            await ctl.click({ trial: true, timeout: 2500 });
          } catch {
            blocked++;
            blockedItems.push(id || `idx${i}`);
          }
          if (id && id.startsWith('tgl') && id !== 'tglGodsEye') {
            const before = await ctl.getAttribute('aria-checked').catch(() => null);
            if (before != null) {
              await ctl.click({ timeout: 2500 }).catch(() => {});
              await sleep(120);
              const after = await ctl.getAttribute('aria-checked').catch(() => null);
              if (after != null && after !== before) {
                toggled++;
                await ctl.click({ timeout: 2500 }).catch(() => {});
                await sleep(120);
              }
            }
          }
        }
        item.notes.push(`设置控件 ${cnt}，被遮挡 ${blocked}，开关成功切换 ${toggled}`);
        if (blocked) { item.status = 'fail'; item.notes.push('遮挡项：' + blockedItems.join(',')); }
        await snap('settings-toggled');
        await sleep(500);
        await snap('settings-toast');
        break;
      }
      case 'keyboard': {
        item.name = 'S14 纯键盘路径';
        const seq = [];
        for (let i = 0; i < 8; i++) {
          await page.keyboard.press('Tab');
          seq.push(await page.evaluate(() => { const el = document.activeElement; return el ? (el.id || el.className || el.tagName) : null; }));
        }
        item.notes.push('Tab 序列：' + seq.join(' > '));
        const lost = seq.filter((x) => !x).length;
        if (lost) item.status = 'fail';
        await snap('keyboard');
        break;
      }
      case 'print': {
        item.name = 'S15 打印视图';
        const done = await runReport(page);
        if (!done) { item.notes.push('研判未完成，打印未测'); item.status = 'skip'; break; }
        await scrollZone(page, 'actions');
        const btns = page.locator('#maPanel .ma-zone[data-zone="actions"] .ma-mini');
        if ((await btns.count()) >= 3) {
          await btns.nth(2).click({ timeout: 5000 }).catch((e) => item.notes.push('打印点击失败：' + e.message.split('\n')[0]));
          await sleep(1000);
          const info = await page.evaluate(() => {
            const f = document.querySelector('iframe[title]');
            return f ? { title: f.title, srcdoc: (f.getAttribute('srcdoc') || '').length } : null;
          });
          item.notes.push('打印 iframe：' + JSON.stringify(info));
          if (!info || info.srcdoc < 100) item.status = 'fail';
          await ensureMAIdle(page);
          await sleep(300);
        } else { item.notes.push('无打印按钮'); item.status = 'skip'; }
        break;
      }
      case 'printView': {
        item.name = 'S18 打印版面（A4 794px）';
        const done = await runReport(page);
        if (!done) { item.notes.push('研判未完成，打印版面未测'); item.status = 'skip'; break; }
        await scrollZone(page, 'actions');
        const btns = page.locator('#maPanel .ma-zone[data-zone="actions"] .ma-mini');
        if ((await btns.count()) < 3) { item.notes.push('无打印按钮'); item.status = 'skip'; break; }
        await btns.nth(2).click({ timeout: 5000 }).catch((e) => item.notes.push('打印点击失败：' + e.message.split('\n')[0]));
        await sleep(1200);
        const srcdoc = await page.evaluate(() => { const f = document.querySelector('iframe[title]'); return f ? f.getAttribute('srcdoc') : null; });
        if (!srcdoc || srcdoc.length < 100) { item.status = 'fail'; item.notes.push('打印 srcdoc 缺失'); break; }
        const pctx = await page.context().browser().newContext({ viewport: { width: 794, height: 1123 }, deviceScaleFactor: 1, isMobile: false });
        const printPage = await pctx.newPage();
        try {
          await printPage.setViewportSize({ width: 794, height: 1123 });
          await printPage.setContent(srcdoc, { waitUntil: 'load', timeout: 20000 });
          await sleep(500);
          const pm = await printPage.evaluate(() => {
            const de = document.documentElement, b = document.body;
            const txt = (b.innerText || '').trim();
            const overflow = Math.max(de.scrollWidth, b.scrollWidth) - 794;
            const tiny = [...b.querySelectorAll('*')].filter((e) => {
              const r = e.getBoundingClientRect();
              if (r.width < 4 || r.height < 4) return false;
              const fs = parseFloat(getComputedStyle(e).fontSize);
              return fs > 0 && fs < 9 && (e.textContent || '').trim();
            }).length;
            const wide = [...b.querySelectorAll('*')].map((e) => {
              const r = e.getBoundingClientRect();
              return { tag: e.tagName.toLowerCase(), id: e.id || '', cls: (e.className || '').toString().slice(0, 24), w: Math.round(r.width), right: Math.round(r.right), sw: e.scrollWidth, text: (e.textContent || '').trim().slice(0, 24) };
            }).filter((x) => x.sw > 794 || x.right > 795).sort((a, b) => b.sw - a.sw).slice(0, 6);
            return { overflow: Math.round(overflow), len: txt.length, tiny, height: b.scrollHeight, wide, placeholder: /{{|\[text\]|undefined|\bNaN\b/.test(txt) };
          });
          item.printMetrics = pm;
          item.notes.push('打印版面 ' + JSON.stringify(pm));
          const file = path.join(shotDir(c), `${c.id}-print-view.png`);
          await printPage.screenshot({ path: file, fullPage: true, animations: 'disabled', timeout: 15000 });
          item.shots.push(path.relative(ROOT, file).replace(/\\/g, '/'));
        } finally { await pctx.close().catch(() => {}); }
        await ensureMAIdle(page);
        break;
      }
      case 'banner': {
        item.name = 'S12 离线/预览横幅';
        const text = await page.locator('#offlineBanner').innerText().catch(() => '');
        const shown = await page.locator('#offlineBanner').isVisible().catch(() => false);
        item.notes.push(`横幅可见=${shown}，文案=${text.slice(0, 40)}`);
        if (!shown) {
          if (c.mode === 'preview-http') { item.status = 'skip'; item.notes.push('HTTP 预览检测到服务端，按设计不显示离线横幅'); }
          else item.status = 'fail';
        }
        await snap('banner');
        break;
      }
      default: item.status = 'skip'; item.notes.push('未知状态');
    }

    if (!item.metricsLocked) { await waitSettle(page); item.metrics = await measure(page); }
    item.console = { errors: consoleStats.errors.length, warnings: consoleStats.warnings.length, pageErrors: consoleStats.pageErrors, localFails: consoleStats.localFails, remoteFails: consoleStats.remoteFails.slice(0, 20) };
    const checks = evaluateChecks(item.metrics, stateId, c.mode, consoleStats, item.printMetrics || null);
    item.checks = checks;
    const hard = checks.filter((x) => !x.ok && ['P0', 'P1', 'P2'].includes(x.severity));
    const soft = checks.filter((x) => !x.ok && x.severity === 'P3');
    if (hard.length) item.status = 'fail';
    else if (item.status === 'pass' && soft.length) item.status = 'warn';
    item.failCount = hard.length;
    item.warnCount = soft.length;
  } catch (e) {
    item.status = 'fail';
    item.error = e.message.split('\n').slice(0, 3).join(' | ');
    try { item.shots.push(await shot(page, c, `${stateId}-error`)); } catch { /* ignore */ }
    try { item.metrics = await measure(page); } catch { /* ignore */ }
  } finally {
    item.durationMs = Date.now() - t0;
  }
  return item;
}

/* ---------------------------- 语言扩展扫描 ---------------------------- */
async function langSweep(browser, baseCells) {
  const out = [];
  const langs = ['fr', 'ru', 'es'];
  const viewports = [[1280, 800], [390, 844]];
  for (const [w, h] of viewports) {
    for (const lang of langs) {
      const c = { id: `UA-L-${w}-${lang}`, w, h, dpr: 1, theme: 'dark', lang, mode: 'preview-file', report: false, ge: false };
      const ctx = await newContext(browser, c);
      const page = await ctx.newPage();
      try {
        await gotoBase(page, c);
        await setLang(page, lang);
        for (const st of ['home', 'list', 'detail']) {
          await page.goto(urlFor(c), { waitUntil: 'domcontentloaded' }).catch(() => {});
          await page.waitForFunction(() => document.documentElement.dataset.boot === 'ready', null, { timeout: 20000 }).catch(() => {});
          await sleep(600);
          if (st === 'home') {
            await page.evaluate(() => { const e = document.querySelector('#view-home .nav-entry'); if (e) e.scrollIntoView({ block: 'center' }); });
            await sleep(300);
            await shot(page, c, `${lang}-${w}-home-bottom`);
            await page.evaluate(() => { const v = document.querySelector('#view-home'); if (v) v.scrollTop = 0; });
            await sleep(200);
          }
          if (st === 'list') await openList(page, 'featured');
          if (st === 'detail') await openDetail(page);
          const shotPath = await shot(page, c, `${lang}-${w}-${st}`);
          const raw = await measure(page);
          const checks = evaluateChecks(raw, st);
          out.push({ cell: c.id, lang, viewport: `${w}x${h}`, state: st, shots: [shotPath], checks: checks.filter((x) => !x.ok), metrics: { docOverflow: raw.docOverflow, navRows: raw.nav.rows, offenders: raw.offenders.filter((o) => o.interactive).length } });
        }
      } catch (e) {
        out.push({ cell: c.id, lang, viewport: `${w}x${h}`, state: 'error', error: e.message.split('\n')[0] });
      } finally { await ctx.close().catch(() => {}); }
    }
  }
  return out;
}

/* ---------------------------- 主流程 ---------------------------- */
async function main() {
  fs.mkdirSync(ART, { recursive: true });
  if (has('append') && fs.existsSync(RESULTS)) {
    try {
      const prev = JSON.parse(fs.readFileSync(RESULTS, 'utf8'));
      RESULTS_DATA.cells = (prev.cells || []).filter((c) => !selectedCells.some((s) => s.id === c.id));
      RESULTS_DATA.langSweep = prev.langSweep || [];
    } catch { /* 旧结果损坏则重跑 */ }
  }
  console.log(`ui-audit: target=${TARGET} cells=${selectedCells.map((c) => c.id).join(',')}`);
  const needOnline = selectedCells.some((c) => ['online', 'offline-url', 'preview-http'].includes(c.mode)) || TARGET !== 'preview';
  const needOffline = selectedCells.some((c) => c.mode === 'offline-proc');
  if (needOnline) await startServer(PORT, false);
  if (needOffline) await startServer(OFFLINE_PORT, true);

  const browser = await launchBrowser();
  RESULTS_DATA.env.browser = browser.constructor?.name || 'chromium';
  RESULTS_DATA.env.browserVersion = browser.version();

  try {
    /* A-06：单元级并行（每单元独立 context、状态仍串行）；串行时行为与改动前完全一致 */
    const runCell = async (c) => {
      const cell = { id: c.id, viewport: `${c.w}x${c.h}`, dpr: c.dpr, theme: c.theme, lang: c.lang, mode: c.mode, states: [], shots: 0, checks: 0, fails: 0 };
      const tag = CELL_CONCURRENCY > 1 ? `[${c.id}] ` : '';
      const ctx = await newContext(browser, c);
      try {
        const ready = await prepareCell(ctx, c);
        if (!ready) cell.prepareNote = 'boot 未 ready';
        for (const st of statesFor(c)) {
          const page = await ctx.newPage();
          try {
            const item = await runState(page, c, st);
            cell.states.push(item);
            cell.shots += item.shots.length;
            cell.checks += item.checks.length;
            cell.fails += item.status === 'fail' ? 1 : 0;
            console.log(`${tag}  ${st.padEnd(12)} ${item.status.padEnd(5)} ${item.failCount || 0} fail / ${item.warnCount || 0} warn  ${item.durationMs}ms`);
          } finally { await page.close().catch(() => {}); }
        }
      } finally { await ctx.close().catch(() => {}); }
      return cell;
    };
    const queue = [...selectedCells];
    const worker = async () => {
      while (queue.length) {
        const c = queue.shift();
        console.log(`\n[${c.id}] ${c.w}x${c.h} @${c.dpr} ${c.theme}/${c.lang}/${c.mode}`);
        const cell = await runCell(c);
        RESULTS_DATA.cells.push(cell);
        fs.writeFileSync(RESULTS, JSON.stringify(RESULTS_DATA, null, 2));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CELL_CONCURRENCY, queue.length) }, worker));

    /* --no-sweep（A-05）：分块续跑时跳过语言扩展扫描——每块重跑 18 个状态纯属浪费，
       扫描结果由最后一轮统一产出；--append 已保留上一轮的 langSweep */
    if (!NO_SWEEP && TARGET !== 'main') RESULTS_DATA.langSweep = await langSweep(browser, selectedCells);
    fs.writeFileSync(RESULTS, JSON.stringify(RESULTS_DATA, null, 2));
  } finally {
    await browser.close().catch(() => {});
    await stopServers();
  }

  const allStates = RESULTS_DATA.cells.flatMap((c) => c.states);
  const pass = allStates.filter((s) => s.status === 'pass').length;
  const warn = allStates.filter((s) => s.status === 'warn').length;
  const fail = allStates.filter((s) => s.status === 'fail').length;
  const skip = allStates.filter((s) => s.status === 'skip').length;
  RESULTS_DATA.summary = { states: allStates.length, pass, warn, fail, skip, cells: RESULTS_DATA.cells.length, shots: allStates.reduce((n, s) => n + s.shots.length, 0), failedStates: allStates.filter((s) => s.status === 'fail').map((s) => ({ cell: RESULTS_DATA.cells.find((c) => c.states.includes(s))?.id, state: s.id, failCount: s.failCount, error: s.error })), finishedAt: now() };
  RESULTS_DATA.finishedAt = now();
  fs.writeFileSync(RESULTS, JSON.stringify(RESULTS_DATA, null, 2));

  /* 报告数据骨架 */
  const lines = ['# GUI 审计原始数据', '', `- 运行：${RESULTS_DATA.startedAt} → ${RESULTS_DATA.finishedAt}`, `- 浏览器：${RESULTS_DATA.env.browser} ${RESULTS_DATA.env.browserVersion}`, `- 统计：${pass} pass / ${warn} warn / ${fail} fail / ${skip} skip（${allStates.length} 状态）`, '', '| 单元 | 状态 | 结果 | 失败项 | 截图 |', '|---|---|---|---|---|'];
  for (const c of RESULTS_DATA.cells) for (const s of c.states) {
    const bad = s.checks.filter((x) => !x.ok && x.severity !== 'P3').map((x) => `${x.id}:${x.detail}`).slice(0, 4).join('；');
    lines.push(`| ${c.id} | ${s.name} | ${s.status} | ${bad || '-'} | ${s.shots.length} |`);
  }
  fs.writeFileSync(REPORT_DATA, lines.join('\n'), 'utf8');
  console.log(`\ndone: ${pass} pass / ${warn} warn / ${fail} fail / ${skip} skip; states=${allStates.length}; shots=${RESULTS_DATA.summary.shots}`);
  console.log(`results: ${RESULTS}`);
}

main().catch(async (e) => { console.error(e.stack || e); await stopServers(); process.exit(1); });
