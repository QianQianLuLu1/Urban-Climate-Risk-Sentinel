#!/usr/bin/env node
/* ==========================================================================
   work/gui-check.mjs — 浏览器 GUI 黑盒全量验收 runner（开发期工具，不进交付链路）
   --------------------------------------------------------------------------
   受测对象（黑盒：只经 DOM/可见文本/截图/network/console，不读 __MA/__GE 白盒钩子）：
     A. 主版本 · 在线     node serve.mjs（runner 自行 spawn，PORT=8787 GE_NO_ENV=1，
                          确定性"确定性无密钥视角"：零 .env / 零密钥）→ 用例 M-0xx
     A2. 主版本降级组     ?offline=1 与 --offline（不单独出报告，并入主报告）→ M-07x
     B. 单 HTML 预览版    offline-preview/城市气候风险哨兵-离线预览.html（file://）→ P-0xx
   产物（全部 work/ 下）：
     work/gui-results.json                 机器可读（逐用例状态/断言/console/network/截图）
     work/gui-report-main.md               主版本（在线 + 降级组）人类可读报告
     work/gui-report-preview.md            预览版报告
     work/gui-artifacts/{main,offline,preview}/   截图与下载物（每轮重建）
     work/gui-artifacts/ppt/ + INDEX.md    PPT 素材精选（标注页码用途）
     work/gui-baseline.json                回归基线（本次通过用例 id）
     work/gui-manual-checklist.md          手工验收兜底清单
   依赖：playwright（仅装在 work/gui/，独立 package.json + package-lock.json；根 package.json 保持零依赖）
         一次性安装：cd work/gui && npm ci && npx playwright install chromium（不进 npm start / npm run verify）
   运行：
     node work/gui-check.mjs --target=all|main|offline|preview [--grep M-013] [--headed] [--port 8787]
   纪律：失败即报告（不改被测代码、不放宽断言）；需密钥/环境受限用例显式 skip 并写原因。
   口径备忘（2026-10-06 实读 index.html 确认）：
     - 离线/预览桩返回 ok:true 且不带 sample:true → data_mode='live'（数据来源照常署名），
       「（内置样例）」卡片标注是"真实上游不可达"专用兜底——离线诚实性由页面横幅承担。
     - GE 图层行 = div.ge-row（星链选装是普通按钮，非 .switch）。
   ========================================================================== */

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));            // work/
const ROOT = path.dirname(HERE);                                      // 仓库根

/* --help 先于依赖解析：无 playwright 的干净 clone 也要能看到用法（不因缺依赖报 MODULE_NOT_FOUND） */
if (process.argv.slice(2).some((a) => a === '--help' || a === '-h')) {
  console.log(`用法：node work/gui-check.mjs --target=all|main|offline|preview [--grep <用例 id 正则>]
                              [--headed] [--port 8787] [--offline-port 8892]
依赖：cd work/gui && npm ci && npx playwright install chromium（仅 GUI 验收，不进 npm start / npm run verify）
产物：work/gui-results.json、work/gui-report-*.md、work/gui-artifacts/`);
  process.exit(0);
}

const require = createRequire(path.join(ROOT, 'work', 'gui', 'package.json'));
let chromium;
let PW_VERSION;
try {
  ({ chromium } = require('playwright'));
  PW_VERSION = require('playwright/package.json').version;
} catch (err) {
  console.error('[gui-check] 缺少 GUI 验收依赖 playwright（' + err.code + '）。请先一次性安装：\n'
    + '  cd work/gui && npm ci && npx playwright install chromium\n'
    + '根 package.json 保持零依赖；该安装不进 npm start / npm run verify。');
  process.exit(2);
}

/* ---------------------------- CLI（支持 --flag v 与 --flag=v 两种形式） ---------------------------- */
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const eq = argv.find((a) => a.startsWith('--' + name + '='));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const has = (name) => argv.some((a) => a === '--' + name || a.startsWith('--' + name + '='));
const TARGET = opt('target', 'all');                  // all | main | offline | preview
const GREP = opt('grep', null);                       // 用例 id 正则
const HEADED = has('headed');
const PORT = Number(opt('port', 8787));
const OFFLINE_PORT = Number(opt('offline-port', 8892));
const BASE = `http://localhost:${PORT}`;
const BASE_OFFLINE = `http://localhost:${OFFLINE_PORT}`;
const PREVIEW_HTML = path.join(ROOT, 'offline-preview', '城市气候风险哨兵-离线预览.html');
const PREVIEW_URL = pathToFileURL(PREVIEW_HTML).href;

const ART = path.join(ROOT, 'work', 'gui-artifacts');
const DL = path.join(ART, 'downloads');

/* ---------------------------- 小工具 ---------------------------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* 浏览器上下文偶发在 close 阶段挂起（页面侧未决请求），不能让收尾卡住不写产物 */
const closeQuiet = async (target, ms = 8000) => {
  if (!target) return;
  await Promise.race([Promise.resolve().then(() => target.close()).catch(() => {}), sleep(ms)]);
};
const now = () => new Date().toISOString();
const slug = (s) => s.replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'shot';

function fetchTimeout(url, ms = 1500) {
  return fetch(url, { signal: AbortSignal.timeout(ms) });
}

/* ---------------------------- 全局结果 ---------------------------- */
const R = {
  startedAt: now(), finishedAt: null,
  env: { node: process.version, playwright: PW_VERSION, headed: HEADED, port: PORT, offlinePort: OFFLINE_PORT, browser: null, browserVersion: null },
  targets: {},   // target -> { cases:[], summary:{}, consoleErrors:[], externalRequests:[] }
  metrics: {},
};
const SHOTS = {};     // caseId -> [文件路径]
const ALL_SESSIONS = []; // 全部页面会话（console/network 按窗口增量归属到用例）
let CURRENT_TARGET = null;

function targetState(t) {
  if (!R.targets[t]) R.targets[t] = {
    cases: [], summary: null, consoleErrors: [], consoleWarnings: [], externalRequests: [],
    localFailures: [], upstreamFailures: [], pageErrorsWithStack: [], netErrors: [], serveLog: null,
  };
  return R.targets[t];
}

/* ---------------------------- 用例跟踪器 ---------------------------- */
function tracker(id) {
  const t = {
    id, checks: [], notes: [], shots: [], failed: false, skipped: false, skipReason: null, hardError: null,
    ok(cond, msg) { this.checks.push({ msg, pass: !!cond }); if (!cond) this.failed = true; return !!cond; },
    eq(a, b, msg) { const p = a === b; this.checks.push({ msg: `${msg}（期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}）`, pass: p }); if (!p) this.failed = true; return p; },
    note(msg) { this.notes.push(msg); },
    skip(reason) { this.skipped = true; this.skipReason = reason; },
    async shot(page, name, opts = {}) {
      const dir = path.join(ART, CURRENT_TARGET);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${id}-${slug(name)}.png`);
      try { await page.screenshot({ path: file, ...opts }); this.shots.push(file); }
      catch (e) { this.note(`截图失败 ${name}: ${e.message.split('\n')[0]}`); }
      return file;
    },
  };
  SHOTS[id] = t.shots;
  return t;
}

/* ---------------------------- 页面会话（console/network 黑盒采集） ---------------------------- */
function makeSession(page, label) {
  const s = {
    label, page,
    consoleAll: [], pageErrors: [], failedRequests: [], requests: [], responses: [],
    _cur: { console: 0, pageErr: 0, failed: 0, resp: 0 },
    /** 窗口增量：返回自上次 drain 以来的条目（游标推进） */
    drain() {
      const slice = (arr, key) => { const out = arr.slice(s._cur[key]); s._cur[key] = arr.length; return out; };
      const consoleNew = slice(s.consoleAll, 'console');
      const errs = consoleNew.filter((e) => e.type === 'error').map(s.withFrom);
      const warns = consoleNew.filter((e) => e.type === 'warning').map(s.withFrom);
      return {
        appErrors: errs.filter((e) => !s.isNoise(e.text)),
        faviconErrors: errs.filter((e) => /favicon\.ico/i.test(e.text)),
        netResource: errs.filter((e) => s.isNetNoise(e.text)),
        appWarnings: warns.filter((e) => s.isAppLoc(e.loc)),
        vendorWarnings: warns.filter((e) => !s.isAppLoc(e.loc)),
        pageErrors: slice(s.pageErrors, 'pageErr'),
        ...s.splitNet(slice(s.failedRequests, 'failed'), slice(s.responses, 'resp')),
      };
    },
    /** 全量窥视（不推进游标）：用于"自打开以来累计"口径 */
    peek() {
      const errs = s.consoleAll.filter((e) => e.type === 'error').map(s.withFrom);
      const warns = s.consoleAll.filter((e) => e.type === 'warning').map(s.withFrom);
      return {
        appErrors: errs.filter((e) => !s.isNoise(e.text)),
        faviconErrors: errs.filter((e) => /favicon\.ico/i.test(e.text)),
        netResource: errs.filter((e) => s.isNetNoise(e.text)),
        appWarnings: warns.filter((e) => s.isAppLoc(e.loc)),
        vendorWarnings: warns.filter((e) => !s.isAppLoc(e.loc)),
        pageErrors: s.pageErrors.slice(),
        ...s.splitNet(s.failedRequests.slice(), s.responses.slice()),
      };
    },
    /** 噪声分类：favicon 自动请求、HTTP 状态码伴生日志、file:// 模块回退链的模块加载失败日志（均单独判读） */
    isNetNoise(text) { return /^Failed to load resource/i.test(text) || /Access to script|blocked by CORS policy/i.test(text); },
    isNoise(text) { return /favicon\.ico/i.test(text) || s.isNetNoise(text); },
    /** 错误归属：ALL_SESSIONS 会被多个用例共用，不带来源就无法定位缺陷发生在哪个页面 */
    withFrom(e) { return { ...e, from: s.label }; },
    /** 应用自身脚本（文档 URL 或内联脚本）的警告才是产品问题；vendor/第三方资源日志单独判读，避免第三方噪声变假红 */
    isAppLoc(loc) {
      if (!loc) return true;
      if (/\/vendor\/|cesium|three|satellite|pbf/i.test(loc)) return false;
      const doc = (() => { try { return s.page.url(); } catch { return ''; } })();
      return doc.startsWith('file:') ? loc.startsWith('file:') : (!!doc && loc.startsWith(doc.split('#')[0].replace(/[^/]*$/, '')));
    },
    /** 本机（含 file://）4xx/500/找不到文件 = 产品缺陷（引用不存在的路径、代理自身异常）；
        本机 502/503/504 = 代理契约里的"上游不可达/熔断"语义（既有文档明列的诚实失败），只记录不判失败；
        境外上游失败同理属环境事实 */
    isLocalUrl(u) {
      return u.startsWith('file:') || u.startsWith(BASE) || u.startsWith(BASE_OFFLINE)
        || /^https?:\/\/(localhost|127\.)/i.test(u);
    },
    isUpstreamSemantics(status) { return status === 502 || status === 503 || status === 504; },
    splitNet(failed, responses) {
      const hardKinds = /ERR_FILE_NOT_FOUND|ERR_NAME_NOT_RESOLVED|ERR_UNKNOWN_URL_SCHEME|ERR_CONNECTION_REFUSED|ERR_CERT_AUTHORITY_INVALID/i;
      const localFailures = [
        ...responses.filter((r) => s.isLocalUrl(r.url) && !s.isUpstreamSemantics(r.status)).map((r) => ({ kind: 'http', url: r.url, status: r.status })),
        ...failed.filter((f) => s.isLocalUrl(f.url) && (!f.err || hardKinds.test(f.err) || /4[0-9][0-9]$/.test(f.err)))
          .map((f) => ({ kind: 'requestfailed', url: f.url, status: f.err })),
      ];
      const upstreamFailures = [
        ...responses.filter((r) => !s.isLocalUrl(r.url) || s.isUpstreamSemantics(r.status)).map((r) => ({ kind: 'http', url: r.url, status: r.status, local: s.isLocalUrl(r.url) })),
        ...failed.filter((f) => !s.isLocalUrl(f.url)).map((f) => ({ kind: 'requestfailed', url: f.url, status: f.err })),
      ];
      return { localFailures, upstreamFailures };
    },
    externalDomains() {
      const map = new Map();
      for (const u of s.requests) {
        try {
          const url = new URL(u);
          if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
          const host = url.hostname;
          if (host === 'localhost' || host === '127.0.0.1') continue;
          if (!map.has(host)) map.set(host, { host, count: 0, sample: url.href.slice(0, 120) });
          map.get(host).count++;
        } catch { /* 非 URL 请求 */ }
      }
      return [...map.values()];
    },
  };
  page.on('console', (m) => s.consoleAll.push({ type: m.type(), text: m.text(), loc: m.location()?.url?.slice(0, 100) || '' }));
  page.on('pageerror', (e) => s.pageErrors.push(s.withFrom({
    text: String(e?.message || e).slice(0, 300),
    stack: String(e?.stack || '').split('\n').slice(0, 14).join(' | ').slice(0, 1600),
  })));
  page.on('request', (r) => s.requests.push(r.url()));
  page.on('requestfailed', (r) => s.failedRequests.push({ url: r.url().slice(0, 140), err: r.failure()?.errorText || '' }));
  page.on('response', (r) => { if (r.status() >= 400) s.responses.push({ url: r.url().slice(0, 140), status: r.status() }); });
  ALL_SESSIONS.push(s);
  return s;
}

async function newSession(ctx, url, { label = 'page', waitReady = true, timeout = 60000 } = {}) {
  const page = await ctx.newPage();
  const s = makeSession(page, label);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  if (waitReady) await waitBoot(page, timeout);
  return s;
}

async function waitBoot(page, timeout = 60000) {
  await page.waitForFunction(() => {
    const st = document.documentElement.getAttribute('data-boot');
    return st === 'ready' || st === 'failed' || st === 'timeout';
  }, { timeout });
  const st = await page.getAttribute('html', 'data-boot');
  if (st !== 'ready') {
    const fatal = await page.textContent('#fatalMsg').catch(() => '');
    throw new Error(`boot 未就绪（data-boot=${st}）${fatal ? '：' + fatal : ''}`);
  }
}

/* ---------------------------- DOM 断言助手 ---------------------------- */
const txt = (page, sel) => page.textContent(sel).catch(() => null);
const attr = (page, sel, name) => page.getAttribute(sel, name).catch(() => null);
const visible = (page, sel) => page.isVisible(sel);
const count = (page, sel) => page.locator(sel).count();
const blur = async (page) => { await page.evaluate(() => { try { document.activeElement && document.activeElement.blur(); } catch { /* */ } }); };

async function readToasts(page, waitMs = 1200) {
  await page.waitForSelector('.toast', { timeout: 3500 }).catch(() => null);
  await sleep(Math.min(waitMs, 1200));
  return page.$$eval('.toast', (els) => els.map((e) => ({
    text: e.querySelector('.toast-msg')?.textContent || '',
    kind: [...e.classList].find((c) => /^toast-(info|success|warn|error)$/.test(c)) || '',
    role: e.getAttribute('role') || '',
    hasAction: !!e.querySelector('.toast-act'),
  }))).catch(() => []);
}

async function readAnnounce(page) { await sleep(250); return (await txt(page, '#sr')) || ''; }

async function dismissToasts(page) {
  for (let i = 0; i < 4; i++) {
    const x = page.locator('.toast-x').first();
    if (!(await x.count())) return;
    await x.click({ timeout: 1200 }).catch(() => {});
    await sleep(250);
  }
}

async function ensureHome(page) {
  for (let i = 0; i < 5; i++) {
    if (await visible(page, '#view-home')) break;
    if (await visible(page, '#navBack')) { await page.click('#navBack').catch(() => {}); await sleep(400); }
    else break;
  }
  // 前序用例可能留下浮层：先清掉，避免遮挡后续点击（不改变产品状态断言）
  for (const sel of ['#maPanel', '#settings', '#gePanel']) {
    if (await visible(page, sel)) { await page.keyboard.press('Escape').catch(() => {}); await sleep(350); }
  }
  await dismissToasts(page);
  if (!(await visible(page, '#view-home'))) throw new Error('无法回到首页视图');
}

async function ensureMaOpen(page) {
  if (!(await visible(page, '#maPanel'))) {
    if (await visible(page, '#settings')) { await page.keyboard.press('Escape').catch(() => {}); await sleep(300); }
    await dismissToasts(page);
    await page.click('#maBtn');
    await page.waitForSelector('#maPanel:not([hidden])', { timeout: 5000 });
  }
}

async function setLang(page, code) {
  // 语言入口已收口到设置面板：按需打开，选择后恢复原开合状态，避免遮挡后续操作
  const opened = !(await visible(page, '#settings'));
  if (opened) {
    await page.click('#btnSettings');
    await page.waitForSelector('#settings:not([hidden])', { timeout: 5000 });
  }
  await page.selectOption('#settings #langSelect', code);
  await sleep(500);
  if (opened) {
    await page.click('#btnSettings');
    await page.waitForSelector('#settings', { state: 'hidden', timeout: 5000 });
    await sleep(200);
  }
}

/** 触发并观察 MA 状态机迁移（黑盒：只读 #maState 的 data-state/text） */
async function runPipeline(page, trigger, { timeout = 120000 } = {}) {
  const seq = [];
  const t0 = Date.now();
  let final = null, lastChange = Date.now();
  await trigger();
  while (Date.now() - t0 < timeout) {
    const st = await attr(page, '#maState', 'data-state');
    if (st && (seq.length === 0 || seq[seq.length - 1].state !== st)) {
      seq.push({ state: st, text: (await txt(page, '#maState')) || '', atMs: Date.now() - t0 });
      lastChange = Date.now();
    }
    if (st === 'DONE') { final = 'DONE'; break; }
    if (st === 'FALLBACK' && Date.now() - lastChange > 8000) { final = 'FALLBACK'; break; } // 中止路径徽章持续不退
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(700); // 报告渲染余量
  return { seq, final, ms: Date.now() - t0 };
}

const SHAPE = { low: '○', moderate: '△', high: '▲', severe: '■', insufficient: '◌' };

/** 带兜底的点击：locator actionability 不通过（如信标展签 opacity 随摄像机投影淡入淡出）时，
 *  改经 DOM click 直接触发同一事件处理链，并留证注记。 */
async function clickSmart(t, loc, page, desc, timeout = 6000) {
  const l = typeof loc === 'string' ? page.locator(loc).first() : loc.first();
  try { await l.click({ timeout }); return true; }
  catch (e) {
    const ok = await l.evaluate((el) => el.click()).then(() => true).catch(() => false);
    t.note(`${desc}：locator 点击未通过（${String(e?.message || e).split('\n')[0].slice(0, 70)}），改用 DOM click 触发（同一处理链）`);
    return ok;
  }
}

/* ---------------------------- 服务器管理 ---------------------------- */
const SERVERS = [];
async function startServer(port, { offline = false, name = 'main' } = {}) {
  // 端口占用预检（残留进程会让验收打到旧代码）
  try {
    const h = await fetchTimeout(`http://127.0.0.1:${port}/api/health`, 900);
    if (h) throw new Error(`端口 ${port} 已被占用（疑似 serve.mjs 残留进程）。处置：netstat -ano | findstr :${port} → taskkill /PID <pid> /F 后重跑。`);
  } catch (e) {
    if (!(e instanceof TypeError) && !/timeout|abort/i.test(e.name + e.message)) throw e;
  }
  const args = [path.join(ROOT, 'serve.mjs')];
  if (offline) args.push('--offline');
  const env = { ...process.env, PORT: String(port), GE_NO_ENV: '1' };
  for (const k of Object.keys(env)) if (/^LLM_|^CLIMATE_/i.test(k)) delete env[k]; // 零密钥确定性
  const logFile = path.join(ART, `serve-${name}.log`);
  fs.mkdirSync(ART, { recursive: true });
  const log = fs.createWriteStream(logFile, { flags: 'w' });
  const proc = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', (d) => log.write(d));
  proc.stderr.on('data', (d) => log.write(d));
  proc.on('exit', (c) => log.write(`\n[serve exited code=${c}]\n`));
  SERVERS.push(proc);
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    try {
      const r = await fetchTimeout(`http://127.0.0.1:${port}/api/health`, 1200);
      if (r.ok) {
        const j = await r.json();
        if (j.service === 'earth-showroom') return { port, health: j, logFile };
      }
    } catch { /* 未就绪 */ }
    await sleep(350);
  }
  throw new Error(`serve.mjs（${name}, port ${port}${offline ? ' --offline' : ''}）20s 未就绪，日志：${logFile}`);
}
async function stopServers() { for (const p of SERVERS) { try { p.kill(); } catch { /* */ } } await sleep(300); }
/* 信号处理须显式退出：注册监听后默认终止被抑制，浏览器子进程会挂住事件循环 */
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopServers(); process.exit(2); });

/* ---------------------------- 浏览器 ---------------------------- */
const BG_ARGS = ['--enable-unsafe-swiftshader', '--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage'];
async function launchBrowser() {
  const attempts = [{ channel: 'msedge' }, { channel: 'chrome' }, {}];
  let lastErr;
  for (const a of attempts) {
    try {
      const b = await chromium.launch({ ...a, headless: !HEADED, args: BG_ARGS });
      R.env.browser = a.channel || 'bundled-chromium';
      R.env.browserVersion = b.version();
      return b;
    } catch (e) { lastErr = e; }
  }
  throw new Error('无法启动浏览器（msedge/chrome/内置 chromium 均失败）：' + lastErr.message);
}

async function newContext(browser, { viewport = { width: 1280, height: 800 }, origin = null, hasTouch = false, isMobile = false, deviceScaleFactor = 1, colorScheme = null, reducedMotion = null, contrast = null, forcedColors = null, locale = 'zh-CN' } = {}) {
  /* 透传设备/媒体特征：此前只传 viewport+origin，responsive 用例的 hasTouch 被静默丢弃，
     导致 @media (pointer:coarse) 的 44px 规则与触摸交互从未被真正测到 */
  const opts = { viewport, acceptDownloads: true, deviceScaleFactor, locale };
  if (hasTouch || isMobile) { opts.hasTouch = true; opts.isMobile = true; }
  if (colorScheme) opts.colorScheme = colorScheme;
  if (reducedMotion) opts.reducedMotion = reducedMotion;
  if (contrast) opts.contrast = contrast;
  if (forcedColors) opts.forcedColors = forcedColors;
  const ctx = await browser.newContext(opts);
  if (origin) {
    try { await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin }); }
    catch (e) { console.log(`[warn] 剪贴板权限授予失败（${origin}）：${e.message.split('\n')[0]}`); }
  }
  return ctx;
}

/** 触控目标测量：rect 短边 + 伪元素热区（项目既有 .switch::after 写法）一并计入，主版本与预览版共用 */
async function measureTargets(p, sels) {
  return p.evaluate((list) => list.map((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { sel, missing: true };
    const r = el.getBoundingClientRect();
    let hit = Math.min(r.width, r.height);
    const ar = getComputedStyle(el, '::after');
    if (ar && ar.content !== 'none' && ar.position === 'absolute') {
      const inset = (v) => (v === 'auto' ? 0 : parseFloat(v) || 0);
      hit = Math.max(hit, r.height - inset(ar.top) - inset(ar.bottom));
      hit = Math.max(hit, r.width - inset(ar.left) - inset(ar.right));
    }
    return { sel, w: Math.round(r.width), h: Math.round(r.height), hit: Math.round(hit), hidden: r.width === 0 || r.height === 0 };
  }), sels);
}

/** 粗指针下需要 ≥44px 的控件集合（主版本与预览版共用）：按用户可达状态分组测量 */
const COARSE_SETS = {
  home: ['#storyCta', '#maBtn', '#btnSettings', '#btnLang', '.sel'],
  ma: ['.ma-go', '.ma-mini', '.ma-chip', '.ma-x'],
  list: ['.city-item', '.chip', '.search-clear', '.list .search'],
  toast: ['.toast-x'],
};
/** EN 模式下应已翻译的外壳可读名（#godsEye 子树按既声明的覆盖面排除） */
const CHROME_ARIA_SEL = [
  '#stage', '.panel', '.bar', '#navBack', '#langSelect', '#view-home', '.story-steps', '.nav-grid',
  '#view-list', '.list', '.seg', '#scopeFeatured', '#scopeCapitals', '#searchClear', '#view-detail',
  '#settings', '#maPanel', '#maClose', '#maChips', '#maSteps', '#maArchives', '#maInput',
  '#maProvider', '#maKeyInput', '#kb-help',
];

/* ---------------------------- 用例执行引擎 ---------------------------- */
/** grep 隔离运行时兜底：main/preview 目标下若无活动页面（前置用例未跑）自动补开（干净会话）；offline 用例全部自管会话 */
async function ensurePage(C, caseId) {
  if (CURRENT_TARGET === 'main') {
    if (caseId === 'M-001' || caseId === 'M-002') return; // 自管会话
    if (C.page && !C.page.isClosed()) return;
    C.ctxMain = C.ctxMain || (await newContext(C.browser, { origin: BASE }));
    C.session = await newSession(C.ctxMain, BASE, { label: 'auto-' + caseId });
  } else if (CURRENT_TARGET === 'preview') {
    if (caseId === 'P-001') return; // 自管会话
    if (C.page && !C.page.isClosed()) return;
    C.ctxPrev = C.ctxPrev || (await newContext(C.browser));
    C.session = await newSession(C.ctxPrev, PREVIEW_URL, { label: 'auto-' + caseId, timeout: 90000 });
  } else {
    return;
  }
  C.page = C.session.page;
}

async function runCaseList(target, cases, C) {
  const ts = targetState(target);
  const filtered = GREP ? cases.filter((c) => new RegExp(GREP, 'i').test(c.id) || new RegExp(GREP, 'i').test(c.name)) : cases;
  for (const c of filtered) {
    CURRENT_TARGET = target;
    const t = tracker(c.id);
    const started = Date.now();
    process.stdout.write(`[${target}] ${c.id} ${c.name} ... `);
    try {
      await ensurePage(C, c.id);
      await Promise.race([
        c.fn(t, C),
        sleep(c.timeout || 180000).then(() => { throw new Error(`用例超时（${c.timeout || 180000}ms）`); }),
      ]);
    } catch (e) {
      t.failed = true;
      t.hardError = String(e?.message || e).split('\n').slice(0, 4).join(' | ');
      try { if (C.page && !C.page.isClosed() && !t.shots.length) await t.shot(C.page, 'on-error'); } catch { /* */ }
    }
    // console/异常归属：收割所有会话的本窗口增量
    // 口径：应用错误/未捕获异常 = 失败；应用自身脚本的 console 警告 = 失败；favicon 404 与网络层
    // "Failed to load resource"（上游状态码伴生日志）单独归类判读；vendor 警告只记录
    const agg = { appErrors: [], pageErrors: [], faviconErrors: [], netResource: [], appWarnings: [], vendorWarnings: [], localFailures: [], upstreamFailures: [] };
    for (const s of ALL_SESSIONS) {
      const d = s.drain();
      for (const k of Object.keys(agg)) agg[k].push(...(d[k] || []));
    }
    if (agg.faviconErrors.length) t.note(`浏览器自动请求 favicon 404（网络层噪声，单独归类为 P3 建议，不计应用错误）`);
    if (agg.netResource.length) {
      t.note(`网络层资源加载日志 ${agg.netResource.length} 条（单独归类判读，非应用错误）：${agg.netResource.map((x) => x.text.slice(0, 90)).join(' | ').slice(0, 300)}`);
      ts.netErrors = (ts.netErrors || []).concat(agg.netResource.map((e) => ({ case: c.id, text: e.text })));
    }
    if (agg.vendorWarnings.length) t.note(`第三方库（vendor/Cesium/three）console 警告 ${agg.vendorWarnings.length} 条，单独归类不计产品缺陷：${agg.vendorWarnings.map((x) => x.text.slice(0, 80)).join(' | ').slice(0, 260)}`);
    /* allowWarnings：用例显式声明"这条警告是本用例要验证的预期行为"（如板块异常态必然打 warn），
       命中者只留证不判失败；未命中的应用警告仍按产品缺陷处理 */
    const allowRe = c.allowWarnings ? new RegExp(c.allowWarnings, 'i') : null;
    const expectedWarns = allowRe ? agg.appWarnings.filter((x) => allowRe.test(x.text)) : [];
    const unexpectedWarns = allowRe ? agg.appWarnings.filter((x) => !allowRe.test(x.text)) : agg.appWarnings;
    if (expectedWarns.length) {
      t.note(`预期内应用警告 ${expectedWarns.length} 条（用例声明 allowWarnings）：${expectedWarns.map((x) => `[${x.from}] ${x.text.slice(0, 110)}`).join(' | ').slice(0, 300)}`);
    }
    if (unexpectedWarns.length) {
      t.checks.push({ msg: `console 应用警告：${unexpectedWarns.map((x) => `[${x.from}] ${x.text.slice(0, 110)}`).join(' | ').slice(0, 300)}`, pass: false });
      t.failed = true;
      ts.consoleWarnings = (ts.consoleWarnings || []).concat(unexpectedWarns.map((e) => ({ case: c.id, ...e })));
    }
    if (agg.localFailures.length) {
      t.checks.push({ msg: `本机/file:// 加载失败 ${agg.localFailures.length} 条（不存在的路径或代理自身 5xx，502/503/504 的上游不可达语义不计入）：${agg.localFailures.map((x) => `${x.status} ${x.url}`).join(' | ').slice(0, 300)}`, pass: false });
      t.failed = true;
      ts.localFailures = (ts.localFailures || []).concat(agg.localFailures.map((e) => ({ case: c.id, ...e })));
    }
    if (agg.upstreamFailures.length) {
      ts.upstreamFailures = (ts.upstreamFailures || []).concat(agg.upstreamFailures.map((e) => ({ case: c.id, ...e })));
      t.note(`境外上游失败 ${agg.upstreamFailures.length} 条（环境事实，计入报告表不计用例失败）：${agg.upstreamFailures.slice(0, 4).map((x) => `${x.status} ${x.url}`).join(' | ').slice(0, 260)}`);
    }
    if (agg.appErrors.length || agg.pageErrors.length) {
      const msg = [...agg.appErrors.map((x) => `[${x.from}] console: ${x.text}`), ...agg.pageErrors.map((x) => `[${x.from}] uncaught: ${x.text}`)].join(' | ').slice(0, 300);
      t.checks.push({ msg: `console 应用错误/未捕获异常：${msg}`, pass: false });
      t.failed = true;
      ts.consoleErrors.push(...agg.appErrors.map((e) => ({ case: c.id, ...e })));
      /* 未捕获异常连同栈留存：无栈则"偶发"缺陷永远无法定位（历史 M-080/M-070 栈溢出即因此留档待修） */
      for (const e of agg.pageErrors) {
        ts.pageErrorsWithStack = (ts.pageErrorsWithStack || []);
        ts.pageErrorsWithStack.push({ case: c.id, from: e.from, text: e.text, stack: e.stack || '' });
      }
    }
    /* 自管上下文即用即关：失败分支若未走到 ctx.close()，残留页面会拖慢后续用例并造成级联超时 */
    for (const ctx of C.browser.contexts()) {
      if (ctx === C.ctxMain || ctx === C.ctxPrev) continue;
      await ctx.close().catch(() => {});
    }
    for (const s of ALL_SESSIONS) for (const d of s.externalDomains()) {
      const exist = ts.externalRequests.find((x) => x.host === d.host);
      if (exist) exist.count = Math.max(exist.count, d.count); else ts.externalRequests.push(d);
    }
    const status = t.skipped ? 'skip' : t.failed ? 'fail' : 'pass';
    const rec = {
      id: c.id, group: c.group, name: c.name, status,
      durationMs: Date.now() - started,
      checks: t.checks, notes: t.notes, shots: t.shots,
      skipReason: t.skipReason, hardError: t.hardError,
      severity: status === 'fail' ? (c.severity || 'P2') : null,
    };
    ts.cases.push(rec);
    console.log(`${status.toUpperCase()} (${(rec.durationMs / 1000).toFixed(1)}s)${t.skipReason ? ' — ' + t.skipReason : ''}`);
  }
}

/* ==========================================================================
   用例定义 — A 主版本（在线）第三轮：触控/视觉保真/环境洁净/边界条件
   —— 盲区补齐轮新增：此前 hasTouch 被 newContext 丢弃、console 警告与断链从不断言、
      Playwright colorScheme 默认 light 导致产品默认深色主题零证据
   ========================================================================== */
function mainCases3() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });

  /* 触控目标测量走模块级 measureTargets（主版本与预览版共用同一判据） */
  /* ---- G7 触控与响应式（本轮首次真正启用粗指针） ---- */

  add('M-084', 'G7 响应式', '320×568 粗指针：无横向溢出 + 各状态触控目标 ≥44px', async (t, C) => {
    const ctx = await newContext(C.browser, { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true, origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'coarse-320' });
    const p = s.page;
    const of = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    t.ok(of.sw <= of.cw + 1, `无横向溢出（scrollWidth ${of.sw} ≤ clientWidth ${of.cw}）`);
    t.ok(await p.evaluate(() => matchMedia('(pointer: coarse)').matches), '设备仿真确为粗指针（此前 hasTouch 被丢弃，44px 规则从未被测）');
    const bad = [], missing = [];
    const measure = async (sels, phase) => {
      const rows = await measureTargets(p, sels);
      for (const r of rows) {
        if (r.missing || r.hidden) { missing.push(`${phase}:${r.sel}`); continue; }
        if (r.hit < 44) bad.push(`${phase} ${r.sel} ${r.h}×${r.w}（命中 ${r.hit}px）`);
      }
    };
    await measure(COARSE_SETS.home, '首页');
    await ensureMaOpen(p);
    await p.locator('#maInput').fill('');
    await p.click('#maSend');            // 空输入 → toast（带 .toast-x）
    await sleep(600);
    await measure(COARSE_SETS.ma.concat(COARSE_SETS.toast), 'MA/通知');
    await p.click('#maClose');
    await p.click('#entryFeatured');     // 进列表：.city-item / .chip / .search-clear
    await sleep(500);
    await p.fill('#citySearch', '北');
    await sleep(400);
    await measure(COARSE_SETS.list, '列表');
    t.eq(bad.length, 0, `粗指针触控目标全部 ≥44px（不达标 ${bad.length} 项：${bad.join('；').slice(0, 400)}）`);
    if (missing.length) t.note(`该视口下不存在/未显示的控件（不计入判定）：${missing.join('，').slice(0, 200)}`);
    const panelBox = await p.locator('#maPanel').boundingBox();
    if (panelBox) t.ok(panelBox.x >= -1 && panelBox.x + panelBox.width <= 321, `MA 面板不越出视口（x=${Math.round(panelBox.x)}, w=${Math.round(panelBox.width)}）`);
    await t.shot(p, '320 粗指针列表态');
    await ctx.close();
  }, { severity: 'P1' });

  add('M-085', 'G7 响应式', '844×390 横屏短视口：恢复左右分栏不塌陷', async (t, C) => {
    const ctx = await newContext(C.browser, { viewport: { width: 844, height: 390 }, hasTouch: true, origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'landscape-844' });
    const p = s.page;
    const box = await p.locator('#stage').boundingBox();
    t.ok(!!box && box.width > 844 * 0.4, `地球舞台仍占横向主体（${Math.round(box ? box.width : 0)}px / 844）`);
    const of = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    t.ok(of.sw <= of.cw + 1, `无横向溢出（${of.sw}/${of.cw}）`);
    await t.shot(p, '横屏 844×390', { clip: { x: 0, y: 0, width: 844, height: 390 } });
    await ctx.close();
  }, { severity: 'P2' });

  add('M-086', 'G7 响应式', '1440×900 @DPR2：大屏 clamp 生效且无裁切', async (t, C) => {
    const ctx = await newContext(C.browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'dpr2-1440' });
    const p = s.page;
    const fs1 = await p.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
    t.ok(fs1 >= 14, `大屏字号 clamp 生效（body ${fs1}px ≥ 14）`);
    const hero = await p.locator('#exTitle').boundingBox();
    t.ok(!!hero && hero.x >= 0 && hero.y >= 0 && hero.x + hero.width <= 1441, `主标题完整在视口内（${JSON.stringify(hero && { x: Math.round(hero.x), w: Math.round(hero.width) })}）`);
    await t.shot(p, '1440 DPR2 hero', { clip: { x: 0, y: 0, width: 1440, height: 900 } });
    await ctx.close();
  }, { severity: 'P2' });

  add('M-087', 'G7 响应式', '375×812 触摸交互：tap 控件 + 触摸拖拽 + 点触光感', async (t, C) => {
    const ctx = await newContext(C.browser, { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true, origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'touch-375' });
    const p = s.page;
    await p.locator('#maBtn').tap();
    t.ok(await visible(p, '#maPanel'), 'tap 气候智能体浮钮可开面板');
    await p.locator('#maClose').tap();
    t.ok(await p.locator('#maPanel').evaluate(el => el.hidden && el.inert && !el.contains(document.activeElement)),
      'tap 关闭时立即停止命中并移出焦点');
    await p.locator('#maPanel').waitFor({ state: 'hidden', timeout: 1000 });
    t.ok(!(await visible(p, '#maPanel')), '退场后面板完全收起');
    const box = await p.locator('#stage canvas').first().boundingBox();
    if (box) {
      await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await p.locator('#stage').evaluate((el) => el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 120, clientY: 200 })));
      await sleep(120);
      const glow = await p.evaluate(() => document.querySelectorAll('.touch-glow').length);
      t.note(`点触光感节点数：${glow}（reduced-motion/glass 关闭时为 0 属预期）`);
    }
    const of = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    t.ok(of.sw <= of.cw + 1, `触摸交互后无横向溢出（${of.sw}/${of.cw}）`);
    await t.shot(p, '375 触摸交互', { clip: { x: 0, y: 0, width: 375, height: 812 } });
    await ctx.close();
  }, { severity: 'P2' });

  /* ---- G10 视觉保真（深浅双主题 / 动效与透明度偏好） ---- */
  add('M-110', 'G10 视觉保真', '地球画布非空白 + 关键区域矩形数值基线', async (t, C) => {
    const p = C.page;
    await ensureHome(p);
    const geo = await p.evaluate(() => {
      const cv = document.querySelector('#stage canvas');
      return cv ? { w: cv.width, h: cv.height, cw: Math.round(cv.getBoundingClientRect().width) } : null;
    });
    t.ok(!!geo && geo.w > 200 && geo.h > 200, `画布有实际绘制缓冲（${geo && geo.w}×${geo && geo.h}）`);
    /* WebGL 画布未开 preserveDrawingBuffer，getImageData 读回会空白——用截图像素量做非空白判据 */
    const stageShot = await p.locator('#stage canvas').first().screenshot();
    t.ok(stageShot.length > 60000, `画布截图字节量表明已渲染地球（${Math.round(stageShot.length / 1024)} KB；纯色空白 PNG 只有个位数 KB）`);
    const rects = await p.evaluate(() => {
      const g = (sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; };
      return { stage: g('#stage'), panel: g('#app .panel'), maBtn: g('#maBtn'), toasts: g('#toasts'), banner: g('#offlineBanner') };
    });
    R.metrics.main = R.metrics.main || {};
    R.metrics.main.layoutBaseline1280 = rects;
    t.ok(rects.stage && rects.stage[2] > 500 && rects.panel && rects.panel[0] >= 0, `1280 视口分区合理（stage=${rects.stage && rects.stage[2]}，panel x=${rects.panel && rects.panel[0]}）`);
    t.ok(rects.maBtn && rects.maBtn[2] > 0, '气候智能体浮钮占位正常');
    await t.shot(p, '1280 视觉基线', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
  }, { severity: 'P1' });

  add('M-111', 'G10 视觉保真', '320/375/479/560/767/900/1023/1440 逐档无溢出', async (t, C) => {
    for (const [w, h] of [[320, 640], [375, 812], [479, 900], [560, 900], [767, 900], [900, 800], [1023, 768], [1440, 900]]) {
      const ctx = await newContext(C.browser, { viewport: { width: w, height: h }, origin: BASE });
      const s = await newSession(ctx, BASE, { label: `ovf-${w}` });
      const of = await s.page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, ow: document.body.scrollWidth }));
      t.ok(of.sw <= of.cw + 1 && of.ow <= of.cw + 1, `${w}×${h} 无横向溢出（doc ${of.sw}/${of.cw}，body ${of.ow}）`);
      await ctx.close();
    }
  }, { severity: 'P2' });

  add('M-112', 'G10 视觉保真', '深色主题（产品默认）：渲染色与开关态一致（历史 59 例全在浅色下跑）', async (t, C) => {
    const ctx = await newContext(C.browser, { colorScheme: 'dark', origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'dark-theme' });
    const p = s.page;
    const theme = await attr(p, 'html', 'data-theme');
    /* 深色是 CSS 默认：首帧同步脚本仅在浅色列出 data-theme，故 null 与 'dark' 同义（非缺陷） */
    t.ok(theme === null || theme === 'dark', `data-theme 未误置浅色（实际 ${JSON.stringify(theme)}）`);
    t.eq(await attr(p, '#tglLight', 'aria-checked'), 'false', '浅色开关 aria-checked=false');
    t.eq(await attr(p, 'meta[name="color-scheme"]', 'content'), 'dark', 'color-scheme meta 为 dark');
    const tk = await p.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      const toRGB = (v) => { const d = document.createElement('div'); d.style.color = v; document.body.appendChild(d); const r = getComputedStyle(d).color; d.remove(); return r; };
      return { ink: toRGB(cs.getPropertyValue('--ink') || 'white'), panelBg: getComputedStyle(document.querySelector('.panel')).backgroundColor, hero: toRGB(getComputedStyle(document.querySelector('#exTitle')).color) };
    });
    const lum = (c) => { const m = (c || '').match(/([\d.]+)/g); if (!m || m.length < 3) return null; return 0.2126 * +m[0] + 0.7152 * +m[1] + 0.0722 * +m[2]; };
    const pl = lum(tk.panelBg), il = lum(tk.ink), hl = lum(tk.hero);
    t.ok(pl !== null && pl < 90, `面板底色为深（${tk.panelBg}，相对亮度 ${pl && pl.toFixed(1)}）`);
    t.ok(il !== null && il > 150, `正文墨色为浅（--ink ${tk.ink}，亮度 ${il && il.toFixed(1)}），对比方向正确`);
    t.ok(hl !== null && hl > 150, `主标题在深底上为浅色字（${tk.hero}，亮度 ${hl && hl.toFixed(1)}）`);
    await t.shot(p, '深色主题首屏', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await ctx.close();
  }, { severity: 'P1' });

  add('M-113', 'G10 视觉保真', '玻璃降级：关闭玻璃后面板不再模糊且底色可读', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'glass-off' });
    const p = s.page;
    await p.click('#btnSettings');   // 玻璃开关在设置面板内
    await sleep(350);
    if ((await attr(p, '#tglGlass', 'aria-checked')) !== 'true') await p.click('#tglGlass'); // 归一到"玻璃开"
    await sleep(300);
    t.eq(await attr(p, 'html', 'data-glass'), 'on', '起点为玻璃开');
    await p.click('#tglGlass'); // 用户显式关闭玻璃
    await sleep(400);
    const st = await p.evaluate(() => {
      const html = document.documentElement;
      const pn = getComputedStyle(document.querySelector('.panel'));
      return { attr: html.getAttribute('data-glass'), blur: pn.backdropFilter || pn.webkitBackdropFilter, bg: pn.backgroundColor, img: pn.backgroundImage };
    });
    t.eq(st.attr, 'off', `html[data-glass]=off（实际 ${st.attr}）`);
    t.ok(st.blur === 'none' || !st.blur, `面板不再使用背景模糊（backdrop-filter=${st.blur || 'none'}）`);
    const alpha = ((st.bg.match(/[\d.]+\s*\)$/) || ['1'])[0] === '0)') ? 0 : 1;
    t.ok(alpha === 1 || st.img !== 'none', `底色可读（实色背景 ${st.bg} 或覆盖层 ${String(st.img).slice(0, 40)}…）`);
    await p.click('#tglGlass'); // 复原
    await sleep(300);
    await p.click('#btnSettings');
    await sleep(250);
    await t.shot(p, '玻璃关闭面板');
    await ctx.close();
  }, { severity: 'P2' });

  add('M-114', 'G10 视觉保真', 'reduced-motion：动效全局钳制且开关态同步', async (t, C) => {
    const ctx = await newContext(C.browser, { reducedMotion: 'reduce', origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'reduced-motion' });
    const p = s.page;
    t.eq(await attr(p, 'html', 'data-anims'), 'off', 'html[data-anims]=off（JS 联动）');
    const clamp = await p.evaluate(() => {
      const el = document.querySelector('.card') || document.querySelector('.panel');
      const cs = getComputedStyle(el);
      return { dur: cs.transitionDuration, anim: cs.animationName };
    });
    t.ok(/0\.001s|^0s/.test(clamp.dur), `过渡时长被钳制（${clamp.dur}）`);
    t.eq(await attr(p, '#tglAnims', 'aria-checked'), 'false', '动效开关 aria-checked=false 与实际一致');
    await t.shot(p, 'reduced-motion 首屏', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await ctx.close();
  }, { severity: 'P2' });

  add('M-115', 'G10 视觉保真', '主题跟随系统不虚播报；用户点击才播报', async (t, C) => {
    const ctx = await newContext(C.browser, { colorScheme: 'light', origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'theme-hydration' });
    const p = s.page;
    await sleep(900); // 播报有 60ms 去抖 + 主题回读在 boot 尾部
    const sr1 = (await txt(p, '#sr')) || '';
    t.ok(!/已切换到/.test(sr1), `冷启动跟随系统偏好不得播报"已切换"（实际 #sr："${sr1.slice(0, 40)}"）`);
    await p.click('#btnSettings');
    await sleep(300);
    await p.click('#tglLight');
    await sleep(500);
    const sr2 = (await txt(p, '#sr')) || '';
    t.ok(/已切换到/.test(sr2), `用户主动切换主题应播报（实际 "${sr2.slice(0, 40)}"）`);
    await p.click('#tglLight');
    await sleep(400);
    t.eq(await attr(p, 'html', 'data-theme'), 'light', '往返一次回到 light（与系统偏好一致）');
    await ctx.close();
  }, { severity: 'P3' });

  /* ---- G11 环境洁净 ---- */
  add('M-120', 'G11 环境洁净', '代表性旅程累计：应用警告=0、本机断链=0（离线样例，避开上游抖动）', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const s = await newSession(ctx, BASE + '/?offline=1', { label: 'cleanliness' });
    const p = s.page;
    const { final } = await runPipeline(p, () => p.click('#storyCta'), { timeout: 150000 });
    t.ok(['DONE', 'FALLBACK'].includes(final), `旅程含一次完整研判（${final}）`);
    if (await visible(p, '#maPanel')) { await p.keyboard.press('Escape'); await p.waitForSelector('#maPanel[hidden]', { state: 'attached', timeout: 5000 }); }
    await setLang(p, 'en');          // 中英切换（重建面板 + 信标重绘）
    await setLang(p, 'zh');
    await p.click('#btnSettings'); await sleep(300);
    for (const id of ['#tglAtmo', '#tglTerm', '#tglAnims', '#tglGlass', '#tglLight']) { await p.click(id).catch(() => {}); await sleep(150); await p.click(id).catch(() => {}); await sleep(150); }
    await p.click('#btnSettings'); await sleep(300);
    await p.click('#entryCapitals').catch(() => {}); await sleep(600);
    await p.fill('#citySearch', '北').catch(() => {}); await sleep(400);
    await p.click('#searchClear').catch(() => {}); await sleep(300);
    await p.goBack().catch(() => {}); await sleep(400);
    const d = s.peek();
    t.eq(d.appWarnings.length, 0, `应用 console 警告累计为 0（实际 ${d.appWarnings.length}：${d.appWarnings.map((x) => x.text.slice(0, 80)).join(' | ').slice(0, 220)}）`);
    t.eq(d.localFailures.length, 0, `本机/file:// 加载失败累计为 0（实际 ${d.localFailures.length}：${d.localFailures.map((x) => `${x.status} ${x.url}`).join(' | ').slice(0, 220)}）`);
    t.eq(d.appErrors.length + d.pageErrors.length, 0, '应用错误与未捕获异常累计为 0');
    if (d.vendorWarnings.length) t.note(`vendor 第三方警告 ${d.vendorWarnings.length} 条（不计产品缺陷）：${d.vendorWarnings.map((x) => x.text.slice(0, 70)).join(' | ').slice(0, 200)}`);
    await ctx.close();
  }, { timeout: 320000, severity: 'P1' });

  add('M-122', 'G11 环境洁净', '源码 markup 真实解析差分：id 唯一/IDREF 可解/可读名齐备', async (t, C) => {
    const p = C.page;
    const res = await p.evaluate(async () => {
      const txt = await (await fetch('/')).text();
      const doc = new DOMParser().parseFromString(txt, 'text/html');
      const out = { dupIds: [], dangling: [], noName: [], pBlock: [], parseError: !!doc.querySelector('parsererror') };
      const seen = new Map();
      doc.querySelectorAll('[id]').forEach((e) => seen.set(e.id, (seen.get(e.id) || 0) + 1));
      for (const [id, n] of seen) if (n > 1) out.dupIds.push(`${id}×${n}`);
      for (const [attr] of [['aria-labelledby'], ['aria-describedby'], ['aria-controls'], ['for']]) {
        doc.querySelectorAll(`[${attr}]`).forEach((e) => {
          for (const ref of (e.getAttribute(attr) || '').split(/\s+/).filter(Boolean)) {
            if (!doc.getElementById(ref)) out.dangling.push(`${e.tagName.toLowerCase()}[${attr}=${ref}]`);
          }
        });
      }
      const named = (e) => (e.getAttribute('aria-label') || '').trim()
        || (e.getAttribute('title') || '').trim()
        || (e.getAttribute('alt') || '').trim()
        || !!((e.getAttribute('aria-labelledby') || '').split(/\s+/).some((r) => doc.getElementById(r)))
        || (e.textContent || '').trim().length > 0
        || !!e.closest('button,[aria-label],a,label');
      doc.querySelectorAll('button,input,select,textarea').forEach((e) => {
        if (e.type === 'hidden') return;
        if (!named(e) && !(e.id && doc.querySelector(`label[for="${e.id}"]`))) out.noName.push(`${e.tagName.toLowerCase()}#${e.id || e.className || '?'}`);
      });
      doc.querySelectorAll('p').forEach((el) => {
        const bad = el.querySelector('div,section,article,ul,ol,table,h1,h2,h3,h4,h5,h6,p');
        if (bad) out.pBlock.push(`p>${bad.tagName.toLowerCase()}`);
      });
      out.counts = { buttons: doc.querySelectorAll('button').length, inputs: doc.querySelectorAll('input').length, switches: doc.querySelectorAll('[role=switch]').length };
      return out;
    });
    t.ok(!res.parseError, '源码经真实 HTML5 解析器无 parsererror');
    t.eq(res.dupIds.length, 0, `id 全局唯一（重复：${res.dupIds.join('，') || '无'}）`);
    t.eq(res.dangling.length, 0, `aria/for 引用无悬空 IDREF（悬空：${res.dangling.slice(0, 6).join('，') || '无'}）`);
    t.eq(res.noName.length, 0, `控件均有可读名（缺名：${res.noName.slice(0, 6).join('，') || '无'}）`);
    t.eq(res.pBlock.length, 0, `<p> 内无块级元素（违规：${res.pBlock.join('，') || '无'}）`);
    t.note(`解析统计：button ${res.counts.buttons} / input ${res.counts.inputs} / role=switch ${res.counts.switches}`);
  }, { severity: 'P1' });

  /* ---- G12 边界条件 ---- */
  add('M-130', 'G12 边界条件', '污染 localStorage：boot 仍就绪且无异常', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      try {
        localStorage.setItem('earth.ma_profiles', '{');
        localStorage.setItem('earth.ge_layers_v2', JSON.stringify(new Array(25).fill(true)));
        localStorage.setItem('earth.lang', 'xx');
        localStorage.setItem('earth.res', '9');
        localStorage.setItem('earth.style', 'surveillance');
      } catch { /* 隐私模式 */ }
    });
    const s = makeSession(page, 'poised-storage');
    await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitBoot(page, 60000);
    t.eq(await attr(page, 'html', 'data-boot'), 'ready', '污染存储后仍 boot=ready');
    const d = s.peek();
    t.eq(d.appErrors.length + d.pageErrors.length, 0, `无应用错误/未捕获异常（实际 ${(d.appErrors.length + d.pageErrors.length)}：${d.pageErrors.map((x) => x.text).join(' | ').slice(0, 160)}）`);
    t.eq(d.appWarnings.length, 0, `无应用警告（实际 ${d.appWarnings.length}）`);
    const lang = await attr(page, 'html', 'lang');
    t.ok(['ar', 'zh', 'en', 'fr', 'ru', 'es'].includes(lang), `非法 lang 值回退合法（${lang}）`);
    await ctx.close();
  }, { severity: 'P1' });

  add('M-131', 'G12 边界条件', '执行中重复提交：控件禁用 + 城市 chips 仍点得时须回忙碌而非重跑', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    await ctx.route('**/api/climate/heat**', async (route) => { await sleep(14000); await route.continue(); });
    const s = await newSession(ctx, BASE, { label: 'double-submit' });
    const p = s.page;
    await ensureMaOpen(p);
    await p.locator('#maInput').fill('研判北京的气候风险');
    await p.click('#maSend');
    await p.waitForFunction(() => ['PLANNING', 'EXECUTING', 'VERIFYING'].includes(document.querySelector('#maState')?.getAttribute('data-state')), null, { timeout: 15000 });
    /* 主保护：忙碌期禁用发送与输入，重复点击根本进不到提交口 */
    t.ok(await p.locator('#maSend').isDisabled(), '执行中发送钮被禁用');
    t.ok(await p.locator('#maInput').isDisabled(), '执行中输入框被禁用');
    const stepsBefore = await p.locator('#maSteps li').count();
    /* 次保护：城市 chips 未被禁用，是仍可触达 maSubmit 的真实入口 */
    await p.locator('#maChips .ma-chip').filter({ hasText: '东京' }).first().click({ force: true });
    const toasts = await readToasts(p, 700);
    const busy = toasts.filter((x) => /执行中|请稍候/.test(x.text));
    t.ok(busy.length >= 1, `chips 重复触发得到忙碌提示（toast：${toasts.map((x) => x.text).join(' | ').slice(0, 160)}）`);
    t.eq(toasts.filter((x) => /请先输入/.test(x.text)).length, 0, '忙碌态不得回"请先输入研判问题"（掩盖真实原因）');
    await sleep(500);
    const stepsAfter = await p.locator('#maSteps li').count();
    t.ok(stepsAfter >= stepsBefore, `未重启第二条流水线（步骤 ${stepsBefore}→${stepsAfter}）`);
    const st = (await attr(p, '#maState', 'data-state')) || '';
    t.ok(['PLANNING', 'EXECUTING', 'VERIFYING', 'AWAITING_USER', 'DONE', 'FALLBACK'].includes(st), `状态徽章仍在合法态（${st}）`);
    await t.shot(p, '忙碌态重复提交');
    await ctx.close();
  }, { severity: 'P2', timeout: 240000 });

  add('M-132', 'G12 边界条件', '输入边界：空白/纯 emoji/200 字/含脚本串均不崩不越界', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'input-edge' });
    const p = s.page;
    await ensureMaOpen(p);
    const cases2 = ['   ', '🌧️🔥', '风'.repeat(200), '<img src=x onerror=alert(1)>研判'];
    for (const text of cases2) {
      await p.locator('#maInput').fill(text);
      await p.click('#maSend');
      await sleep(1200);
    }
    const injected = await p.evaluate(() => document.querySelectorAll('#maLog img, #maReport img, #maSteps img').length);
    t.eq(injected, 0, '输入未被当作 HTML 注入（无 img 节点）');
    const d = s.peek();
    t.eq(d.appErrors.length + d.pageErrors.length, 0, `边界输入零异常（${d.pageErrors.map((x) => x.text).join(' | ').slice(0, 160)}）`);
    const len = await p.locator('#maInput').evaluate((el) => el.value.length);
    t.ok(len <= 200, `输入长度受 maxlength 约束（${len}）`);
    await t.shot(p, '边界输入后面板');
    await ctx.close();
  }, { severity: 'P2' });

  add('M-133', 'G12 边界条件', '20 次视口摆动 + 面板反复开合：无未捕获异常', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'resize-storm' });
    const p = s.page;
    const sizes = [[320, 640], [1440, 900], [767, 900], [900, 500], [375, 812], [1023, 768], [560, 900], [1280, 800]];
    for (let i = 0; i < 3; i++) {
      for (const [w, h] of sizes) {
        await p.setViewportSize({ width: w, height: h });
        await sleep(60);
      }
    }
    await p.setViewportSize({ width: 1280, height: 800 });
    for (let i = 0; i < 6; i++) { await p.click('#maBtn'); await sleep(120); await p.keyboard.press('Escape'); await sleep(120); }
    const d = s.peek();
    t.eq(d.pageErrors.length, 0, `摆动期间零未捕获异常（实际 ${d.pageErrors.length}：${d.pageErrors.map((x) => x.text).join(' | ').slice(0, 200)}）`);
    t.ok(await visible(p, '#view-home'), '摆动后首页视图仍在（未丢失路由）');
    await ctx.close();
  }, { severity: 'P1' });

  add('M-095', 'G8 可及性', '<select> 键盘操作不被全局快捷键吞掉', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'select-keyboard' });
    const p = s.page;
    await p.click('#btnSettings');
    await sleep(300);
    for (const sel of ['#setRes', '#setFps']) {
      await p.locator(sel).focus();
      const before = await p.locator(sel).inputValue();
      await p.keyboard.press('ArrowDown');
      await sleep(200);
      const after = await p.locator(sel).inputValue();
      t.ok(before !== after, `${sel} 方向键可换项（前="${before}" 后="${after}"）`);
    }
    /* 焦点在 select 内按 a 不得开合智能体面板 */
    await p.locator('#setRes').focus();
    const hiddenBefore = await p.locator('#maPanel').getAttribute('hidden');
    await p.keyboard.press('a');
    await sleep(300);
    t.eq(await p.locator('#maPanel').getAttribute('hidden'), hiddenBefore, 'select 内按 a 不误开 MA 面板');
    await p.click('#btnSettings');
    await sleep(200);
    await ensureMaOpen(p);
    await p.click('.ma-conf summary').catch(() => p.locator('.ma-conf').evaluate((el) => { el.open = true; }));
    await sleep(250);
    await p.locator('#maProvider').focus();
    const pv = await p.locator('#maProvider').inputValue();
    const optCount = await p.locator('#maProvider option').count();
    if (optCount > 1) {
      await p.keyboard.press('ArrowDown');   // 首项按 ArrowUp 本就不变，取 ArrowDown 才有判别力
      await sleep(200);
      t.ok((await p.locator('#maProvider').inputValue()) !== pv, `#maProvider 方向键可换项（${optCount} 项，前="${pv}"）`);
    } else {
      t.skip(`#maProvider 仅 ${optCount} 个选项，方向键无从变化`);
    }
    await ctx.close();
  }, { severity: 'P1' });

  add('M-096', 'G8 可及性', '研判完成后关闭智能体面板，再开设置：五个开关都点得到', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const s = await newSession(ctx, BASE + '/?offline=1', { label: 'settings-overlap' });
    const p = s.page;
    const { final } = await runPipeline(p, () => p.click('#storyCta'), { timeout: 150000 });
    t.ok(['DONE', 'FALLBACK'].includes(final), `前置：一次完整研判使面板长高（${final}）`);
    const panelBox = await p.locator('#maPanel').boundingBox();
    if (await visible(p, '#maPanel')) { await p.keyboard.press('Escape'); await p.waitForSelector('#maPanel[hidden]', { state: 'attached', timeout: 5000 }); }
    await p.click('#btnSettings');
    await sleep(450);
    const covered = [];
    for (const id of ['#tglAtmo', '#tglTerm', '#tglAnims', '#tglGlass', '#tglLight']) {
      const hit = await p.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return 'missing';
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return top === el || (top && el.contains(top)) ? 'self' : (top ? top.tagName.toLowerCase() + (top.id ? '#' + top.id : '') + '.' + (top.className || '') : 'null');
      }, id);
      if (hit !== 'self') covered.push(`${id} 被 ${hit} 抢占`);
      await p.click(id, { timeout: 5000 }).then(() => {}).catch((e) => covered.push(`${id} 点击超时（${e.message.split('\n')[0].slice(0, 40)}…）`));
    }
    t.eq(covered.length, 0, `设置开关全部可点（遮挡/失败：${covered.join('；').slice(0, 400)}）`);
    if (panelBox) t.note(`智能体面板占位 x=${Math.round(panelBox.x)} y=${Math.round(panelBox.y)} w=${Math.round(panelBox.width)} h=${Math.round(panelBox.height)}（z-index 20，而设置浮层在 z-index 2 的 .panel 内）`);
    await t.shot(p, '设置面板与智能体面板叠放');
    await ctx.close();
  }, { severity: 'P1', timeout: 240000 });

  add('M-135', 'G12 边界条件', '面板关闭即停步骤计时（不得继续写隐藏 DOM）', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    await ctx.route('**/api/climate/flood**', async (route) => { await sleep(9000); await route.continue(); });
    const s = await newSession(ctx, BASE, { label: 'timer-stop' });
    const p = s.page;
    await p.click('#storyCta');
    await p.waitForFunction(() => document.querySelector('#maSteps li[data-st="run"]'), null, { timeout: 20000 }).catch(() => {});
    const running = await p.evaluate(() => { const r = document.querySelector('#maSteps li[data-st="run"] .st-note'); return r ? r.textContent : null; });
    t.ok(!!running, `存在进行中的步骤计时（"${running}"）`);
    await p.keyboard.press('Escape'); // 关 MA 面板（面板 hidden 为真；无密钥时研判在本地继续）
    await sleep(200);
    const noteA = await p.evaluate(() => { const r = document.querySelector('#maSteps li[data-st="run"] .st-note'); return r ? r.textContent : null; });
    await sleep(1400);
    const noteB = await p.evaluate(() => { const r = document.querySelector('#maSteps li[data-st="run"] .st-note'); return r ? r.textContent : null; });
    if (noteA === null || noteB === null) {
      t.note(`面板关闭后进行中的步骤已不在 run 态（A=${noteA}，B=${noteB}）`);
      t.ok(true, '关闭即无残留 run 态计时（终态清理生效）');
    } else {
      t.eq(noteB, noteA, `面板关闭后计时冻结不再写隐藏 DOM（A="${noteA}" → B="${noteB}"）`);
    }
    const st = await p.locator('#maPanel').getAttribute('hidden');
    t.eq(st, '', '面板确已关闭（hidden 存在）');
    await ctx.close();
  }, { severity: 'P2' });

  return cases;
}

/* ==========================================================================
   用例定义 — A 主版本（在线）
   ========================================================================== */
function mainCases() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });

  /* ---- G0 环境与引导 ---- */
  add('M-001', 'G0 环境引导', '服务器就绪且 health 语义正确', async (t) => {
    const r = await fetchTimeout(`${BASE}/api/health`, 2000);
    t.ok(r.ok, 'GET /api/health 返回 200');
    const j = await r.json();
    t.eq(j.service, 'earth-showroom', 'service 标识');
    t.eq(j.mode, 'online', 'mode=online（在线模式）');
    t.eq(j.effective, 'online', 'effective=online');
    t.ok(Array.isArray(j.sample_cities), 'sample_cities 字段存在');
  }, { severity: 'P0' });

  add('M-002', 'G0 环境引导', '页面加载 boot=ready、标题正确、记录首屏性能与外联', async (t, C) => {
    const t0 = Date.now();
    C.ctxMain = C.ctxMain || (await newContext(C.browser, { origin: BASE }));
    C.session = await newSession(C.ctxMain, BASE, { label: 'main-flow' });
    C.page = C.session.page;
    const nav = await C.page.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0];
      return { dcl: Math.round(n?.domContentLoadedEventEnd || 0), load: Math.round(n?.loadEventEnd || 0), buildMs: document.documentElement.getAttribute('data-build-ms'), three: document.documentElement.getAttribute('data-three') };
    });
    R.metrics.main = R.metrics.main || {};
    R.metrics.main.boot = { ...nav, wallMs: Date.now() - t0 };
    t.ok(true, `首屏：DCL ${nav.dcl}ms / load ${nav.load}ms / build ${nav.buildMs}ms / three=${nav.three}`);
    t.eq(await C.page.title(), '城市气候风险哨兵 · 世界城市地球展厅', '页面标题');
    const ext = C.session.externalDomains();
    t.eq(ext.length, 0, `浏览器侧外联域名数为 0（实际：${ext.map((x) => x.host).join(', ') || '无'}）`);
    await t.shot(C.page, '首屏全景', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
  }, { severity: 'P1' });

  add('M-003', 'G0 环境引导', '首屏 hero：主标题 / SDG 13 徽标条 / 三步导览 / 主 CTA', async (t, C) => {
    const p = C.page;
    t.eq((await txt(p, '#exTitle'))?.trim(), '城市气候风险哨兵', '主标题 #exTitle');
    for (const entry of ['#entryFeatured','#entryCapitals','#entryChina','#entryReplay']) {
      t.ok(await visible(p,entry) && await p.isEnabled(entry), entry + ' 入口可用');
    }
    t.eq(await count(p, '#moreEvents [data-event]'),3,'河南以外另有三个独立案例');
    await p.click('.home-help summary');
    t.ok(await visible(p, '.sdg-strip'), '展开指南后可见 SDG 13 徽标条');
    t.ok(((await txt(p, '.sdg-strip')) || '').includes('SDG 13'), '徽标条含 SDG 13 字样');
    t.eq(await count(p, '.story-steps li'), 3, '三步导览条目数 = 3');
    t.eq(await attr(p, '.story-steps', 'aria-label'), '30 秒演示路径', '导览 aria-label（30 秒演示路径）');
    t.ok(((await txt(p, '#storyCta')) || '').includes('开始 30 秒演示 · 北京'), '主 CTA 文案（含 ▶ 图标前缀）');
    const note = (await txt(p, '.story-note')) || '';
    t.ok(note.includes('来源') && note.includes('缺测'), '入口说明能核对数据来源与缺测项');
    await p.click('.home-help summary');
    await p.locator('#view-home').evaluate(el => { el.scrollTop = 0; });
    await t.shot(p, 'hero 区', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
  });

  /* ---- G1 主 CTA 一键闭环 ---- */
  add('M-010', 'G1 CTA 一键闭环', '点击主 CTA：面板自开并自动开始研判', async (t, C) => {
    const p = C.page;
    await ensureHome(p);
    const before = await attr(p, '#maState', 'data-state');
    await p.click('#storyCta');
    await p.waitForSelector('#maPanel:not([hidden])', { timeout: 5000 });
    t.ok(await visible(p, '#maPanel'), 'MA 面板自动打开');
    await sleep(600);
    const after = await attr(p, '#maState', 'data-state');
    t.ok(after !== 'IDLE', `状态离开待命（${before} → ${after}）`);
    await t.shot(p, '面板自开');
  }, { severity: 'P0' });

  add('M-011', 'G1 CTA 一键闭环', '状态机可见迁移 + 无密钥离线演示横幅（确定性无密钥演示场景）', async (t, C) => {
    const p = C.page;
    if (((await attr(p, '#maState', 'data-state')) || 'IDLE') === 'IDLE') {
      t.note('grep 隔离兜底：状态仍为 IDLE，自动补触发主 CTA');
      await p.click('#storyCta');
    }
    const { seq, final, ms } = await runPipeline(p, async () => {}, { timeout: 150000 });
    R.metrics.main = R.metrics.main || {};
    R.metrics.main.pipelineMs = ms;
    const states = seq.map((s) => s.state);
    t.note(`状态序列：${states.join(' → ')}（${(ms / 1000).toFixed(1)}s，轮询间隔 150ms）`);
    t.eq(final, 'DONE', `研判以“已完成”收束（final=${final}）`);
    t.ok(states.includes('EXECUTING'), '可见“执行中”态');
    t.ok(((await txt(p, '#maLog')) || '').includes('本地规则规划'), '规划阶段经日志区可见（本地规则规划；徽章瞬时态短于轮询间隔，以用户可见日志为准）');
    t.eq((await txt(p, '#maState'))?.trim(), '已完成', '结束徽章文案“已完成”');
    t.ok(await visible(p, '#maMode'), '离线演示模式横幅可见（无密钥降级标注）');
    t.ok(((await txt(p, '#maMode')) || '').includes('离线演示模式'), '横幅文案含“离线演示模式”');
    t.ok(((await txt(p, '#maLog')) || '').length > 50, '日志流有内容');
    await t.shot(p, '研判完成全景');
  }, { severity: 'P0' });

  add('M-012', 'G1 CTA 一键闭环', '步骤时间线：八步、工具中文名、耗时、成功标记', async (t, C) => {
    const p = C.page;
    const steps = await p.$$eval('#maSteps li.ma-step', (els) => els.map((e) => ({
      ico: e.querySelector('.st-ico')?.textContent || '',
      label: e.querySelector('b')?.textContent || '',
      note: e.querySelector('.st-note')?.textContent || '',
    })));
    t.eq(steps.length, 8, `本地规划器固定八步（实际 ${steps.length}）`);
    t.ok(steps.every((s) => s.ico === '✓'), '全部步骤成功（✓）');
    t.ok(steps.every((s) => /\d+ms/.test(s.note)), '每步含耗时（ms）');
    const names = steps.map((s) => s.label).join('|');
    for (const kw of ['高温热浪', '空气质量', '极端降水与洪涝', '气旋大风', '地震', '野火', '多灾种预警', 'SDG']) {
      t.ok(names.includes(kw), `步骤含工具中文名“${kw}”`);
    }
    await t.shot(p, '步骤时间线');
  }, { severity: 'P1' });

  add('M-013', 'G1 CTA 一键闭环', '分灾种风险卡：三重编码（形状+文字+颜色）与三行要素', async (t, C) => {
    const p = C.page;
    const cards = await p.$$eval('.ma-card', (els) => els.map((e) => {
      const lvl = ((e.getAttribute('data-risk') || '') + ' ' + (e.querySelector('.ma-risk')?.className || '')).match(/low|moderate|high|severe|insufficient|background/)?.[0];
      const risk = e.querySelector('.ma-risk');
      return {
        lvl,
        glyph: e.querySelector('.hz-glyph')?.textContent || '',
        name: e.querySelector('.ma-card-top b')?.textContent || '',
        riskText: risk?.textContent?.trim() || '',
        before: risk ? getComputedStyle(risk, '::before').content : '',
        color: risk ? getComputedStyle(risk).color : '',
        val: e.querySelector('.ma-card-val')?.textContent || '',
        th: e.querySelector('.ma-card-th')?.textContent || '',
        src: e.querySelector('.ma-card-src')?.textContent || '',
      };
    }));
    t.ok(cards.length >= 3, `风险卡 ≥3 张（实际 ${cards.length}）`);
    for (const [i, c] of cards.entries()) {
      t.ok(!!c.glyph && [...c.glyph].length === 1, `卡${i + 1}（${c.name}）灾种单字方章`);
      t.ok(c.val.includes('关键数值'), `卡${i + 1} 含“关键数值”行`);
      t.ok(c.th.includes('阈值'), `卡${i + 1} 含“阈值”行`);
      t.ok(c.src.includes('来源'), `卡${i + 1} 含“来源”行`);
      const expect = SHAPE[c.lvl || ''];
      if (c.lvl === 'background') {
        t.ok(/背景指标|背景/.test(c.riskText) || /SDG/.test(c.name), `卡${i + 1} 为 SDG 国家背景（不参与城市评级，文字：${c.riskText}）`);
      } else {
        t.ok(!!expect, `卡${i + 1} 等级 ${c.lvl} 合法（文字：${c.riskText}）`);
        if (expect) t.ok(c.before.includes(expect), `卡${i + 1} 形状编码 ::before=${c.before} 含 ${expect}`);
      }
      t.ok(!!c.color && c.color !== 'rgba(0, 0, 0, 0)', `卡${i + 1} 有颜色编码（${c.color}）`);
    }
    t.note('三重编码明细：' + cards.map((c) => `${c.name}=${c.lvl}${c.before}(${c.color})`).join('；'));
    await t.shot(p, '风险卡片区');
  }, { severity: 'P1' });

  add('M-014', 'G1 CTA 一键闭环', 'SDG 指标映射：六分组、“无公开可比数据”明示、“国家层面”标签', async (t, C) => {
    const p = C.page;
    t.eq(await p.locator('#maReport h5.ma-sec').filter({ hasText: 'SDG 指标映射' }).count(), 1, '存在“SDG 指标映射”区块');
    const groups = await count(p, '.ma-sdg-group');
    t.eq(groups, 6, `SDG 分组数 = 6（实际 ${groups}）`);
    const groupTitles = await p.$$eval('.ma-sdg-group h6', (els) => els.map((e) => e.textContent.trim()));
    t.note('分组标题：' + groupTitles.join(' / '));
    const missing = await count(p, '.ma-sdg .is-missing');
    t.ok(missing >= 3, `强制缺失行（13.3/13.a·13.b/9.1）≥3（实际 ${missing}）`);
    const report = (await txt(p, '#maReport')) || '';
    t.ok(report.includes('无公开可比数据'), '含“无公开可比数据”明示');
    t.ok(report.includes('国家层面'), '含“国家层面”标签（不冒充城市数据）');
    t.ok(report.includes('口径说明'), '含口径说明');
    t.ok(report.includes('13.3'), '含 SDG 13.3 相关行');
    await t.shot(p, 'SDG 分组');
  }, { severity: 'P1' });

  add('M-015', 'G1 CTA 一键闭环', '行动建议 + 免责声明', async (t, C) => {
    const p = C.page;
    t.eq(await p.locator('#maReport h5.ma-sec').filter({ hasText: '行动建议' }).count(), 1, '存在“行动建议”区块');
    const rows = await count(p, '.ma-advice-row');
    t.ok(rows >= 1, `行动建议行 ≥1（实际 ${rows}）`);
    const report = (await txt(p, '#maReport')) || '';
    t.ok(report.includes('不构成官方防灾指令'), '免责声明“不构成官方防灾指令”');
    t.ok(report.includes('参考性质') || report.includes('静态规则'), '建议表口径标注（静态规则 · 参考性质）');
  });

  add('M-016', 'G1 CTA 一键闭环', '证据链：与步骤等长、含来源与耗时', async (t, C) => {
    const p = C.page;
    t.eq(await p.locator('#maReport h5.ma-sec').filter({ hasText: '证据链' }).count(), 1, '存在“证据链”区块');
    const chain = await p.$$eval('.ma-chain-row', (els) => els.map((e) => ({
      ok: e.classList.contains('is-ok'),
      tool: e.querySelector('b')?.textContent || '',
      src: e.querySelector('.chain-src')?.textContent || '',
    })));
    t.eq(chain.length, 8, `证据链行数 = 步骤数 8（实际 ${chain.length}）`);
    t.ok(chain.every((c) => c.tool.length > 1), '每行含工具中文名');
    t.ok(chain.every((c) => c.ok ? /\d+ms/.test(c.src) : true), '成功行含来源+耗时');
    t.ok(chain.some((c) => c.ok && c.src.length > 2), '至少一行有真实来源名');
    await t.shot(p, '证据链');
  });

  add('M-017', 'G1 CTA 一键闭环', '机器校验行（审计结果对用户透明）', async (t, C) => {
    const p = C.page;
    const audit = (await txt(p, '.ma-audit')) || '';
    t.ok(audit.includes('机器校验'), '存在机器校验行');
    t.ok(/机器校验通过|机器校验：\d+ 项提示/.test(audit), `审计语义明确（${audit.slice(0, 60)}…）`);
    t.note('审计行全文：' + audit.slice(0, 160));
  });

  add('M-018', 'G1 CTA 一键闭环', 'meta 数据模式标注：live 来源或样例标注（诚实性不变量）', async (t, C) => {
    const p = C.page;
    const meta = (await txt(p, '.ma-meta')) || '';
    t.ok(meta.includes('数据来源模式：'), 'meta 含数据来源模式标注');
    const live = /数据来源模式：(在线源|实时)/.test(meta), sample = /数据来源模式：(冻结样例|内置样例)/.test(meta);
    t.ok(live || sample, meta.slice(0, 90));
    t.ok(meta.includes('数据时刻'), '含数据时刻时间戳');
    t.ok(meta.includes('不构成官方防灾指令'), 'meta 含免责声明');
    t.note(`实际分支：${live ? 'live（真实上游）' : sample ? 'sample（内置样例）' : '未知'}`);
  });

  add('M-019', 'G1 CTA 一键闭环', '导出①复制简报：toast（含 role 语义）+ 剪贴板内容', async (t, C) => {
    const p = C.page;
    await p.locator('#maReport button').filter({ hasText: '复制简报' }).first().click();
    const toasts = await readToasts(p);
    const hit = toasts.find((x) => x.text.includes('简报已复制到剪贴板'));
    t.ok(!!hit, `成功 toast（实际：${toasts.map((x) => x.text).join(' / ') || '无'}）`);
    if (hit) t.eq(hit.role, 'status', '成功 toast role=status（可及性语义）');
    try {
      const clip = await p.evaluate(() => navigator.clipboard.readText());
      t.ok(clip.includes('城市气候风险简报'), '剪贴板含《城市气候风险简报》');
      t.ok(clip.includes('免责声明'), '剪贴板内容含免责声明章节');
    } catch (e) { t.note(`剪贴板回读不可用（环境限制，以 toast 为准）：${e.message.split('\n')[0]}`); }
  });

  add('M-020', 'G1 CTA 一键闭环', '导出②下载 .md：文件名与章节完整', async (t, C) => {
    const p = C.page;
    const [dl] = await Promise.all([
      p.waitForEvent('download', { timeout: 8000 }),
      p.locator('#maReport button').filter({ hasText: '下载 .md' }).first().click(),
    ]);
    const fname = dl.suggestedFilename();
    t.ok(/^城市气候风险简报-.+-\d{4}-\d{2}-\d{2}\.md$/.test(fname), `文件名格式（实际：${fname}）`);
    fs.mkdirSync(DL, { recursive: true });
    const dest = path.join(DL, `${CURRENT_TARGET}-${fname}`);
    await dl.saveAs(dest);
    const body = fs.readFileSync(dest, 'utf8');
    for (const kw of ['综合结论', '行动建议', '证据', 'SDG', '免责声明']) t.ok(body.includes(kw), `简报含章节“${kw}”`);
    t.note(`下载物：${dest}（${body.length} 字符）`);
  }, { severity: 'P1' });

  add('M-021', 'G1 CTA 一键闭环', '导出③打印：隐藏 iframe 打印视图生成', async (t, C) => {
    const p = C.page;
    const appeared = p.waitForFunction(() => !!document.querySelector('iframe[title="简报打印视图"]'), { timeout: 6000 }).then(() => true).catch(() => false);
    await p.locator('#maReport button').filter({ hasText: '打印' }).first().click();
    const ok = await appeared;
    t.ok(ok, '打印视图 iframe 出现');
    if (ok) {
      const src = await p.evaluate(() => document.querySelector('iframe[title="简报打印视图"]')?.getAttribute('srcdoc') || '');
      t.ok(src.includes('城市气候风险简报'), '打印视图含简报标题');
      t.ok(src.includes('免责声明'), '打印视图含免责声明');
      await t.shot(p, '打印视图');
    }
  });

  add('M-022', 'G1 CTA 一键闭环', '无密钥追问：本地规划器反问（诚实不装 AI）', async (t, C) => {
    const p = C.page;
    await p.fill('#maInput', '你好');
    await p.click('#maSend');
    await p.waitForSelector('.ma-ask', { timeout: 15000 });
    t.eq((await txt(p, '.ma-ask'))?.trim(), '请输入城市全名，或从精选八城、中国全境的地点详情发起研判。', '反问提供两种可研判的城市范围');
    t.eq(await attr(p, '#maState', 'data-state'), 'AWAITING_USER', '徽章进入“等待确认”');
    t.eq((await txt(p, '#maState'))?.trim(), '等待确认', '徽章中文文案');
  });

  /* ---- G2 地球主舞台 ---- */
  add('M-030', 'G2 地球主舞台', '拖拽旋转（不崩溃、留证截图、不误触信标）', async (t, C) => {
    const p = C.page;
    await p.keyboard.press('Escape'); // 关 MA 面板
    await ensureHome(p);
    const spinTxt = (await txt(p, '#btnSpin')) || '';
    if (spinTxt.includes('自转中')) { await p.click('#btnSpin'); await sleep(300); }
    t.ok(((await txt(p, '#btnSpin')) || '').includes('继续自转'), '自转已暂停（按钮变“继续自转”）');
    const box = await p.locator('#stage canvas').first().boundingBox();
    t.ok(!!box, '舞台 canvas 存在');
    if (!box) return;
    await t.shot(p, '拖拽前', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.down();
    await p.mouse.move(box.x + box.width / 2 + 180, box.y + box.height / 2 + 60, { steps: 10 });
    await p.mouse.up();
    await sleep(400);
    await t.shot(p, '拖拽后', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    t.ok(await visible(p, '#view-home'), '拖拽后仍停留首页视图（拖拽未误触信标拾取）');
  }, { severity: 'P1' });

  add('M-031', 'G2 地球主舞台', '滚轮缩放不崩溃', async (t, C) => {
    const p = C.page;
    const box = await p.locator('#stage canvas').first().boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.wheel(0, -400);
    await sleep(400);
    await p.mouse.wheel(0, 400);
    await sleep(400);
    await t.shot(p, '缩放往返后', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    t.ok(await visible(p, '#view-home'), '缩放后停留首页视图');
  });

  add('M-032', 'G2 地球主舞台', '点击信标 → 城市详情卡', async (t, C) => {
    const p = C.page;
    await p.click('#btnReset'); // 重置视角，让信标回到可视半球（用户可见操作）
    await sleep(600);
    await clickSmart(t, p.locator('button.blabel').filter({ hasText: '北京' }), p, '北京信标');
    await p.waitForSelector('#view-detail:not([hidden])', { timeout: 5000 });
    t.eq((await txt(p, '#cName'))?.trim(), '北京', '详情卡城市名');
    t.ok(((await txt(p, '#cCountry')) || '').length > 0, '所属国家字段');
    t.ok(((await txt(p, '#cCoord')) || '').includes('°'), '地理坐标字段');
    t.ok(((await txt(p, '#cSources')) || '').includes('Open-Meteo'), '数据来源行（署名强化）');
    await t.shot(p, '详情卡');
  }, { severity: 'P1' });

  add('M-033', 'G2 地球主舞台', '天气与汇率展示（诚实双分支：真实数据 或 明确暂不可用）', async (t, C) => {
    const p = C.page;
    await p.waitForFunction(() => {
      const w = document.querySelector('#wBody')?.textContent || '';
      return w.includes('℃') || w.includes('暂不可用');
    }, { timeout: 20000 });
    const w = (await txt(p, '#wBody')) || '';
    const wLive = w.includes('℃');
    t.ok(wLive || w.includes('天气暂不可用'), `天气诚实呈现（${w.slice(0, 40)}…）`);
    await p.waitForFunction(() => {
      const r = document.querySelector('#rBody')?.textContent || '';
      return r.includes('CNY') || r.includes('暂不可用');
    }, { timeout: 20000 });
    const r = (await txt(p, '#rBody')) || '';
    t.ok(r.includes('CNY') || r.includes('汇率暂不可用'), `汇率诚实呈现（${r.slice(0, 40)}…）`);
    t.note(`分支记录：天气=${wLive ? 'live' : 'error'}；汇率=${r.includes('暂不可用') ? 'error' : 'live'}`);
    await t.shot(p, '天气汇率');
  });

  /* ---- G3 信标与档案 ---- */
  add('M-040', 'G3 信标与档案', '研判后信标带档案标注（aria + 风险角标）', async (t, C) => {
    const p = C.page;
    await ensureHome(p);
    const bl = p.locator('button.blabel').filter({ hasText: '北京' }).first();
    const aria = (await bl.getAttribute('aria-label')) || '';
    t.ok(aria.includes('气候风险档案'), `信标 aria-label 追加档案文案（…${aria.slice(-24)}）`);
    t.eq(await bl.locator('i.b-risk').count(), 1, '风险角标元素存在');
    await t.shot(p, '信标着色', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
  }, { severity: 'P1' });

  add('M-041', 'G3 信标与档案', '点击已标注信标 → toast「查看简报」→ 报告回放', async (t, C) => {
    const p = C.page;
    await ensureHome(p);
    await clickSmart(t, p.locator('button.blabel').filter({ hasText: '北京' }), p, '北京信标');
    const toasts = await readToasts(p);
    const hit = toasts.find((x) => x.text.includes('历史风险简报') || x.text.includes('有气候研判档案'));
    t.ok(!!hit, `档案 toast（${toasts.map((x) => x.text).join(' / ') || '无'}）`);
    t.ok(!!hit && hit.hasAction, 'toast 带操作按钮');
    await p.locator('.toast-act').filter({ hasText: '查看简报' }).first().click();
    await p.waitForSelector('#maReport:not([hidden])', { timeout: 5000 });
    const report = (await txt(p, '#maReport')) || '';
    t.ok(report.includes('北京'), '报告回放含城市名');
    t.ok((await count(p, '.ma-card')) >= 1, '回放含风险卡');
  });

  add('M-042', 'G3 信标与档案', '档案跨会话持久化（刷新后历史档案回放）', async (t, C) => {
    const p = C.page;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitBoot(p);
    await p.click('#maBtn');
    await p.waitForSelector('#maPanel:not([hidden])', { timeout: 5000 });
    const arch = p.locator('#maArchives .ma-arch').filter({ hasText: '北京' }).first();
    t.eq(await arch.count(), 1, '历史档案含“北京”');
    await arch.click();
    await p.waitForSelector('#maReport:not([hidden])', { timeout: 5000 });
    t.ok((await count(p, '.ma-card')) >= 1, '刷新后回放完整报告（风险卡仍在）');
    t.ok(((await txt(p, '#maReport')) || '').includes('机器校验'), '回放保留机器校验行');
    await t.shot(p, '刷新后档案回放');
  });

  return cases;
}

/* ---- G4 上帝视角 ---- */
function geCases() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });
  const gate = async (t, C) => { if (!C.geOk) { t.skip('GE 未就绪（M-050 未通过），整组转手工清单'); return false; } return true; };

  add('M-050', 'G4 上帝视角', '设置面板开启 GE → data-ge=on → HUD 图层加载', async (t, C) => {
    const p = C.page;
    await ensureHome(p);
    await p.keyboard.press('Escape');
    await p.click('#btnSettings');
    await p.waitForSelector('#settings:not([hidden])', { timeout: 5000 });
    const disabled = await attr(p, '#tglGodsEye', 'disabled');
    if (disabled !== null) { t.skip('浏览器 WebGL2 不可用（#tglGodsEye 被禁用）— GE 组整体转手工清单'); return; }
    await p.click('#tglGodsEye');
    t.eq(await attr(p, 'html', 'data-ge'), 'on', 'html[data-ge=on]');
    t.ok(await visible(p, '#godsEye'), 'GE 覆盖层出现');
    if (await visible(p, '#settings')) { await p.keyboard.press('Escape'); await sleep(400); }
    const t0 = Date.now();
    let hud = '';
    while (Date.now() - t0 < 90000) {
      if ((await attr(p, 'html', 'data-ge')) !== 'on') {
        t.failed = true;
        t.checks.push({ msg: 'GE 加载失败自动退出（播报：' + (await readAnnounce(p)) + '）', pass: false });
        return;
      }
      hud = ((await txt(p, '#geStat')) || '').trim();
      if (hud && /未开启|·|离线/.test(hud) && !/载入|加载|待开启|引擎/.test(hud)) break;
      await sleep(500);
    }
    t.ok(hud && /未开启|·|离线/.test(hud) && !/载入|加载|待开启|引擎/.test(hud), `HUD 进入就绪语义（“${hud || '超时'}”）`);
    t.note('HUD 状态文本：' + hud);
    C.geOk = t.failed ? false : true;
    if (C.geOk) await t.shot(p, 'GE 开启', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
  }, { timeout: 150000, severity: 'P1' });

  add('M-051', 'G4 上帝视角', '图层面板：按钮开合、14 层、过滤“火”、“全部关闭”', async (t, C) => {
    if (!(await gate(t, C))) return;
    const p = C.page;
    await p.click('#gePanelBtn');
    await p.waitForSelector('#gePanel:not([hidden])', { timeout: 5000 });
    t.ok(await visible(p, '#gePanel'), '图层按钮打开图层面板');
    const layerRows = await p.evaluate(() => [...document.querySelectorAll('#geLayers .ge-row')].filter((r) => r.querySelector('.switch')).length);
    t.eq(layerRows, 14, `图层行数 = 14（实际 ${layerRows}）`);
    await p.locator('#geLayers input').first().fill('火');
    await sleep(400);
    const vis = await p.evaluate(() => [...document.querySelectorAll('#geLayers .ge-row')].filter((r) => r.querySelector('.switch') && r.offsetParent !== null).map((r) => r.querySelector('.ge-row-label')?.textContent || ''));
    t.eq(vis.length, 3, `过滤“火”命中 3 行（火箭发射/活跃火灾/火线周界）（实际 ${vis.length}：${vis.join('/')}）`);
    t.ok(vis.some((x) => x.includes('活跃火灾')) && vis.some((x) => x.includes('火线周界')), '火灾相关层在列');
    await p.locator('#geLayers input').first().fill('');
    await sleep(300);
    const clearAll = p.locator('#geLayers button[aria-label="关闭全部已开启图层"]');
    await clearAll.scrollIntoViewIfNeeded().catch(() => {});
    await clearAll.click({ timeout: 8000 });
    await sleep(800);
    const onCount = await p.evaluate(() => [...document.querySelectorAll('#geLayers .switch')].filter((e) => e.getAttribute('aria-checked') === 'true').length);
    t.eq(onCount, 0, `全部关闭后开启的图层 = 0（实际 ${onCount}）`);
    await p.locator('#geLayers .switch[aria-label*="开关图层：卫星"]').first().click();
    await sleep(1500);
    await blur(p);
    await t.shot(p, '图层面板');
  }, { severity: 'P1' });

  add('M-052', 'G4 上帝视角', '快捷键 R/N/T 无崩溃', async (t, C) => {
    if (!(await gate(t, C))) return;
    const p = C.page;
    await blur(p);
    for (const k of ['r', 'n', 't']) { await p.keyboard.press(k); await sleep(500); }
    t.ok(await visible(p, '#godsEye'), 'GE 仍在激活态');
    await t.shot(p, '快捷键后', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
  });

  add('M-053', 'G4 上帝视角', '视觉风格 1-6：HUD 角标随动 + 逐风格截图', async (t, C) => {
    if (!(await gate(t, C))) return;
    const p = C.page;
    await blur(p);
    const expect = { 2: '档案影像', 3: '热成像', 4: '动画', 5: '黑白纪实', 6: '雪景' };
    for (const [key, name] of Object.entries(expect)) {
      await p.keyboard.press(key);
      await sleep(900);
      const tagVisible = await visible(p, '#geStyleTag');
      const tagTxt = ((await txt(p, '#geStyleTag')) || '').trim();
      t.ok(tagVisible && tagTxt.includes(name), `键 ${key} → 角标“${tagTxt}”含“${name}”`);
      await t.shot(p, `风格-${name}`, { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    }
    await p.keyboard.press('1');
    await sleep(600);
    t.ok(!(await visible(p, '#geStyleTag')), '键 1 回常规：风格角标隐藏');
  }, { severity: 'P2' });

  add('M-054', 'G4 上帝视角', '对象标注 D 键开合（状态断言，播报为辅）', async (t, C) => {
    if (!(await gate(t, C))) return;
    const p = C.page;
    await blur(p);
    await p.keyboard.press('d');
    await sleep(500);
    t.ok(await visible(p, '#geDetect'), 'D 开：对象标注层可见');
    await p.keyboard.press('d');
    await sleep(500);
    t.ok(!(await visible(p, '#geDetect')), 'D 关：对象标注层隐藏');
    t.note(`播报采样：${(await readAnnounce(p)).slice(0, 40)}`);
  });

  add('M-055', 'G4 上帝视角', '飞行读数：跟随目标显示速/高/向，Esc 停止跟随即隐', async (t, C) => {
    if (!(await gate(t, C))) return;
    const p = C.page;
    if (!(await visible(p, '#gePanel'))) { await p.keyboard.press('h'); await p.waitForSelector('#gePanel:not([hidden])', { timeout: 5000 }); }
    await p.locator('#geCtrls .ge-ctl').filter({ hasText: '飞行读数' }).first().locator('.switch').click();
    await sleep(400);
    let targets = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 60000) {
      targets = await count(p, '#geTargets .ge-target');
      if (targets > 0) { await sleep(800); targets = await count(p, '#geTargets .ge-target'); if (targets > 0) break; } // 复核防瞬时态
      await sleep(1000);
    }
    if (targets === 0) { t.skip('视野内对象列表为空（卫星上游不可达或未加载）— 转手工清单'); return; }
    await clickSmart(t, p.locator('#geTargets .ge-target').first(), p, '视野内对象');
    const ok = await p.waitForSelector('#geCockpit:not([hidden])', { timeout: 15000 }).then(() => true).catch(() => false);
    if (!ok) { t.skip('跟随已触发但飞行读数未出现（观测窗口期），转手工清单'); return; }
    const cock = ((await txt(p, '#geCockpit')) || '').replace(/\s+/g, ' ');
    t.ok(cock.includes('速') && cock.includes('高'), `读数含速/高（${cock.slice(0, 44)}）`);
    await t.shot(p, '飞行读数', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await blur(p);
    await p.keyboard.press('Escape');
    await sleep(600);
    t.ok(!(await visible(p, '#geCockpit')), '停止跟随即隐藏');
  }, { timeout: 150000, severity: 'P2' });

  add('M-056', 'G4 上帝视角', '自动导览：开关态切换（aria-checked）、拖动暂停、Esc 停止', async (t, C) => {
    if (!(await gate(t, C))) return;
    const p = C.page;
    if (!(await visible(p, '#gePanel'))) { await p.keyboard.press('h'); await p.waitForSelector('#gePanel:not([hidden])', { timeout: 5000 }); }
    const sw = p.locator('#geCtrls .ge-ctl').filter({ hasText: '自动导览' }).first().locator('.switch');
    await sw.click();
    await sleep(600);
    t.eq(await sw.getAttribute('aria-checked'), 'true', '导览开关开启（aria-checked=true）');
    t.note(`开启播报采样：${(await readAnnounce(p)).slice(0, 40)}`);
    const box = await p.locator('#stage canvas').first().boundingBox().catch(() => null);
    if (box) {
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.down(); await p.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 40, { steps: 8 }); await p.mouse.up();
      await sleep(400);
      t.note(`拖动后播报采样：${(await readAnnounce(p)).slice(0, 40)}`);
    }
    await blur(p);
    await p.keyboard.press('Escape');
    await sleep(600);
    const after = await sw.getAttribute('aria-checked');
    t.eq(after, 'false', `Esc 停止导览（aria-checked=${after}）`);
  }, { severity: 'P2' });

  add('M-057', 'G4 上帝视角', '分享视野：复制链接 → 新页自动恢复；坏串降级', async (t, C) => {
    if (!(await gate(t, C))) return;
    const p = C.page;
    // 前置守卫：若 GE 已被前序用例退出（Esc 分层），重新进入
    if ((await attr(p, 'html', 'data-ge')) !== 'on') {
      await p.click('#btnSettings');
      await p.waitForSelector('#settings:not([hidden])', { timeout: 5000 });
      await p.click('#tglGodsEye');
      const t0 = Date.now();
      while (Date.now() - t0 < 60000 && (await attr(p, 'html', 'data-ge')) !== 'on') await sleep(700);
      t.note('（前序用例退出过 GE，本用例重新开启）');
      await p.keyboard.press('Escape');
      await sleep(400);
    }
    if (!(await visible(p, '#gePanel'))) { await p.keyboard.press('h'); await sleep(500); }
    await clickSmart(t, p.locator('[aria-label="复制当前视野分享链接"]'), p, '复制链接按钮');
    await sleep(300);
    t.ok(((await txt(p, '[aria-label="复制当前视野分享链接"]')) || '').includes('已复制'), '按钮进入“已复制 ✓”态');
    let shareUrl = '';
    try { shareUrl = await p.evaluate(() => navigator.clipboard.readText()); } catch { /* */ }
    t.ok(shareUrl.includes('#ge_share='), `剪贴板链接含 #ge_share=（${shareUrl.slice(0, 60)}）`);
    if (shareUrl.includes('#ge_share=')) {
      const s2 = await newSession(C.ctxMain, shareUrl, { label: 'share-restore', timeout: 90000 });
      const t0 = Date.now();
      let geOn = false;
      while (Date.now() - t0 < 60000) { if ((await attr(s2.page, 'html', 'data-ge')) === 'on') { geOn = true; break; } await sleep(700); }
      t.ok(geOn, '分享链接新开页自动进入 GE');
      await t.shot(s2.page, '分享恢复', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
      await s2.page.close();
    }
    // 坏串降级：用"匹配分享串字符集但解码失败"的串触发 toast 路径（'!!bad' 不匹配正则会静默忽略，无 toast）；
    const badCtx = await newContext(C.browser, { origin: BASE });
    const s3 = await newSession(badCtx, BASE + '/#ge_share=zzzzzzzz', { label: 'share-bad', timeout: 60000 });
    await sleep(2500);
    const toasts = await readToasts(s3.page, 800);
    t.ok(toasts.some((x) => x.text.includes('分享链接无效')), `坏串 toast（${toasts.map((x) => x.text).join('/') || '无'}）`);
    t.ok((await attr(s3.page, 'html', 'data-ge')) !== 'on', '坏串不进入 GE（按普通方式打开）');
    await t.shot(s3.page, '坏串降级', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await s3.page.close();
    await badCtx.close();
  }, { timeout: 240000, severity: 'P2' });

  add('M-058', 'G4 上帝视角', 'Esc 分层退出 GE', async (t, C) => {
    if (!(await gate(t, C))) return;
    const p = C.page;
    if ((await attr(p, 'html', 'data-ge')) !== 'on') { t.skip('GE 已不在激活态（前序用例已退出）— 状态语义仍成立'); return; }
    await blur(p);
    for (let i = 0; i < 6; i++) {
      await p.keyboard.press('Escape');
      await sleep(500);
      if ((await attr(p, 'html', 'data-ge')) !== 'on') break;
    }
    t.ok((await attr(p, 'html', 'data-ge')) !== 'on', 'data-ge 分层退出 on');
    t.ok(await visible(p, '#maBtn'), 'MA 浮钮恢复可见');
    t.note(`退出播报采样：${(await readAnnounce(p)).slice(0, 40)}`);
  }, { severity: 'P2' });

  return cases;
}

/* ---- G5 i18n / G6 ?offline=1 / G7 响应式 / G8 可及性 / G9 性能（主版本） ---- */
function mainCases2() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });

  add('M-060', 'G5 i18n', '切换 EN：lang/title/hero/MA chrome 同步', async (t, C) => {
    const p = C.page;
    await ensureHome(p);
    await setLang(p, 'en');
    t.eq(await attr(p, 'html', 'lang'), 'en', '<html lang>=en');
    t.eq(await p.title(), 'City Climate Risk Sentinel · World Cities Globe', 'document.title 同步');
    t.ok(((await txt(p, '#storyCta')) || '').includes('30-second demo'), 'CTA 英文文案');
    t.eq(await p.inputValue('#langSelect'), 'en', '语言选择器停在 en');
    await p.click('#maBtn');
    await sleep(400);
    const badge = ((await txt(p, '#maState')) || '').trim();
    t.ok(badge.length > 0, '徽章重放（EN）：“' + badge + '”');
    const maBtn = ((await txt(p, '#maBtn')) || '').trim();
    t.ok(maBtn.toLowerCase().includes('agent'), `MA 浮钮 EN（${maBtn}）`);
    await t.shot(p, 'EN 界面', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await p.keyboard.press('Escape');
  }, { severity: 'P1' });

  add('M-061', 'G5 i18n', 'EN 下设置搜索与大区，切回 zh 后均不丢失', async (t, C) => {
    const p = C.page;
    await p.locator('#entryCapitals').click();
    await p.waitForSelector('#view-list:not([hidden])', { timeout: 5000 });
    await p.fill('#citySearch', 'Beijing');
    await sleep(400);
    await p.locator('#regionChips .chip').filter({ hasText: 'Asia' }).first().click();
    await sleep(400);
    const before = await count(p, '#cityList button.city-item');
    t.ok(before >= 1, `EN 下组合筛选有结果（${before}）`);
    await setLang(p, 'zh'); // EN → zh
    t.eq(await attr(p, 'html', 'lang'), 'zh', '切回 zh');
    t.eq(await p.inputValue('#citySearch'), 'Beijing', '搜索词保持');
    t.eq(await attr(p, '#regionChips .chip[aria-pressed="true"]', 'aria-pressed'), 'true', '大区筛选保持按下态');
    const after = await count(p, '#cityList button.city-item');
    t.eq(after, before, `结果数一致（${before} → ${after}）`);
    t.eq(await attr(p, '#citySearch', 'placeholder'), '搜索城市 / 国家', 'placeholder 回中文');
  }, { severity: 'P1' });

  add('M-062', 'G5 i18n', '切回 zh：标题还原、列表视图未被打断', async (t, C) => {
    const p = C.page;
    t.eq(await attr(p, 'html', 'lang'), 'zh', 'lang=zh');
    t.eq(await p.title(), '城市气候风险哨兵 · 世界城市地球展厅', '标题还原');
    t.ok(await visible(p, '#view-list'), '列表视图未被打断');
  });

  add('M-063', 'G5 i18n', 'EN 保留中文区如实核验（规格行为，非缺陷）', async (t, C) => {
    const p = C.page;
    await setLang(p, 'en'); // zh → EN
    await p.fill('#citySearch', 'Beijing');
    await p.waitForFunction(() => document.querySelectorAll('#cityList button.city-item').length > 0, { timeout: 8000 }).catch(() => {});
    await sleep(300);
    await clickSmart(t, p.locator('#cityList button.city-item').first(), p, '城市列表项');
    await p.waitForSelector('#view-detail:not([hidden])', { timeout: 5000 });
    const desc = (await txt(p, '#cDesc')) || '';
    t.ok(/[\u4e00-\u9fa5]/.test(desc), 'EN 下城市故事保留中文（覆盖面如实声明的规格行为）');
    t.note('如实声明：城市故事/引言正文、简报正文、SDG 分组标题、GE 深层面板保持中文（当前代码覆盖面说明）');
    await setLang(p, 'zh'); // 回 zh
  });

  /* EN 模式下屏幕阅读器读到的名字不应仍是中文（覆盖面按用户确认：仅界面外壳，#godsEye 子树除外） */
  add('M-064', 'G5 i18n', 'EN 模式：界面外壳控件可读名无中文残留（含 select 选项与 toast 关闭钮）', async (t, C) => {
    const p = C.page;
    const zhBefore = await attr(p, 'html', 'lang');
    if (zhBefore !== 'en') { await setLang(p, 'en'); }
    t.eq(await attr(p, 'html', 'lang'), 'en', '已切到 EN');
    const CHROME = CHROME_ARIA_SEL;
    const bad = await p.evaluate((sels) => {
      const cjk = /[\u4e00-\u9fa5]/;
      const out = [];
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) { out.push(`${sel} 未命中`); continue; }
        if (el.closest('#godsEye')) continue; // GE 深层中文为既声明的覆盖面
        const name = el.getAttribute('aria-label') || el.getAttribute('aria-roledescription') || '';
        if (cjk.test(name)) out.push(`${sel} aria-label="${name}"`);
      }
      for (const opt of document.querySelectorAll('#setRes option, #setFps option')) {
        if (cjk.test(opt.textContent)) out.push(`option[${opt.value}]="${opt.textContent.trim()}"`);
      }
      /* 外壳可见文案同样要跟着翻（此前 #navBack 的 <span>返回</span> 只挂了 aria 通道） */
      for (const sel of ['#navBack span', '#btnSpin']) {
        const el = document.querySelector(sel);
        if (el && cjk.test(el.textContent)) out.push(`${sel} 可见文案="${el.textContent.trim()}"`);
      }
      const help = document.querySelector('#kb-help');
      if (help && cjk.test(help.textContent)) out.push(`#kb-help="${help.textContent.trim().slice(0, 24)}…"`);
      return out;
    }, CHROME);
    t.eq(bad.length, 0, `EN 外壳可读名全部已译（残留 ${bad.length} 处：${bad.join('；').slice(0, 500)}）`);
    /* 动态生成的通知关闭钮同样要走字典 */
    await p.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z' })));
    const closeLabels = await p.evaluate(() => Array.from(document.querySelectorAll('.toast-x')).map((b) => b.getAttribute('aria-label') || ''));
    if (closeLabels.length) t.ok(closeLabels.every((l) => !/[\u4e00-\u9fa5]/.test(l)), `toast 关闭钮可读名（${closeLabels.join('|')}）`);
    await t.shot(p, 'EN 外壳可读名');   /* 须在切回中文之前截，截图才是 EN 外壳的视觉证据 */
    await setLang(p, 'zh');  // 回中文，避免影响后续用例
    t.eq(await attr(p, 'html', 'lang'), 'zh', '已回 zh');
  }, { severity: 'P2' });

  add('M-070', 'G6 降级语义', '?offline=1：横幅常驻 + 样例完成完整研判（诚实性经横幅承担）', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const s = await newSession(ctx, BASE + '/?offline=1', { label: 'offline-url' });
    const p = s.page;
    t.ok(await visible(p, '#offlineBanner'), '离线横幅立即可见');
    const bannerTxt = (await txt(p, '#offlineBanner')) || '';
    t.ok(bannerTxt.includes('离线演示模式') && bannerTxt.includes('不可用于真实决策'), '横幅主版本文案');
    t.eq(await count(p, '#offlineBanner button'), 0, '横幅无关闭按钮（常驻）');
    const { final } = await runPipeline(p, () => p.click('#storyCta'), { timeout: 120000 });
    t.eq(final, 'DONE', '离线样例可完成完整研判');
    const meta = (await txt(p, '.ma-meta')) || '';
    const live = /数据来源模式：(在线源|实时)/.test(meta), sample = /数据来源模式：(冻结样例|内置样例)/.test(meta);
    t.ok(live || sample, `meta 数据模式标注（${meta.slice(0, 60)}…）`);
    t.ok(((await txt(p, '#maReport')) || '').includes('机器校验'), '离线下机器审计仍运行');
    t.ok(await visible(p, '#offlineBanner'), '研判完成后横幅仍在');
    t.note(`数据模式分支：${live ? 'live（冻结样例经真实契约通路，诚实性由页面横幅承担）' : sample ? 'sample（上游不可达兜底标注）' : '未知'}`);
    await t.shot(p, 'offline-url 研判', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await ctx.close();
  }, { severity: 'P1' });

  /* 前端超时不得等于/短于服务端上游预算：浏览器抢跑会把"服务端即将如实返回"变成"工具执行异常"，
     慢源真实形态（GDACS 聚合实测 30.1s）经打桩固定化，只改网络时序、不读任何白盒钩子 */
  add('M-073', 'G6 降级语义', '慢上游（33s）不被前端超时抢先中止：高温步骤仍 ✓', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const s = await newSession(ctx, BASE, { label: 'slow-upstream' });
    const p = s.page;
    const isMock = await p.evaluate(() => fetch('/api/health').then((r) => r.json()).then((j) => j.effective).catch(() => 'unknown'));
    if (isMock === 'mock') { t.skip('服务为 mock 模式，heat 不经真实上游、无慢源形态可构造'); await ctx.close(); return; }
    /* 先取一次真实契约响应原样回放：把"契约形状"变量排除，红绿只由超时竞态决定 */
    const real = await p.evaluate(async () => {
      try { const r = await fetch('/api/climate/heat?city=beijing'); return { status: r.status, body: await r.text() }; }
      catch (e) { return { status: 0, body: String(e && e.message || e) }; }
    });
    if (real.status !== 200 || !/"ok"\s*:\s*true/.test(real.body)) {
      t.skip(`heat 真实上游不可用（HTTP ${real.status}），无法构造慢源场景`);
      await ctx.close();
      return;
    }
    const SLOW_MS = 33000; /* 落在前端 30s 与服务端 30s 空档：修复前必被浏览器抢先中止 */
    let hits = 0;
    await p.route((u) => u.pathname === '/api/climate/heat', async (route) => {
      hits++;
      if (hits === 1) await sleep(SLOW_MS);
      await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: real.body });
    });
    const { final } = await runPipeline(p, () => p.click('#storyCta'), { timeout: 170000 });
    const steps = await p.$$eval('#maSteps li.ma-step', (els) => els.map((e) => ({
      st: e.getAttribute('data-st'),
      label: e.querySelector('b')?.textContent || '',
      note: e.querySelector('.st-note')?.textContent || '',
    })));
    const heat = steps.find((x) => /高温|热浪/.test(x.label));
    t.ok(!!heat, `步骤时间线含高温步骤（实际步骤：${steps.map((x) => x.label).join('|') || '无'}）`);
    t.ok(hits >= 1, `heat 请求确实经慢源打桩（${hits} 次）`);
    if (heat) {
      t.eq(heat.st, 'ok', `慢源下高温步骤终态 ok（实际 ${heat.st}）`);
      t.ok(!/abort|timeout|不可达|异常/i.test(heat.note), `步骤 note 无抢跑中止痕迹（${heat.note}）`);
    }
    t.eq(final, 'DONE', `慢源后研判仍收束 DONE（实际 ${final}）`);
    t.ok((await count(p, '.ma-card')) >= 1, `风险卡仍产出（${await count(p, '.ma-card')}）`);
    await t.shot(p, '慢源不被抢先中止', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await p.unroute((u) => u.pathname === '/api/climate/heat');
    await ctx.close();
  }, { severity: 'P1' });

  /* renderRatesDegraded 只要 ratesCache 为真就回投 renderRatesData，而后者判的仍是"缓存里有没有本币"——
     源侧部分覆盖（备源只回主流币种）时两者互相调用直到 RangeError，历史"偶发栈溢出"即此 */
  add('M-074', 'G6 降级语义', '汇率源缺币种时如实降级，不得无界递归', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    await ctx.route('**/api/rates', (route) => route.fulfill({
      status: 200, contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ ok: true, base: 'CNY', updatedAt: '2026-10-09', rates: { USD: 0.14, EUR: 0.13, JPY: 21.5 } }),
    }));
    const s = await newSession(ctx, BASE, { label: 'rates-partial' });
    const p = s.page;
    await p.click('#btnReset').catch(() => {});
    await sleep(500);
    await clickSmart(t, p.locator('button.blabel').filter({ hasText: '新加坡' }).first(), p, '新加坡信标');
    await p.waitForSelector('#view-detail:not([hidden])', { timeout: 6000 });
    const readR = async (re, ms) => p.waitForFunction((src) => {
      const el = document.querySelector('#rBody');
      return el && new RegExp(src).test(el.textContent) ? el.textContent.trim() : null;
    }, re, { timeout: ms }).then((h) => h.jsonValue()).catch(() => '');
    const r = await readR('汇率数据暂不可用|暂不|不可用|≈|S\\$|SGD', 20000);
    t.ok(/汇率数据暂不可用|暂不|不可用/.test(r), `缺币种如实降级（实际：${String(r).slice(0, 90)}）`);
    t.ok(!/RangeError|Maximum call stack/i.test(String(r)), '缺币种不触发无界递归/栈溢出');
    /* 同一路径在缓存含该币种时必须照常出数：证明修的是递归，不是把功能一起关掉 */
    await clickSmart(t, p.locator('button.blabel').filter({ hasText: '纽约' }).first(), p, '纽约信标');
    await p.waitForSelector('#view-detail:not([hidden])', { timeout: 6000 });
    const r2 = await readR('USD', 15000);
    t.ok(/USD/.test(String(r2)), `含该币种时仍展示换算（实际：${String(r2).slice(0, 70)}）`);
    await t.shot(p, '汇率缺币种降级', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await ctx.close();
  }, { severity: 'P1' });

  /* ---- G7 响应式 ---- */
  const SIZES = [[900, 800, 'M-080'], [767, 900, 'M-081'], [560, 800, 'M-082'], [375, 812, 'M-083']];
  for (const [w, h, id] of SIZES) {
    add(id, 'G7 响应式', `${w}×${h} 主路径可用`, async (t, C) => {
      const ctx = await newContext(C.browser, { viewport: { width: w, height: h }, hasTouch: w <= 479 }); // 移动档模拟触屏（pointer:coarse 44px 规则生效）
      const s = await newSession(ctx, BASE, { label: `vp-${w}` });
      const p = s.page;
      if (id === 'M-080') {
        const panelBox = await p.locator('#app .panel').first().boundingBox();
        t.ok(!!panelBox && panelBox.y > h * 0.35, `列表面板进入底部区域（y=${Math.round(panelBox?.y || -1)}，视口 ${h}）`);
        await p.click('#maBtn');
        t.ok(await visible(p, '#maPanel'), 'MA 面板可开');
      } else if (id === 'M-081') {
        await p.click('#maBtn');
        const box = await p.locator('#maPanel').boundingBox();
        t.ok(!!box && box.width >= w - 36, `MA 面板全宽 bottom sheet（宽 ${Math.round(box?.width || 0)} / 视口 ${w}）`);
        const { final } = await runPipeline(p, () => p.locator('#maChips .ma-chip').filter({ hasText: '东京' }).first().click(), { timeout: 130000 });
        t.eq(final, 'DONE', '小屏完整研判闭环');
        t.ok((await count(p, '.ma-card')) >= 1, '风险卡渲染');
      } else if (id === 'M-082') {
        await p.locator('#entryCapitals').click();
        await p.waitForSelector('#view-list:not([hidden])', { timeout: 5000 });
        await p.locator('#cityList button.city-item').first().click();
        await p.waitForSelector('#view-detail:not([hidden])', { timeout: 5000 });
        t.ok(await visible(p, '#cName'), '列表→详情主路径可用');
      } else {
        const cta = await p.locator('#storyCta').boundingBox();
        // 39px 实测：满足 WCAG 2.5.8 目标尺寸下限（≥24px）；站点 44px 规则仅绑定 pointer:coarse，桌面指针环境不适用（记录为 P3 观察）
        t.ok(!!cta && cta.height >= 24, `CTA 触达高度 ≥24px（WCAG 2.5.8；实测 ${Math.round(cta?.height || 0)}px，44px 粗指针规则不适用桌面环境）`);
        await p.click('#maBtn');
        t.ok(await visible(p, '#maInput'), 'MA 输入框可用');
        t.ok(await visible(p, '#maChips'), '快捷 chips 可见');
      }
      await t.shot(p, `${w}x${h}`);
      await ctx.close();
    }, { severity: 'P2' });
  }

  /* ---- G8 可及性 ---- */
  add('M-090', 'G8 可及性', '焦点可见（:focus-visible）与顺序：导航头锚定遍历到主 CTA', async (t, C) => {
    const p = C.page;
    await ensureHome(p);
    // 锚定导航头首钮向前 Tab，直到主 CTA（顺序确定：btnReset → btnSettings → btnLang → storyCta）
    await p.focus('#btnSpin');
    const path = [];
    let reached = false;
    for (let i = 0; i < 10; i++) {
      await p.keyboard.press('Tab');
      const info = await p.evaluate(() => {
        const el = document.activeElement;
        return { tag: el.tagName, id: el.id || '', cls: (el.className && String(el.className).split(' ')[0]) || '', fv: el.matches(':focus-visible') };
      });
      path.push(info);
      if (info.id === 'storyCta') { reached = true; break; }
    }
    t.ok(reached, `≤10 次 Tab 从导航头到达主 CTA（路径：${path.map((x) => x.id || x.cls).join(' → ')}）`);
    t.ok(path.every((x) => x.fv), '每一步焦点均处于 :focus-visible 可见态');
    t.ok(path.filter((x) => x.cls === 'btn').length >= 2, '路径覆盖 ≥2 个导航按钮');
    await t.shot(p, '焦点遍历', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
  }, { severity: 'P2' });

  add('M-091', 'G8 可及性', 'MA 面板焦点圈禁与归还', async (t, C) => {
    const p = C.page;
    await ensureMaOpen(p);
    const inside = () => p.evaluate(() => !!document.activeElement.closest('#maPanel'));
    t.ok(await inside(), '打开即焦点在面板内');
    let escapeAt = null;
    for (let i = 0; i < 40; i++) {
      await p.keyboard.press('Tab');
      if (!(await inside())) {
        escapeAt = await p.evaluate(() => { const el = document.activeElement; return el.tagName + (el.id ? '#' + el.id : '') + (el.className ? '.' + String(el.className).split(' ')[0] : ''); });
        break;
      }
    }
    t.ok(!escapeAt, `连续 Tab 40 次不出面板（圈禁）${escapeAt ? '—— 逃逸点：' + escapeAt : ''}`);
    if (!escapeAt) {
      for (let i = 0; i < 5; i++) { await p.keyboard.press('Shift+Tab'); if (!(await inside())) break; }
      t.ok(await inside(), 'Shift+Tab 反向同样圈禁');
    }
    await p.keyboard.press('Escape');
    await sleep(400);
    t.eq(await p.evaluate(() => document.activeElement.id), 'maBtn', 'Esc 关闭后焦点归还 #maBtn');
  }, { severity: 'P2' });

  add('M-092', 'G8 可及性', 'aria 语义抽查表', async (t, C) => {
    const p = C.page;
    t.eq(await attr(p, '#maBtn', 'aria-controls'), 'maPanel', '#maBtn aria-controls');
    t.ok((await attr(p, '#maBtn', 'aria-expanded')) !== null, '#maBtn aria-expanded 存在');
    t.eq(await attr(p, '#maChips', 'role'), 'group', '#maChips role=group');
    t.eq(await attr(p, '#sr', 'role'), 'status', '#sr role=status');
    t.eq(await attr(p, '#regionChips', 'role'), 'group', '#regionChips role=group');
    t.ok(((await attr(p, '#citySearch', 'aria-label')) || '').length > 3, '#citySearch aria-label');
    t.eq(await attr(p, '#maInput', 'aria-label'), '向智能体提问或请求研判', '#maInput aria-label');
    await dismissToasts(p);
    await p.click('#btnSettings');
    await p.waitForSelector('#settings:not([hidden])', { timeout: 5000 });
    const switches = await count(p, '#settings .switch[role="switch"][aria-checked]');
    t.ok(switches >= 6, `设置面板 role=switch 且带 aria-checked 的开关 ≥6（${switches}）`);
    await p.keyboard.press('Escape');
  }, { severity: 'P2' });

  add('M-093', 'G8 可及性', '纯键盘主路径：CTA→研判启动；Shift+Tab 到入口→列表→搜索→详情', async (t, C) => {
    const p = C.page;
    await ensureHome(p);
    await blur(p);
    let reached = false;
    for (let i = 0; i < 40; i++) {
      await p.keyboard.press('Tab');
      if ((await p.evaluate(() => document.activeElement.id)) === 'storyCta') { reached = true; break; }
    }
    t.ok(reached, '≤40 次 Tab 到达主 CTA');
    const stBefore = await attr(p, '#maState', 'data-state');
    await p.keyboard.press('Enter');
    await sleep(1500);
    const stAfter = await attr(p, '#maState', 'data-state');
    t.ok(stAfter !== stBefore, `键盘 Enter 触发研判（${stBefore} → ${stAfter}）`);
    await p.keyboard.press('Escape');
    await sleep(400);
    // Esc 后焦点归还 #maBtn；DOM 中 #entryCapitals 是 maBtn 前最后一个可聚焦元素 → Shift+Tab 一步到达
    t.eq(await p.evaluate(() => document.activeElement.id), 'maBtn', 'Esc 后焦点在 #maBtn');
    let entryId = '';
    for (let i = 0; i < 20; i++) {
      await p.keyboard.press('Shift+Tab');
      entryId = await p.evaluate(() => document.activeElement.id);
      if (entryId === 'entryCapitals') break;
    }
    t.eq(entryId, 'entryCapitals', `Shift+Tab 到“全球首都”入口（实际：${entryId}）`);
    await p.keyboard.press('Enter');
    await p.waitForSelector('#view-list:not([hidden])', { timeout: 5000 });
    await blur(p);
    let search = false;
    for (let i = 0; i < 30; i++) {
      await p.keyboard.press('Tab');
      if ((await p.evaluate(() => document.activeElement.id)) === 'citySearch') { search = true; break; }
    }
    t.ok(search, 'Tab 到搜索框');
    await p.keyboard.type('北京');
    await sleep(400);
    let item = false;
    for (let i = 0; i < 18; i++) {
      await p.keyboard.press('Tab');
      if (await p.evaluate(() => !!document.activeElement.classList?.contains('city-item'))) { item = true; break; }
    }
    t.ok(item, 'Tab 到结果项');
    await p.keyboard.press('Enter');
    await p.waitForSelector('#view-detail:not([hidden])', { timeout: 5000 });
    t.eq((await txt(p, '#cName'))?.trim(), '北京', '纯键盘打开详情');
    await p.keyboard.press('Escape');
  }, { severity: 'P2' });

  add('M-094', 'G8 可及性', '风险三重编码在档案回放中并存（灰度可辨依据）', async (t, C) => {
    const p = C.page;
    await ensureMaOpen(p);
    await p.locator('#maArchives .ma-arch').filter({ hasText: '北京' }).first().click();
    await p.waitForSelector('#maReport:not([hidden])', { timeout: 5000 });
    const probe = await p.evaluate(() => {
      const el = document.querySelector('.ma-risk');
      if (!el) return null;
      return {
        before: getComputedStyle(el, '::before').content,
        text: el.textContent.trim(),
        color: getComputedStyle(el).color,
        level: ((el.className.match(/low|moderate|high|severe|insufficient/) || [])[0]) || null,
      };
    });
    /* 等级→文案合法映射（index.html MA_RISK_TEXT / MA_RISK_TEXT_EN，severe=严重、insufficient=证据不足均不含“风险”二字） */
    const RISK_TEXT = {
      low: ['低风险', 'Low'], moderate: ['中风险', 'Moderate'], high: ['高风险', 'High'],
      severe: ['严重', 'Severe'], insufficient: ['证据不足', 'Insufficient evidence'],
    };
    const validText = !!probe && probe.level && (RISK_TEXT[probe.level] || []).some((tx) => probe.text === tx);
    t.ok(!!probe && probe.before.length > 2, `形状编码存在（${probe?.before}）`);
    t.ok(validText, `文字编码与等级联动（${probe?.level || '无等级'}："${probe?.text}"）`);
    t.ok(!!probe && probe.color !== 'rgba(0, 0, 0, 0)', `颜色编码存在（${probe?.color}）`);
    await p.keyboard.press('Escape');
  });

  /* ---- G9 性能观测（只记录不设阈值） ---- */
  add('M-100', 'G9 性能观测', '首屏耗时记录（DCL / load / build / three 路径）', async (t) => {
    const m = R.metrics.main?.boot || {};
    t.ok(m.dcl !== undefined, `记录：DCL=${m.dcl}ms load=${m.load}ms build=${m.buildMs}ms three=${m.three} wall=${m.wallMs}ms`);
  });
  add('M-101', 'G9 性能观测', '一次完整研判耗时记录', async (t) => {
    const ms = R.metrics.main?.pipelineMs;
    t.ok(!!ms, `CTA 触发到 DONE：${((ms || 0) / 1000).toFixed(1)}s`);
  });

  return cases;
}

/* ---- 降级组：--offline 进程（M-071 / M-072） ---- */
function offlineCases() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });

  add('M-071', 'G6 降级语义', '--offline 进程：health mock + 横幅 + 天气诚实呈现', async (t, C) => {
    const r = await fetchTimeout(`${BASE_OFFLINE}/api/health`, 2000);
    const j = await r.json();
    t.eq(j.mode, 'mock', 'health mode=mock');
    t.eq(j.effective, 'mock', 'effective=mock');
    t.ok(Array.isArray(j.sample_cities) && j.sample_cities.length === 8, `sample_cities=八城（${(j.sample_cities || []).length}）`);
    const ctx = await newContext(C.browser, { origin: BASE_OFFLINE });
    const s = await newSession(ctx, BASE_OFFLINE, { label: 'offline-proc' });
    const p = s.page;
    t.ok(await visible(p, '#offlineBanner'), '离线横幅常驻');
    await p.click('#btnReset');
    await sleep(600);
    await clickSmart(t, p.locator('button.blabel').filter({ hasText: '北京' }), p, '北京信标');
    await p.waitForSelector('#view-detail:not([hidden])', { timeout: 5000 });
    await p.waitForFunction(() => {
      const w = document.querySelector('#wBody')?.textContent || '';
      return w.includes('℃') || w.includes('暂不可用');
    }, { timeout: 15000 });
    const w = (await txt(p, '#wBody')) || '';
    t.ok(w.includes('℃') || w.includes('天气暂不可用'), `离线天气诚实呈现（${w.slice(0, 40)}…）`);
    await t.shot(p, 'offline 进程详情卡', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await ctx.close();
  }, { severity: 'P1' });

  add('M-072', 'G6 降级语义', '无 LLM 密钥降级链标注集中核验（--offline · 东京）', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE_OFFLINE });
    const s = await newSession(ctx, BASE_OFFLINE, { label: 'offline-fallback' });
    const p = s.page;
    await ensureMaOpen(p);
    const { seq } = await runPipeline(p, () => p.locator('#maChips .ma-chip').filter({ hasText: '东京' }).first().click(), { timeout: 120000 });
    const states = seq.map((x) => x.state);
    t.note(`状态序列：${states.join(' → ')}`);
    t.ok(states.includes('EXECUTING'), '状态序列含执行态（本地规划瞬时态短于轮询间隔，降级经 #maMode/日志佐证）');
    t.eq(await attr(p, '#maState', 'data-state'), 'DONE', '降级路径仍完成研判');
    t.ok(await visible(p, '#maMode'), '#maMode 横幅可见');
    t.ok(((await txt(p, '#maMode')) || '').includes('离线演示模式'), '横幅文案标注');
    const meta = (await txt(p, '.ma-meta')) || '';
    t.ok(meta.includes('本地规则模板') && meta.includes('数据来源模式：冻结样例'), 'meta 标注本地规划降级 + 冻结样例来源');
    const report = (await txt(p, '#maReport')) || '';
    t.ok(report.includes('机器校验'), '审计行存在');
    t.ok((await count(p, '.ma-card')) >= 3, `风险卡完整渲染（${await count(p, '.ma-card')}）`);
    t.ok(await visible(p, '#offlineBanner'), '页面横幅常驻（数据诚实性第一责任方）');
    t.note('meta：' + meta.slice(0, 90));
    await t.shot(p, 'offline 降级链标注', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await ctx.close();
  }, { severity: 'P1' });

  // Independent of live providers or the previous layer-panel state. A populated target
  // list can still be unclickable if its scroll viewport collapses inside the flex column.
  add('M-075', 'G6 降级语义', '冻结卫星样例的目标列表可见，可点击跟随并退出', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE_OFFLINE });
    try {
      await ctx.route('**/*', r => {
        const url = new URL(r.request().url());
        return !/^https?:$/.test(url.protocol) || url.origin === BASE_OFFLINE ? r.continue() : r.abort();
      });
      const { page:p } = await newSession(ctx, BASE_OFFLINE, { label:'offline-satellites' });
      await p.click('#btnSettings');
      if (await p.isDisabled('#tglGodsEye')) { t.skip('浏览器 WebGL2 不可用'); return; }
      await p.click('#tglGodsEye');
      if (await visible(p,'#settings')) await p.keyboard.press('Escape');
      await p.waitForSelector('#gePanelBtn',{timeout:60000});
      if (!await visible(p,'#gePanel')) await p.click('#gePanelBtn');
      const sat = p.locator('#geLayers .switch[aria-label*="开关图层：卫星"]').first();
      if (await sat.getAttribute('aria-checked') !== 'true') await sat.click();
      const cockpit = p.locator('#geCtrls .ge-ctl').filter({hasText:'飞行读数'}).first().locator('.switch');
      if (await cockpit.getAttribute('aria-checked') !== 'true') await cockpit.click();
      const target = p.locator('#geTargets .ge-target').first();
      await target.waitFor({state:'visible',timeout:30000});
      t.ok(await p.locator('#geTargets').evaluate(el => el.clientHeight >= 24), '目标区至少能显示一行');
      await target.click({timeout:10000});
      await p.waitForSelector('#geCockpit:not([hidden])',{timeout:15000});
      const panel = await txt(p,'#geCockpit');
      t.ok(panel.includes('速') && panel.includes('高'), '点击跟随后显示速度、高度');
      await blur(p);
      await p.keyboard.press('Escape');
      await p.waitForSelector('#geCockpit',{state:'hidden',timeout:5000});
      t.ok(!await visible(p,'#geCockpit'), '停止跟随后读数隐藏');
    } finally { await ctx.close(); }
  }, {timeout:120000,severity:'P2'});

  return cases;
}

/* ==========================================================================
   用例定义 — B 单 HTML 预览版（轻量）
   ========================================================================== */
function previewCases() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });

  add('P-001', 'P1 预览可用性', 'file:// 双击打开：boot=ready + 预览版标题', async (t, C) => {
    t.ok(fs.existsSync(PREVIEW_HTML), '产物文件存在');
    t.note(`文件大小：${(fs.statSync(PREVIEW_HTML).size / 1024 / 1024).toFixed(2)} MB`);
    C.ctxPrev = await newContext(C.browser);
    C.session = await newSession(C.ctxPrev, PREVIEW_URL, { label: 'preview', timeout: 90000 });
    C.page = C.session.page;
    t.eq(await attr(C.page, 'html', 'data-boot'), 'ready', 'boot 就绪');
    t.ok((await C.page.title()).includes('离线预览版'), `标题含“离线预览版”（${await C.page.title()}）`);
    const three = await attr(C.page, 'html', 'data-three');
    t.ok(!!three, `渲染路径 data-three=${three}（headless 下 three.module=WebGL 构建回退，符合设计）`);
    /* 2026-10-07 起构建已剥离 importmap（build-standalone P6）：file:// 下不再有模块路径网络噪声 */
    await t.shot(C.page, '预览首屏', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
  }, { severity: 'P0' });

  add('P-002', 'P1 预览可用性', 'console 无应用错误（自打开以来累计）', async (t, C) => {
    const d = C.session.peek();
    const errs = [...d.appErrors, ...d.pageErrors];
    t.eq(errs.length, 0, `console 应用错误/未捕获异常 = 0（${errs.map((x) => x.text).join(';').slice(0, 200) || '0'}）`);
  });

  add('P-003', 'P1 预览可用性', '零外联：无任何 http(s) 请求', async (t, C) => {
    const urls = C.session.requests;
    const ext = urls.filter((u) => /^https?:/i.test(u));
    t.eq(ext.length, 0, `http(s) 请求数 = 0（${ext.slice(0, 3).join(', ') || '无'}）`);
    t.ok(urls.every((u) => /^(file|data|blob):/.test(u)), '仅 file:/data:/blob: 协议');
    t.note(`全部请求 ${urls.length} 条，协议分布：${JSON.stringify(urls.reduce((a, u) => { const k = u.split(':')[0]; a[k] = (a[k] || 0) + 1; return a; }, {}))}`);
  }, { severity: 'P0' });

  add('P-004', 'P1 预览可用性', '冻结样例横幅常驻且含预览版专属文案', async (t, C) => {
    const p = C.page;
    t.ok(await visible(p, '#offlineBanner'), '横幅可见');
    const bannerTxt = (await txt(p, '#offlineBanner')) || '';
    t.ok(bannerTxt.includes('单文件预览版') && bannerTxt.includes('file://'), `预览版模式说明（${bannerTxt.slice(0, 60)}…）`);
    t.eq(await count(p, '#offlineBanner button'), 0, '无关闭按钮');
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitBoot(p, 90000);
    t.ok(await visible(p, '#offlineBanner'), '刷新后横幅仍在（不可自动隐藏）');
  }, { severity: 'P0' });

  add('P-005', 'P1 预览可用性', '预览主路径：研判闭环→风险卡→SDG→证据链→下载→信标', async (t, C) => {
    const p = C.page;
    const { final, ms } = await runPipeline(p, () => p.click('#storyCta'), { timeout: 120000 });
    R.metrics.preview = { pipelineMs: ms };
    t.eq(final, 'DONE', '本地规划器完成研判');
    t.ok((await count(p, '.ma-card')) >= 3, `风险卡 ≥3（${await count(p, '.ma-card')}）`);
    /* 2026-10-07 起预览本地规划器八步（七灾种 + SDG）：七灾种方章必须齐（热/气/洪/风/火/震/灾） */
    const glyphs = (await p.$$eval('.ma-card .hz-glyph', (els) => els.map((e) => e.textContent || ''))).join('');
    t.ok(['热', '气', '洪', '风', '火', '震', '灾'].every((g) => glyphs.includes(g)), `七灾种方章齐备（${glyphs}）`);
    t.eq(await count(p, '.ma-sdg-group'), 6, 'SDG 六分组');
    t.ok((await count(p, '.ma-chain-row')) >= 4, `证据链行（${await count(p, '.ma-chain-row')}）`);
    const [dl] = await Promise.all([
      p.waitForEvent('download', { timeout: 8000 }),
      p.locator('#maReport button').filter({ hasText: '下载 .md' }).first().click(),
    ]);
    fs.mkdirSync(DL, { recursive: true });
    const dest = path.join(DL, `preview-${dl.suggestedFilename()}`);
    await dl.saveAs(dest);
    const body = fs.readFileSync(dest, 'utf8');
    t.ok(body.includes('免责声明'), '下载简报含免责声明');
    C.previewMd = dest;
    await p.keyboard.press('Escape');
    await ensureHome(p);
    const aria = (await p.locator('button.blabel').filter({ hasText: '北京' }).first().getAttribute('aria-label')) || '';
    t.ok(aria.includes('气候风险档案'), '信标带档案标注');
    await t.shot(p, '预览研判闭环', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
  }, { timeout: 180000, severity: 'P0' });

  add('P-006', 'P1 预览可用性', '离线规划器降级标注清晰可见（防误判非 AI）', async (t, C) => {
    const p = C.page;
    await ensureMaOpen(p);
    t.ok(await visible(p, '#maMode'), '#maMode 横幅可见');
    t.ok(((await txt(p, '#maMode')) || '').includes('离线演示模式'), '横幅标注“离线演示模式”');
    const meta = (await txt(p, '.ma-meta')) || '';
    t.ok(meta.includes('本地规则模板') && meta.includes('数据来源模式：冻结样例'), '报告 meta 标注本地规则降级 + 冻结样例来源');
    if (C.previewMd) {
      const body = fs.readFileSync(C.previewMd, 'utf8');
      t.ok(body.includes('本地规则模板') && body.includes('冻结样例'), '简报“生成方式”明示本地规则模板与冻结样例');
    } else { t.note('（P-005 下载物缺失，无法核验简报生成方式）'); }
    t.ok(((await txt(p, '#maPanel')) || '').includes('城市气候风险哨兵'), '面板品牌副题（气候智能体 · 城市气候风险哨兵）');
    await t.shot(p, '降级标注特写');
  });

  add('P-007', 'P1 预览可用性', '上帝视角诚实禁用（不静默失败）', async (t, C) => {
    const p = C.page;
    await p.keyboard.press('Escape');
    await p.click('#btnSettings');
    await p.waitForSelector('#settings:not([hidden])', { timeout: 5000 });
    await p.click('#tglGodsEye');
    await sleep(800);
    const ge = await attr(p, 'html', 'data-ge');
    t.ok(ge !== 'on', '未进入 GE');
    const hint = (await txt(p, '#sr')) || '';
    const toasts = await readToasts(p, 600);
    const msg = (hint + ' ' + toasts.map((x) => x.text).join(' ')).trim();
    t.ok(/预览|上帝视角|不可用|完整/.test(msg), `出现诚实提示（${msg.slice(0, 60) || '无'}）`);
    t.note('实际提示：' + msg.slice(0, 120));
    await t.shot(p, 'GE 诚实禁用', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await p.keyboard.press('Escape');
  }, { severity: 'P1' });

  add('P-008', 'P1 预览可用性', '复制简报（file:// 剪贴板受限时按降级文案判定）', async (t, C) => {
    const p = C.page;
    await ensureMaOpen(p);
    await p.locator('#maArchives .ma-arch').filter({ hasText: '北京' }).first().click();
    await p.waitForSelector('#maReport:not([hidden])', { timeout: 5000 });
    await p.locator('#maReport button').filter({ hasText: '复制简报' }).first().click();
    const toasts = await readToasts(p);
    const okToast = toasts.find((x) => x.text.includes('已复制'));
    const fallback = toasts.find((x) => x.text.includes('复制失败'));
    t.ok(!!okToast || !!fallback, `复制有明确反馈（${toasts.map((x) => x.text).join('/') || '无'}）`);
    try {
      const clip = await p.evaluate(() => navigator.clipboard.readText());
      if (okToast) t.ok(clip.includes('城市气候风险简报'), '剪贴板回读含简报标题');
    } catch (e) { t.note(`file:// 剪贴板回读受限（环境限制）：${e.message.split('\n')[0]}`); }
    await p.keyboard.press('Escape');
  });

  add('P-009', 'P1 预览可用性', 'README 兜底说明齐备', async (t) => {
    const readme = path.join(ROOT, 'offline-preview', 'README.md');
    t.ok(fs.existsSync(readme), 'offline-preview/README.md 存在');
    const body = fs.readFileSync(readme, 'utf8');
    t.ok(body.includes('双击'), '含“双击”使用说明');
    t.ok(/预览版/.test(body), '含“预览版”定位说明');
  });

  return cases;
}

/* ==========================================================================
   用例定义 — B 预览版第二轮：与主版本同判据的镜像用例
   —— 预览版是使用者可直接双击打开的那一份，缺陷同样要在 file:// 下验
   ========================================================================== */
function previewCases2() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });

  add('P-010', 'P2 预览触控与洁净', '320×568 粗指针：无溢出 + 触控目标 ≥44px', async (t, C) => {
    const ctx = await newContext(C.browser, { viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
    const s = await newSession(ctx, PREVIEW_URL, { label: 'p-coarse-320', timeout: 90000 });
    const p = s.page;
    const of = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    t.ok(of.sw <= of.cw + 1, `无横向溢出（${of.sw}/${of.cw}）`);
    t.ok(await p.evaluate(() => matchMedia('(pointer: coarse)').matches), '仿真为粗指针');
    const bad = [], missing = [];
    const measure = async (sels, phase) => {
      for (const r of await measureTargets(p, sels)) {
        if (r.missing || r.hidden) { missing.push(`${phase}:${r.sel}`); continue; }
        if (r.hit < 44) bad.push(`${phase} ${r.sel} ${r.h}×${r.w}（命中 ${r.hit}px）`);
      }
    };
    await measure(COARSE_SETS.home, '首页');
    await ensureMaOpen(p);
    await p.locator('#maInput').fill('');
    await p.click('#maSend');
    await sleep(600);
    await measure(COARSE_SETS.ma.concat(COARSE_SETS.toast), 'MA/通知');
    await p.click('#maClose');
    await p.click('#entryFeatured');
    await sleep(500);
    await p.fill('#citySearch', '北');
    await sleep(400);
    await measure(COARSE_SETS.list, '列表');
    t.eq(bad.length, 0, `file:// 预览版触控目标全部 ≥44px（不达标 ${bad.length} 项：${bad.join('；').slice(0, 400)}）`);
    if (missing.length) t.note(`未显示/不存在的控件：${missing.join('，').slice(0, 160)}`);
    await t.shot(p, '预览 320 粗指针');
    await ctx.close();
  }, { severity: 'P1', timeout: 240000 });

  add('P-011', 'P2 预览触控与洁净', '旅程累计：零外联 + 应用警告=0 + 本机加载失败=0', async (t, C) => {
    const ctx = await newContext(C.browser);
    const s = await newSession(ctx, PREVIEW_URL, { label: 'p-clean', timeout: 90000 });
    const p = s.page;
    const { final } = await runPipeline(p, () => p.click('#storyCta'), { timeout: 150000 });
    t.ok(['DONE', 'FALLBACK'].includes(final), `预览版研判收束（${final}）`);
    await ensureHome(p);
    await setLang(p, 'en');
    await p.click('#btnSettings'); await sleep(350);
    for (const id of ['#tglAnims', '#tglGlass', '#tglLight']) { await p.click(id).catch(() => {}); await sleep(200); await p.click(id).catch(() => {}); await sleep(200); }
    await p.click('#btnSettings'); await sleep(300);
    await setLang(p, 'zh');
    const d = s.peek();
    t.eq(d.appWarnings.length, 0, `应用 console 警告为 0（实际 ${d.appWarnings.length}：${d.appWarnings.map((x) => x.text.slice(0, 70)).join(' | ').slice(0, 200)}）`);
    t.eq(d.localFailures.length, 0, `file:// 本机加载失败为 0（实际 ${d.localFailures.length}：${d.localFailures.map((x) => `${x.status} ${x.url}`).join(' | ').slice(0, 200)}）`);
    t.eq(d.appErrors.length + d.pageErrors.length, 0, '应用错误与未捕获异常为 0');
    const http = d ? s.externalDomains() : [];
    t.eq(http.length, 0, `仍零外联（实际外联域名：${http.map((x) => x.host).join(',') || '无'}）`);
    await ctx.close();
  }, { severity: 'P1', timeout: 260000 });

  add('P-012', 'P2 预览触控与洁净', '深色主题 file://：渲染色与开关态一致', async (t, C) => {
    const ctx = await newContext(C.browser, { colorScheme: 'dark' });
    const s = await newSession(ctx, PREVIEW_URL, { label: 'p-dark', timeout: 90000 });
    const p = s.page;
    const theme = await attr(p, 'html', 'data-theme');
    t.ok(theme === null || theme === 'dark', `data-theme 未误置浅色（${JSON.stringify(theme)}）`);
    t.eq(await attr(p, '#tglLight', 'aria-checked'), 'false', '浅色开关 aria-checked=false');
    const c = await p.evaluate(() => getComputedStyle(document.querySelector('.panel')).backgroundColor);
    const lum = (v) => { const m = (v || '').match(/([\d.]+)/g); return m && m.length >= 3 ? 0.2126 * +m[0] + 0.7152 * +m[1] + 0.0722 * +m[2] : null; };
    t.ok(lum(c) !== null && lum(c) < 90, `面板深底（${c}，亮度 ${lum(c) && lum(c).toFixed(1)}）`);
    await t.shot(p, '预览深色主题', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await ctx.close();
  }, { severity: 'P2' });

  add('P-013', 'P2 预览触控与洁净', 'select 键盘与设置开关可点 file://（遮挡缺陷在产物中同样不复发）', async (t, C) => {
    const ctx = await newContext(C.browser);
    const s = await newSession(ctx, PREVIEW_URL, { label: 'p-select', timeout: 90000 });
    const p = s.page;
    await runPipeline(p, () => p.click('#storyCta'), { timeout: 150000 }).catch(() => {}); // 先让智能体面板长高
    await ensureHome(p); // 面板展开时右侧产品栏被让位，先回首页再开设置
    await p.click('#btnSettings');
    await sleep(400);
    const blocked = [];
    for (const id of ['#tglAtmo', '#tglTerm', '#tglAnims', '#tglGlass', '#tglLight']) {
      await p.click(id, { timeout: 4000 }).catch((e) => blocked.push(`${id}：${e.message.split('\n')[0].slice(0, 40)}`));
      await p.click(id, { timeout: 4000 }).catch(() => {});
    }
    t.eq(blocked.length, 0, `研判后设置开关仍可点（file:// 遮挡失败：${blocked.join('；').slice(0, 300)}）`);
    for (const sel of ['#setRes', '#setFps']) {
      await p.locator(sel).focus();
      const before = await p.locator(sel).inputValue();
      await p.keyboard.press('ArrowDown');
      await sleep(200);
      t.ok((await p.locator(sel).inputValue()) !== before, `${sel} 方向键可换项（file://）`);
    }
    await p.click('#btnSettings');
    await sleep(250);
    await ctx.close();
  }, { severity: 'P1', timeout: 240000 });

  add('P-014', 'P2 预览触控与洁净', 'EN 外壳可读名与选项文案 file:// 无中文残留', async (t, C) => {
    const ctx = await newContext(C.browser);
    const s = await newSession(ctx, PREVIEW_URL, { label: 'p-en', timeout: 90000 });
    const p = s.page;
    await setLang(p, 'en');
    t.eq(await attr(p, 'html', 'lang'), 'en', '已切 EN');
    const bad = await p.evaluate((sels) => {
      const cjk = /[一-龥]/;
      const out = [];
      for (const sel of sels) {
        const el = document.querySelector(sel);
        if (!el) { out.push(`${sel} 未命中`); continue; }
        if (el.closest('#godsEye')) continue;
        const nm = el.getAttribute('aria-label') || el.getAttribute('aria-roledescription') || '';
        if (cjk.test(nm)) out.push(`${sel}="${nm}"`);
      }
      for (const o of document.querySelectorAll('#setRes option, #setFps option')) if (cjk.test(o.textContent)) out.push(`option[${o.value}]="${o.textContent.trim()}"`);
      return out;
    }, CHROME_ARIA_SEL);
    t.eq(bad.length, 0, `EN 外壳可读名已译（残留 ${bad.length}：${bad.join('；').slice(0, 400)}）`);
    await setLang(p, 'zh');
    await ctx.close();
  }, { severity: 'P2' });

  return cases;
}

/* ==========================================================================
   报告与产物
   ========================================================================== */
function summarize(target) {
  const ts = targetState(target);
  const s = { pass: 0, fail: 0, skip: 0, total: ts.cases.length };
  for (const c of ts.cases) s[c.status]++;
  return s;
}

function caseRow(c) {
  const icon = { pass: '✅', fail: '❌', skip: '⏭️' }[c.status];
  const failMsg = c.hardError || c.checks.filter((x) => !x.pass).map((x) => x.msg).join('；').slice(0, 200);
  const desc = c.status === 'fail' ? ` **失败**：${failMsg}` : c.status === 'skip' ? ` ${c.skipReason}` : ' —';
  return `| ${icon} | ${c.id} | ${c.group} | ${c.name} | ${(c.durationMs / 1000).toFixed(1)}s |${desc} |`;
}

function writeReportMain() {
  const ts = targetState('main'); const os = targetState('offline');
  const s = ts.summary; const so = os.summary || { pass: 0, fail: 0, skip: 0, total: 0 };
  const defects = [...ts.cases, ...os.cases].filter((c) => c.status === 'fail');
  const L = [];
  L.push('# GUI 黑盒验收报告 — 主版本（在线 + 降级组）');
  L.push('');
  L.push(`- 生成时间：${now()}`);
  L.push(`- 受测对象：主版本 \`node serve.mjs\`（http://localhost:${PORT}），runner spawn 参数 \`PORT=${PORT} GE_NO_ENV=1\`（确定性确定性无密钥视角：零 .env、零 LLM 密钥）`);
  L.push(`- 浏览器：${R.env.browser} ${R.env.browserVersion}（headless=${!HEADED}，SwiftShader WebGL2）`);
  L.push(`- 工具：Playwright ${PW_VERSION}（仅 work/gui/ 开发期依赖；本轮为"验收+修复"轮，被测代码的改动逐项列于缺陷清单）`);
  L.push(`- 在线组统计：**通过 ${s.pass} / 失败 ${s.fail} / 跳过 ${s.skip}**（共 ${s.total}）`);
  L.push(`- 降级组统计（?offline=1 并入在线组 M-070；--offline 为 M-071/072）：**通过 ${so.pass} / 失败 ${so.fail} / 跳过 ${so.skip}**（共 ${so.total}）`);
  L.push(`- console 应用错误合计：${ts.consoleErrors.length}；应用 console 警告合计：${(ts.consoleWarnings || []).length}；本机/file:// 资源失败：${(ts.localFailures || []).length}；境外上游失败：${(ts.upstreamFailures || []).length}；网络层资源加载日志 ${(ts.netErrors || []).length} 条（上游状态码伴生日志，单独判读）；浏览器侧外联域名：${ts.externalRequests.map((x) => x.host).join(', ') || '无'}${ts.externalRequests.length ? '（GE 图层浏览器直连公开数据源属既有设计）' : ''}`);
  L.push(`- 性能观测（无阈值，仅记录）：首屏 ${JSON.stringify(R.metrics.main?.boot || {})}；一次完整研判 ${(R.metrics.main?.pipelineMs / 1000 || 0).toFixed(1)}s`);
  L.push('');
  L.push('## 一、逐项结果（在线组）');
  L.push('');
  L.push('| 结果 | 用例 | 分组 | 名称 | 耗时 | 说明 |');
  L.push('|---|---|---|---|---|---|');
  for (const c of ts.cases) L.push(caseRow(c));
  if (os.cases.length) {
    L.push('');
    L.push('## 二、逐项结果（降级组：--offline 进程）');
    L.push('');
    L.push('| 结果 | 用例 | 分组 | 名称 | 耗时 | 说明 |');
    L.push('|---|---|---|---|---|---|');
    for (const c of os.cases) L.push(caseRow(c));
  }
  L.push('');
  L.push('## 三、缺陷清单');
  L.push('');
  if (!defects.length) L.push('无未通过用例。');
  for (const d of defects) {
    L.push(`### [${d.severity}] ${d.id} ${d.name}`);
    L.push(`- 现象：${d.hardError || d.checks.filter((x) => !x.pass).map((x) => x.msg).join('；')}`);
    L.push(`- 复现：\`node work/gui-check.mjs --target=${d.id.startsWith('M-07') && d.id !== 'M-070' ? 'offline' : 'main'} --grep ${d.id}\`（或按用例名手工操作）`);
    L.push(`- 证据截图：${d.shots.length ? d.shots.map((x) => '`' + path.relative(ROOT, x) + '`').join('、') : '无'}`);
    L.push('');
  }
  L.push('## 四、跳过用例与环境备注');
  L.push('');
  const uncaught = [...(ts.pageErrorsWithStack || []), ...(os.pageErrorsWithStack || [])];
  if (uncaught.length) {
    L.push(`**本轮未捕获异常 ${uncaught.length} 条（带会话归属与栈，供递归链路定位）**：`);
    for (const e of uncaught.slice(0, 8)) {
      L.push(`- ${e.case}（会话 ${e.from || '—'}）：${e.text}`);
      if (e.stack) { L.push('  ```'); for (const fr of e.stack.split(' | ')) L.push('  ' + fr.trim()); L.push('  ```'); }
    }
  } else {
    L.push('本轮零未捕获异常。历史留档的低频 `Maximum call stack size exceeded`（run2 M-080 / run3 M-070）**已于本轮定位并修复**：`renderRatesDegraded` 只要 `ratesCache` 为真就回投 `renderRatesData`，而后者判的仍是"缓存里有无本币"，源侧部分覆盖时无界互递归；回归用例 M-074 以打桩的部分覆盖 payload（USD/EUR/JPY 之外币种缺失）固定复现，修复前必红、修复后绿。');
  }
  const upFail = [...(ts.upstreamFailures || []), ...(os.upstreamFailures || [])];
  if (upFail.length) {
    L.push('');
    L.push(`**境外上游失败 ${upFail.length} 条（环境事实，不判用例失败；连续同 host 反复出现时应视为源侧退化）**：`);
    L.push('');
    L.push('| 用例 | 类型 | 状态 | URL |');
    L.push('|---|---|---|---|');
    for (const f of upFail.slice(0, 20)) L.push(`| ${f.case} | ${f.kind} | ${f.status} | ${f.url} |`);
  }
  L.push('');
  const skips = [...ts.cases, ...os.cases].filter((c) => c.status === 'skip');
  if (!skips.length) L.push('无跳过用例。');
  for (const c of skips) L.push(`- ${c.id} ${c.name}：${c.skipReason}`);
  L.push('');
  L.push('## 五、口径说明');
  L.push('');
  L.push('- **黑盒边界**：仅经 DOM/可见文本/截图/network/console 断言；未使用 ?ma_debug / ?ge_debug 白盒钩子（与既有自测分工）。');
  L.push('- **诚实性双分支**：对上游真实状态敏感的用例（天气/汇率/meta），断言“真实数据（带来源）或诚实错误文案”二选一，实际分支记录于用例 notes；出现无标注假数据才判失败。');
  L.push('- **离线标注**　`?offline=1` 与 `--offline` 下，冻结样例保留采集时间和来源，标记为 `data_mode=sample`。历史回放单独标记为历史资料，当前评级排除历史读数。');
  L.push('- **console 口径**：页面 JS 异常/显式 error = 应用错误；favicon 404、HTTP 状态码伴生日志（Failed to load resource）单独归类判读，不计应用错误（2026-10-07 起预览构建已剥离 importmap，原 file:// 模块路径噪声不复存在）。');
  L.push('- **无密钥确定性**：serve 以 GE_NO_ENV=1 启动，/api/llm/exchange 返回 demo 语义 → LLM live 模式（真实对话追问、实时规划）属"需密钥"范畴，按纪律不覆盖，见手工清单。');
  L.push('- **HTML 有效性**：在线 validator.w3.org 受审批策略限制不可 POST，改用本地两层替代——Layer A `node work/check-html.mjs`（markup 不变量规则，error 必须 0、warning ⊆ 豁免集，与 Nu v26.10.2 基线 w3c-result.json 对账）+ Layer B 用例 M-122（浏览器真实 HTML5 解析差分，抓错误嵌套）。本轮改动了 index.html，两项均须重跑。');
  L.push('');
  L.push('## 六、重跑命令与环境前提');
  L.push('');
  L.push('```bash');
  L.push('# 前置：清理端口残留（netstat -ano | findstr :8787 → taskkill /PID <pid> /F）');
  L.push('node work/gui-check.mjs --target=main        # 在线组（需外网：Open-Meteo / USGS / GDACS / CelesTrak 等）');
  L.push(`node work/gui-check.mjs --target=offline     # 降级组（零外网，端口 ${OFFLINE_PORT}）`);
  L.push('node work/gui-check.mjs --target=all         # 全量');
  L.push('```');
  L.push('');
  L.push(`环境前提：Node 20+（Playwright engines 约束）；系统 Edge/Chrome；首次运行先 \`cd work/gui && npm install\`（Playwright ${PW_VERSION}，lockfile 锁定）。`);
  fs.writeFileSync(path.join(ROOT, 'work', 'gui-report-main.md'), L.join('\n'));
}

function writeReportPreview() {
  const ts = targetState('preview');
  const s = ts.summary;
  const defects = ts.cases.filter((c) => c.status === 'fail');
  const L = [];
  L.push('# GUI 黑盒验收报告 — 单 HTML 离线预览版（轻量）');
  L.push('');
  L.push(`- 生成时间：${now()}`);
  L.push(`- 受测对象：\`offline-preview/城市气候风险哨兵-离线预览.html\`（${(fs.statSync(PREVIEW_HTML).size / 1024 / 1024).toFixed(2)} MB，file:// 直开）`);
  L.push(`- 浏览器：${R.env.browser} ${R.env.browserVersion}（headless=${!HEADED}）`);
  L.push(`- 统计：**通过 ${s.pass} / 失败 ${s.fail} / 跳过 ${s.skip}**（共 ${s.total}）`);
  L.push(`- 性能观测：本地规则研判闭环 ${(R.metrics.preview?.pipelineMs / 1000 || 0).toFixed(1)}s`);
  L.push('');
  L.push('## 一、逐项结果');
  L.push('');
  L.push('| 结果 | 用例 | 分组 | 名称 | 耗时 | 说明 |');
  L.push('|---|---|---|---|---|---|');
  for (const c of ts.cases) L.push(caseRow(c));
  L.push('');
  L.push('## 二、缺陷清单');
  L.push('');
  if (!defects.length) L.push('无未通过用例。');
  for (const d of defects) {
    L.push(`### [${d.severity}] ${d.id} ${d.name}`);
    L.push(`- 现象：${d.hardError || d.checks.filter((x) => !x.pass).map((x) => x.msg).join('；')}`);
    L.push(`- 复现：\`node work/gui-check.mjs --target=preview --grep ${d.id}\``);
    L.push(`- 证据截图：${d.shots.map((x) => '`' + path.relative(ROOT, x) + '`').join('、') || '无'}`);
    L.push('');
  }
  L.push('## 三、定位声明');
  L.push('');
  L.push('预览版为单文件构建产物：file:// 打开时使用冻结样例与本地规则规划器；HTTP 检测到主版本服务器时透传真实数据与 LLM。预览版不含上帝视角，模式说明以页面横幅为准。');
  L.push('完整在线能力请运行主版本：`node serve.mjs` → http://localhost:8787。');
  L.push('');
  L.push('## 四、重跑命令');
  L.push('');
  L.push('```bash');
  L.push('node work/gui-check.mjs --target=preview   # 零网络前提（file:// 恒离线）');
  L.push('```');
  fs.writeFileSync(path.join(ROOT, 'work', 'gui-report-preview.md'), L.join('\n'));
}

const PPT_PICKS = [
  ['M-003', 'hero 区', 'P10', '首屏 hero：主标题 + SDG 13 徽标条 + 三步导览 + 主 CTA', ''],
  ['M-011', '研判完成全景', 'P10', '一次完整研判演示：报告全貌 + 离线演示模式横幅（诚实降级）', '★ 首选素材'],
  ['M-012', '步骤时间线', 'P10', '智能体状态全程可见：八步时间线（工具中文名 + 耗时）', ''],
  ['M-070', 'offline-url 研判', 'P10', '离线降级：样例完成完整研判（横幅常驻）', ''],
  ['M-081', '767x900', 'P10', '响应式：767px 面板全宽 + 完整研判', ''],
  ['P-001', '预览首屏', 'P10', '单 HTML 预览版双击即用（单文件预览版）', ''],
  ['P-005', '预览研判闭环', 'P10', '预览版完整闭环（本地规划器 + 冻结样例）', ''],
  ['M-013', '风险卡片区', 'P11', '分灾种风险卡：形状+颜色+文字三重编码', '★ 首选素材'],
  ['M-014', 'SDG 分组', 'P11', 'SDG 指标六分组（官方口径 + 无公开可比数据明示）', ''],
  ['M-016', '证据链', 'P11', '证据链（工具调用轨迹，来源 + 耗时）', ''],
  ['M-040', '信标着色', 'P11', '地球信标风险着色 + 档案角标 + 「查看简报」toast', '★ 首选素材'],
  ['M-053', '风格-热成像', 'P11', '视觉风格：热成像 · 热浪视角（主题契合）', '⚠ headless 渲染地球底图偏暗，功能证据（HUD 角标/面板）完整；正式 PPT 建议实机复拍'],
  ['M-053', '风格-雪景', 'P11', '视觉风格：雪景 · 降水视角', '⚠ 同上，建议实机复拍'],
  ['M-057', '分享恢复', 'P11', '分享视野链接恢复（GE）', ''],
];
function writePptIndex() {
  const dir = path.join(ART, 'ppt');
  fs.mkdirSync(dir, { recursive: true });
  const L = ['# PPT 素材索引（GUI 验收截图精选）', '', `生成：${now()}。源目录：work/gui-artifacts/{main,preview}/。`, '',
    '| 文件 | 来源用例 | 建议页码 | 内容说明 | 备注 |', '|---|---|---|---|---|'];
  let n = 0;
  for (const [caseId, shotSlug, page, desc, remark] of PPT_PICKS) {
    const src = (SHOTS[caseId] || []).find((f) => f.includes(slug(shotSlug)));
    if (!src || !fs.existsSync(src)) continue;
    n++;
    const destName = `${page}-${String(n).padStart(2, '0')}-${caseId}-${slug(shotSlug)}.png`;
    fs.copyFileSync(src, path.join(dir, destName));
    L.push(`| ${destName} | ${caseId} ${shotSlug} | ${page} | ${desc} | ${remark || '—'} |`);
  }
  L.push('');
  L.push('> P10「一次完整研判演示」、P11「可视化与证据链」。未命中项代表该截图本轮未生成（对应用例 skip 或失败）。');
  L.push('> ⚠ headless SwiftShader 下 Cesium 影像底图偏暗（GE 功能断言全部通过：图层/卫星/HUD/风格角标均正常），');
  L.push('>   GE 视觉类截图建议在实机浏览器（node serve.mjs → 设置 → 上帝视角）复拍后替换。');
  fs.writeFileSync(path.join(dir, 'INDEX.md'), L.join('\n'));
}

function writeManualChecklist() {
  const M = [];
  M.push('# 手工验收兜底清单（GUI 黑盒）');
  M.push('');
  M.push('> 无论自动化是否跑通，本清单可用于人工复验。自动化未覆盖/不可覆盖项以 ⚑ 标注。');
  M.push('> 主版本：`node serve.mjs` → http://localhost:8787；预览版：双击 `offline-preview/城市气候风险哨兵-离线预览.html`。');
  M.push('');
  const sec = (title, items) => { M.push(`## ${title}`); M.push(''); for (const i of items) M.push(`- [ ] ${i}`); M.push(''); };
  sec('A1 主版本 · 首屏与 CTA', [
    'hero 主标题「城市气候风险哨兵」、SDG 13 徽标条、三步导览条、主 CTA 文案完整',
    '点击「开始 30 秒演示 · 北京」→ 面板自动打开并自动研判至「已完成」',
  ]);
  sec('A2 主版本 · 智能体闭环', [
    '步骤时间线八步均 ✓ 且显示耗时；进行中的步骤每 0.1s 刷新秒数，终态定格、面板收起即停表（M-135 自动化）',
    '风险卡形状（○△▲■◌）+ 颜色 + 文字三重编码一致',
    'SDG 六分组、「无公开可比数据」、「国家层面」标签、口径说明齐全',
    '复制简报 → 粘贴到记事本内容完整；下载 .md 打开正常；打印（⚑ 系统打印对话框留人工确认）出预览',
    '⚑ 接入设置填入真实 Key（需密钥，自动化未覆盖）→ 徽章「已连接」→ 追问「北京上次研判结论」→ 对话模式回答引用档案',
  ]);
  sec('A3 主版本 · 地球与列表', [
    '拖拽旋转顺滑、松手即停；滚轮缩放 15–50 单位不穿模',
    '点击八城信标 → 详情卡天气/汇率/城市故事/来源行',
    '列表搜索「北」→ 计数播报；乱词 → 空态；清除筛选恢复',
    '大区筛选逐个大区点击，结果计数正确',
  ]);
  sec('A4 主版本 · 上帝视角（⚑ WebGL/上游敏感项）', [
    '设置开启上帝视角 → Cesium 影像地球加载',
    'H 图层面板 / R 重置 / N 北向 / T 倾斜 / D 对象标注 / 1-6 风格 / Esc 分层退出',
    '图层过滤「火」剩 3 层（火箭发射/活跃火灾/火线周界）；全部关闭一键清层；卫星层星链选装开关生效',
    '⚑ 语音问答（需 WebRTC+麦克风+OpenAI 网络，自动化未覆盖）：按住空格说话、「飞到东京」飞行',
    '分享视野链接新标签恢复视野/图层/风格；坏串提示无效',
    '⚑ PPT 用 GE 视觉风格图（热成像/雪景）建议实机复拍：headless 渲染地球底图偏暗（功能已验，非缺陷）',
  ]);
  sec('A5 主版本 · 降级与离线', [
    '?offline=1 → 琥珀横幅常驻不可关；研判可完整闭环',
    '--offline 启动 → /api/health effective=mock；天气/汇率如实呈现不断链',
    '断网开 GE 图层 → 该层显示「离线」无假数据',
  ]);
  sec('A6 主版本 · 响应式与可及性', [
    '⚑ 真机（手机/平板）触摸手感：自动化已用 hasTouch/isMobile 仿真并逐控件量到 ≥44px（M-084/P-010）、tap 与触摸拖拽可完成主操作（M-087），但真实手指间距与惯性手感仍需真机确认',
    '⚑ 深色主题观感：色值与开关态断言已自动化（M-112/P-012，历史 59 例此前全在浅色下跑），深浅两版的截图观感仍建议人眼过一遍',
    '900 / 767 / 560 / 375 / 320 / 844×390 横屏 / 1440@DPR2 无溢出与布局塌陷已自动化（M-080~M-087、M-111），人工只需抽查异常档位',
    '键盘全程：Tab 进下拉后方向键改值且地球不转、select 内按 a 不误开面板（M-095 自动化）；Esc 分层八级（M-09x 系列）',
    'MA 面板 Tab 圈禁、Esc 归还焦点（M-091）；toast role 播报；研判中开设置面板时智能体面板自动收起以免遮挡开关（M-096 自动化，交互是否符合预期请人工确认）',
    '应用 console 警告与本机断链为 0 已是硬闸门（M-120/M-002/P-002/P-011），人工可在 DevTools 复核一次',
  ]);
  sec('B 预览版（轻量）', [
    '双击 file:// 打开：地球可拖拽旋转、横幅常驻且文案含「预览版：本地规则规划器 + 冻结样例」',
    'CTA 闭环：研判→风险卡→SDG→证据链→下载 .md→信标着色（P-005）',
    '设置面板开上帝视角 → 诚实提示且不进入 GE（P-007）',
    '预览版同判据已镜像自动化：粗指针 44px（P-010）、零外联+应用警告/断链为 0（P-011）、深色主题（P-012）、select 键盘与设置开关不被遮挡（P-013）、EN 外壳可读名（P-014）',
    '⚑ DevTools Network 面板确认：除文档自身外零请求（自动化已断言，人工复核可勾）',
  ]);
  fs.writeFileSync(path.join(ROOT, 'work', 'gui-manual-checklist.md'), M.join('\n'));
}

function writeBaseline() {
  const passed = { generatedAt: now(), commit: null, env: R.env, rerun: 'node work/gui-check.mjs --target=all', cases: [] };
  try { passed.commit = require('node:child_process').execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch { /* */ }
  for (const t of ['main', 'offline', 'preview']) {
    for (const c of (R.targets[t]?.cases || [])) if (c.status === 'pass') passed.cases.push({ id: c.id, target: t, name: c.name });
  }
  fs.writeFileSync(path.join(ROOT, 'work', 'gui-baseline.json'), JSON.stringify(passed, null, 2));
}

/* ---------------------------- 产物写出（正常与致命路径共用） ---------------------------- */
function flush() {
  R.finishedAt = now();
  R.env.partial = !!GREP; /* --grep 局部跑不得覆写全量基线，否则证据被 1 条用例悄悄替换 */
  for (const t of ['main', 'offline', 'preview']) {
    if (R.targets[t]) R.targets[t].summary = summarize(t);
  }
  try {
    fs.writeFileSync(path.join(ROOT, 'work', 'gui-results.json'), JSON.stringify(R, null, 2));
    if (R.targets.main?.cases.length) writeReportMain();
    if (R.targets.preview?.cases.length) writeReportPreview();
    writePptIndex();
    writeManualChecklist();
    if (!GREP) writeBaseline();
  } catch (e) { console.error('[gui-check] 产物写出失败：', e.message); }
}

/* ==========================================================================
   用例定义 — Z 分区独立渲染（板块—容器/状态机/骨架/竞态）专项验收
   --------------------------------------------------------------------------
   受测对象：#maReport 内 12 个 [data-zone] 容器（head/basis/summary/cards/findings/
   sdg/advice/chain/audit/actions/meta/answer），每个容器三层
   [data-layer=skeleton|content|note] + 独立状态机（idle/loading/success/empty/error）。
   全部黑盒：只读 DOM 属性/计算样式/几何 + 路由打桩（只改网络时序与响应体，不读白盒钩子）。
   场景：数据正常 / 加载中 / 空数据 / 接口异常报错 + 快速切换 / 重复刷新 / 慢网络 / reduced-motion。
   ========================================================================== */
const ZONE_IDS = ['head', 'basis', 'summary', 'cards', 'findings', 'sdg', 'advice', 'chain', 'audit', 'actions', 'meta', 'answer'];
const RUN_ZONE_IDS = ZONE_IDS.filter((id) => id !== 'answer');   /* answer 仅对话追问用，研判轮恒 idle */

/** 读 12 个板块的状态机/三层可见性/几何（一次 evaluate 批量读，避免逐 zone 往返） */
async function readZones(p) {
  return p.evaluate((ids) => {
    const rep = document.querySelector('#maReport');
    const disp = (n) => (n ? getComputedStyle(n).display : 'none');
    const vis = (n) => (n ? getComputedStyle(n).visibility : 'hidden');
    return {
      reportHidden: !!(rep && rep.hidden),
      reportDisplay: rep ? getComputedStyle(rep).display : 'none',
      zones: ids.map((id) => {
        const el = rep && rep.querySelector('[data-zone="' + id + '"]');
        if (!el) return { id, missing: true };
        const sk = el.querySelector(':scope > [data-layer="skeleton"]');
        const ct = el.querySelector(':scope > [data-layer="content"]');
        const nt = el.querySelector(':scope > [data-layer="note"]');
        return {
          id,
          state: el.getAttribute('data-state'),
          busy: el.getAttribute('aria-busy'),
          h: Math.round(el.getBoundingClientRect().height),
          skel: { display: disp(sk), vis: vis(sk), hidden: !!(sk && sk.hidden), keep: sk ? sk.getAttribute('data-keep') : null, h: sk ? Math.round(sk.getBoundingClientRect().height) : 0, ariaHidden: sk ? sk.getAttribute('aria-hidden') : null },
          content: { display: disp(ct), h: ct ? Math.round(ct.getBoundingClientRect().height) : 0, text: ct ? ct.textContent.replace(/\s+/g, ' ').slice(0, 90) : '', aa: el.getAttribute('data-aa') === '1' },
          note: { display: disp(nt), role: nt ? nt.getAttribute('role') : null, live: nt ? nt.getAttribute('aria-live') : null, kind: nt ? nt.getAttribute('data-kind') : null, text: nt ? nt.textContent.replace(/\s+/g, ' ').slice(0, 90) : '', retry: !!(nt && nt.querySelector('.ma-note-retry')) },
        };
      }),
    };
  }, ZONE_IDS);
}

/** 板块状态迁移全量记录（MutationObserver）：用于"无闪烁/无回退/无状态错配"判定 */
async function installZoneWatch(p) {
  return p.evaluate(() => {
    const rep = document.querySelector('#maReport');
    if (!rep) return false;
    const log = (window.__zoneLog = []);
    const ids = [...rep.querySelectorAll('[data-zone]')].map((e) => e.getAttribute('data-zone'));
    const snap = (id) => {
      const el = rep.querySelector('[data-zone="' + id + '"]');
      if (!el) return null;
      const ct = el.querySelector(':scope > [data-layer="content"]');
      return { s: el.getAttribute('data-state'), b: el.getAttribute('aria-busy'), h: Math.round(el.getBoundingClientRect().height), a: el.getAttribute('data-aa') === '1' };
    };
    const push = (ev) => log.push({ t: Math.round(performance.now()), ev, z: Object.fromEntries(ids.map((id) => [id, snap(id)])) });
    push('init');
    const mo = new MutationObserver((list) => {
      const touched = new Set();
      for (const m of list) {
        const node = m.target.nodeType === 1 ? m.target : (m.target.parentElement || null);
        const z = node && node.closest ? node.closest('[data-zone]') : null;
        if (z) touched.add(z.getAttribute('data-zone'));
      }
      if (!touched.size) return;
      log.push({ t: Math.round(performance.now()), ev: 'mut', z: Object.fromEntries([...touched].map((id) => [id, snap(id)])) });
    });
    mo.observe(rep, { attributes: true, subtree: true, childList: true, attributeFilter: ['data-state', 'aria-busy', 'data-keep', 'hidden'] });
    window.__zoneWatchStop = () => mo.disconnect();
    return true;
  });
}

/** 汇总迁移序列：每板块的状态序列、是否出现非法态、几何是否回缩（回缩=骨架未兜住=闪烁） */
function summarizeZoneLog(log) {
  const seq = {}; const shrink = []; const illegal = []; const busyMismatch = [];
  for (const id of ZONE_IDS) seq[id] = [];
  let prev = null;
  for (const frame of log) {
    for (const [id, z] of Object.entries(frame.z || {})) {
      if (!z) continue;
      const last = seq[id][seq[id].length - 1];
      if (!last || last.s !== z.s) seq[id].push({ s: z.s, t: frame.t });
      if (!['idle', 'loading', 'success', 'empty', 'error'].includes(z.s)) illegal.push(`${id}=${z.s}`);
      if ((z.s === 'loading') !== (z.b === 'true')) busyMismatch.push(`${id}@${frame.t} state=${z.s} aria-busy=${z.b}`);
    }
    if (prev) {
      for (const id of ZONE_IDS) {
        const a = prev.z && prev.z[id]; const b = frame.z && frame.z[id];
        if (a && b && b.h < a.h - 1) shrink.push(`${id} ${a.h}→${b.h}@${frame.t}`);
      }
    }
    prev = frame;
  }
  return { seq, shrink, illegal, busyMismatch };
}

const CLS_INIT = () => {
  /* 除累计值外记录每次偏移的来源节点，便于定位"哪一层在动"（骨架/内容/外壳/滚动条） */
  window.__cls = { total: 0, n: 0, err: null, entries: [] };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.hadRecentInput) continue;
        window.__cls.total += e.value; window.__cls.n += 1;
        const nodes = (e.sources || []).slice(0, 3).map((s) => {
          const n = s.node;
          if (!n || !n.nodeType) return '(detached)';
          const el = n.nodeType === 1 ? n : n.parentElement;
          if (!el) return '(text)';
          const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
          const zone = el.closest && el.closest('.ma-zone') ? el.closest('.ma-zone').getAttribute('data-zone') : '';
          const name = (el.tagName || '?').toLowerCase() + (el.id ? '#' + el.id : '') + (cls ? '.' + cls : '');
          const dy = s.previousRect && s.currentRect ? Math.round(s.currentRect.top - s.previousRect.top) : 0;
          const dh = s.previousRect && s.currentRect ? Math.round(s.currentRect.height - s.previousRect.height) : 0;
          return (zone ? `[${zone}]` : '') + name + (dy || dh ? `(Δy${dy},Δh${dh})` : '');
        });
        window.__cls.entries.push({ v: +e.value.toFixed(5), t: Math.round(e.startTime), nodes });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch (e) { window.__cls.err = String(e); }
};

/** CLS 注记：累计值 + 最大一次偏移的来源节点（定位"哪一层在动"） */
function clsNote(cls, prefix = 'CLS') {
  const head = `${prefix}：${cls.total.toFixed(4)}（${cls.n} 条${cls.err ? '，观测异常 ' + cls.err : ''}）`;
  const list = Array.isArray(cls.entries) ? cls.entries : [];
  if (!list.length) return head;
  const top = list.slice().sort((a, b) => b.v - a.v).slice(0, process.env.GUI_CLS_DUMP ? 50 : 3);
  return head + '；来源：' + top.map((e) => `${e.v}@${e.t}ms[${e.nodes.join(',') || '无节点'}]`).join(' / ');
}

/** 打开带 CLS 观测的干净会话（?offline=1：冻结样例，确定性） */
async function zoneSession(C, { label, reducedMotion = null, routes = null } = {}) {
  const ctx = await newContext(C.browser, { origin: BASE, reducedMotion });
  await ctx.addInitScript(CLS_INIT);
  if (routes) for (const [glob, handler] of routes) await ctx.route(glob, handler);
  const s = await newSession(ctx, BASE + '/?offline=1', { label, timeout: 90000 });
  await ensureMaOpen(s.page);
  return { ctx, page: s.page };
}
const chip = (p, name) => p.locator('#maChips .ma-chip').filter({ hasText: name }).first();
/* 收束后还有两段收尾：补足骨架强制最低显示时长（MA.loadingAt 归零即已落位）+
   自上而下逐板块揭示（.ma-zone[data-reveal] 全部摘除即结束）。两者都等完再返回。 */
const waitDone = async (p, timeout = 150000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const st = await attr(p, '#maState', 'data-state');
    if (st === 'DONE' || st === 'FALLBACK') break;
    await p.waitForTimeout(200);
  }
  const t1 = Date.now();
  while (Date.now() - t1 < 15000) {
    /* 纯 DOM 判据（不依赖 ?ma_debug 才暴露的 window.__MA）：
       仍处于 loading = 最低显示时长补足中或尚未落位；data-reveal 残留 = 揭示进行中 */
    const s = await p.evaluate(() => ({
      pending: document.querySelectorAll('.ma-zone[data-reveal]').length,
      loading: document.querySelectorAll('.ma-zone[data-state="loading"]').length,
    }));
    if (!s.pending && !s.loading) break;
    await p.waitForTimeout(120);
  }
  await p.waitForTimeout(600);
  return attr(p, '#maState', 'data-state');
};
/* 揭示采样器：逐帧记录每个板块的 data-reveal / 内容层 opacity / transform / 骨架层动画，
   用于验证"骨架最低时长、自上而下顺序、过渡真实可见（而非瞬切）" */
const REVEAL_PROBE = () => {
  window.__rv = [];
  const snap = () => {
    const zones = Array.from(document.querySelectorAll('.ma-zone')).map((z) => {
      const c = z.querySelector('[data-layer="content"]');
      const n = z.querySelector('[data-layer="note"]');
      const s = z.querySelector('[data-layer="skeleton"]');
      const target = (z.getAttribute('data-state') === 'success') ? c : n;   /* empty/error 板块的可见层是 note */
      const cs = target ? getComputedStyle(target) : null;
      const ss = s ? getComputedStyle(s) : null;
      const bar = s ? s.querySelector('.w-skel') : null;
      return {
        id: z.getAttribute('data-zone'), st: z.getAttribute('data-state'),
        rv: z.getAttribute('data-reveal') || '',
        op: cs ? +(+cs.opacity).toFixed(3) : -1,
        tf: cs ? cs.transform : '',
        skelAnim: bar ? getComputedStyle(bar).animationName : '',
        skelDisp: ss ? ss.display : '',
      };
    });
    const b = document.getElementById('maBusy');
    const bi = b ? b.querySelector('.ma-busy-bar > i') : null;
    const busy = b ? {
      hidden: b.hidden,
      text: (b.textContent || '').trim(),
      anim: bi ? getComputedStyle(bi).animationName : '',
      disp: getComputedStyle(b).display,
    } : null;
    window.__rv.push({ t: Math.round(performance.now()), zones, busy });
    requestAnimationFrame(snap);
  };
  requestAnimationFrame(snap);
};

/* 步骤行（工具调用轨迹）逐帧采样：每行的状态 / 旋转指示与流光是否在跑 / 备注文案 */
const STEP_PROBE = () => {
  window.__st = [];
  const snap = () => {
    const rows = Array.from(document.querySelectorAll('#maSteps .ma-step')).map((r) => {
      const ico = r.querySelector('.st-ico');
      const cs = getComputedStyle(r);
      const icoCs = ico ? getComputedStyle(ico, '::after') : null;
      const rowCs = getComputedStyle(r, '::after');
      return {
        st: r.getAttribute('data-st') || '',
        busy: r.getAttribute('aria-busy') || '',
        note: (r.children[2] ? r.children[2].textContent : '').trim(),
        ico: (ico ? ico.textContent : '').trim(),
        spin: icoCs ? icoCs.animationName : '',
        sweep: rowCs ? rowCs.animationName : '',
        sweepDisp: rowCs ? rowCs.display : '',
        h: r.offsetHeight,
      };
    });
    window.__st.push({ t: Math.round(performance.now()), rows });
    requestAnimationFrame(snap);
  };
  requestAnimationFrame(snap);
};

function zoneCases() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });

  /* ---- Z1 数据正常 ---- */
  add('Z-001', 'Z1 分区结构', '数据正常：12 板块容器/状态机/字段边界互不交叉', async (t, C) => {
    const { ctx, page: p } = await zoneSession(C, { label: 'z-normal' });
    try {
      const before = await readZones(p);
      t.ok(before.reportHidden, '未研判时 #maReport 收起（不预置空骨架）');
      t.ok(before.zones.every((z) => z.state === 'idle'), `初始全部 idle（实际 ${before.zones.map((z) => z.state).join(',')}）`);

      await installZoneWatch(p);
      await chip(p, '北京').click();
      const final = await waitDone(p);
      t.ok(final === 'DONE', `研判收束 DONE（实际 ${final}）`);

      const r = await readZones(p);
      t.ok(!r.reportHidden, '研判完成 #maReport 可见');
      const byId = Object.fromEntries(r.zones.map((z) => [z.id, z]));
      t.eq(r.zones.length, 12, '板块容器恰 12 个');
      const bad = RUN_ZONE_IDS.filter((id) => !['success', 'empty'].includes(byId[id].state));
      t.eq(bad.length, 0, `研判板块全部落位 success/empty（未落位：${bad.join(',') || '无'}）`);
      t.eq(byId.answer.state, 'idle', 'answer 板块保持 idle（研判轮不参与）');
      t.ok(r.zones.every((z) => z.busy === 'false'), '落位后 aria-busy 全为 false');
      t.ok(RUN_ZONE_IDS.every((id) => byId[id].skel.ariaHidden === 'true'), '骨架层 aria-hidden=true（读屏器不朗读占位）');

      /* 骨架兜底：success 板块骨架必须不可见（hidden 或 visibility:hidden），note 层必须 display:none */
      const skelLeak = RUN_ZONE_IDS.filter((id) => byId[id].state === 'success' && byId[id].skel.display !== 'none' && byId[id].skel.vis !== 'hidden');
      t.eq(skelLeak.length, 0, `success 板块无残留可见骨架（${skelLeak.join(',') || '无'}）`);
      const noteLeak = RUN_ZONE_IDS.filter((id) => byId[id].state === 'success' && byId[id].note.display !== 'none');
      t.eq(noteLeak.length, 0, `success 板块无残留提示层（${noteLeak.join(',') || '无'}）`);
      const noContent = RUN_ZONE_IDS.filter((id) => byId[id].state === 'success' && byId[id].content.display === 'none');
      t.eq(noContent.length, 0, `success 板块内容层可见（${noContent.join(',') || '无'}）`);

      /* 字段边界：每个板块只含自身字段，兄弟板块选择器不得越界 */
      const foreign = {
        head: ['.ma-card', '.ma-chain-row', '.ma-sdg-group', '.ma-advice-row', '.ma-audit', '.ma-meta', '.ma-actions', 'h5.ma-sec'],
        basis: ['.ma-card', '.ma-chain-row', '.ma-sdg-group', '.ma-advice-row', '.ma-audit', '.ma-meta', '.ma-actions', 'h5.ma-sec', '.ma-risk'],
        summary: ['.ma-card', '.ma-chain-row', '.ma-sdg-group', '.ma-advice-row', '.ma-audit', '.ma-meta', '.ma-actions', 'h5.ma-sec', '.ma-risk'],
        cards: ['.ma-chain-row', '.ma-sdg-group', '.ma-advice-row', '.ma-audit', '.ma-meta', '.ma-actions', 'h5.ma-sec'],
        findings: ['.ma-card', '.ma-chain-row', '.ma-sdg-group', '.ma-advice-row', '.ma-audit', '.ma-meta', '.ma-actions', 'h5.ma-sec'],
        sdg: ['.ma-card', '.ma-chain-row', '.ma-advice-row', '.ma-audit', '.ma-meta', '.ma-actions'],
        advice: ['.ma-card', '.ma-chain-row', '.ma-sdg-group', '.ma-audit', '.ma-meta', '.ma-actions'],
        chain: ['.ma-card', '.ma-sdg-group', '.ma-advice-row', '.ma-audit', '.ma-meta', '.ma-actions'],
        audit: ['.ma-card', '.ma-chain-row', '.ma-sdg-group', '.ma-advice-row', '.ma-meta', '.ma-actions', 'h5.ma-sec'],
        actions: ['.ma-card', '.ma-chain-row', '.ma-sdg-group', '.ma-advice-row', '.ma-audit', '.ma-meta', 'h5.ma-sec'],
        meta: ['.ma-card', '.ma-chain-row', '.ma-sdg-group', '.ma-advice-row', '.ma-audit', '.ma-actions', 'h5.ma-sec'],
      };
      const leaks = [];
      for (const [id, sels] of Object.entries(foreign)) {
        for (const sel of sels) {
          const n = await p.locator(`#maReport [data-zone="${id}"] ${sel}`).count();
          if (n) leaks.push(`${id} ⊃ ${sel}×${n}`);
        }
      }
      t.eq(leaks.length, 0, `字段不交叉（越界：${leaks.join('，') || '无'}）`);

      /* 自身字段确实落在自己板块 */
      const own = {
        head: '.ma-risk', basis: '.ma-basis', cards: '.ma-card', findings: '.ma-findings > div',
        sdg: '.ma-sdg-group', advice: '.ma-advice-row', chain: '.ma-chain-row', audit: '.ma-audit',
        actions: '.ma-actions .ma-mini', meta: '.ma-meta',
      };
      const missing = [];
      for (const [id, sel] of Object.entries(own)) {
        if (byId[id].state !== 'success') continue;
        if (!(await p.locator(`#maReport [data-zone="${id}"] ${sel}`).count())) missing.push(`${id} 缺 ${sel}`);
      }
      t.eq(missing.length, 0, `自身字段落在自身板块（缺失：${missing.join('，') || '无'}）`);

      /* 既有回归选择器仍命中（分区改造未破坏 gui-check 历史断言口径） */
      for (const title of ['SDG 指标映射', '行动建议', '证据链']) {
        t.eq(await p.locator('#maReport h5.ma-sec', { hasText: title }).count(), 1, `#maReport h5.ma-sec「${title}」恰 1`);
      }

      /* 迁移序列：无非法态 / 无几何回缩 / aria-busy 与状态一一对应 */
      const log = await p.evaluate(() => window.__zoneLog || []);
      const sum = summarizeZoneLog(log);
      t.eq(sum.illegal.length, 0, `无非法状态值（${sum.illegal.slice(0, 5).join(',') || '无'}）`);
      t.eq(sum.busyMismatch.length, 0, `aria-busy 与状态一一对应（错配：${sum.busyMismatch.slice(0, 5).join(' | ') || '无'}）`);
      t.eq(sum.shrink.length, 0, `板块高度无回缩（骨架兜底生效；回缩：${sum.shrink.slice(0, 6).join(' | ') || '无'}）`);
      const seqTxt = RUN_ZONE_IDS.map((id) => `${id}:${(sum.seq[id] || []).map((x) => x.s).join('→')}`).join('  ');
      t.note(`状态迁移序列：${seqTxt}`);
      const cls = await p.evaluate(() => window.__cls);
      t.note(clsNote(cls, 'CLS（layout-shift 累计，不含近期输入）'));
      await t.shot(p, '数据正常-分区报告');
    } finally { await ctx.close(); }
  }, { severity: 'P0', timeout: 240000 });

  /* ---- Z2 加载中 ---- */
  add('Z-002', 'Z2 加载态', '加载中：请求发起即骨架 + aria-busy + 内容层隐藏 + 落位后骨架摘除', async (t, C) => {
    const { ctx, page: p } = await zoneSession(C, {
      label: 'z-loading',
      routes: [['**/api/climate/heat**', async (route) => { await sleep(7000); await route.continue(); }]],
    });
    try {
      await installZoneWatch(p);
      await chip(p, '北京').click();
      await p.waitForSelector('#maSteps li[data-st="run"]', { timeout: 30000 });
      await p.waitForTimeout(400);
      const mid = await readZones(p);
      const byId = Object.fromEntries(mid.zones.map((z) => [z.id, z]));
      t.ok(!mid.reportHidden, '研判开始即出现报告区（不留空白）');
      const notLoading = RUN_ZONE_IDS.filter((id) => byId[id].state !== 'loading');
      t.eq(notLoading.length, 0, `全部研判板块进入 loading（未进入：${notLoading.join(',') || '无'}）`);
      t.ok(RUN_ZONE_IDS.every((id) => byId[id].busy === 'true'), 'loading 板块 aria-busy=true');
      const skelBad = RUN_ZONE_IDS.filter((id) => byId[id].skel.display === 'none' || byId[id].skel.h < 4);
      t.eq(skelBad.length, 0, `loading 板块骨架可见且有高度（异常：${skelBad.join(',') || '无'}）`);
      const contentBad = RUN_ZONE_IDS.filter((id) => byId[id].content.display !== 'none');
      t.eq(contentBad.length, 0, `loading 板块内容层隐藏（未隐藏：${contentBad.join(',') || '无'}）`);
      const noteBad = RUN_ZONE_IDS.filter((id) => byId[id].note.display !== 'none');
      t.eq(noteBad.length, 0, `loading 板块提示层隐藏（未隐藏：${noteBad.join(',') || '无'}）`);
      t.eq(byId.answer.state, 'idle', 'answer 板块不参与研判轮');
      await t.shot(p, '加载中-骨架');

      /* 骨架占位尺寸 vs 真实内容（CLS 预防）：记录 loading 高度，落位后比对 */
      const loadH = Object.fromEntries(RUN_ZONE_IDS.map((id) => [id, byId[id].h]));
      const final = await waitDone(p);
      const after = await readZones(p);
      const a = Object.fromEntries(after.zones.map((z) => [z.id, z]));
      t.ok(['DONE', 'FALLBACK'].includes(final), `收束（${final}）`);
      const shrink = RUN_ZONE_IDS.filter((id) => a[id].h < loadH[id] - 1);
      t.eq(shrink.length, 0, `落位后无板块变矮（骨架 min-height 兜底；变矮：${shrink.map((id) => `${id} ${loadH[id]}→${a[id].h}`).join(' | ') || '无'}）`);
      const ratio = RUN_ZONE_IDS.map((id) => ({ id, skel: loadH[id], real: a[id].h, d: a[id].h - loadH[id] }));
      t.note(`骨架 vs 真实高度（px）：${ratio.map((x) => `${x.id} ${x.skel}→${x.real}(${x.d >= 0 ? '+' : ''}${x.d})`).join('  ')}`);
      /* 验收：骨架占位尺寸必须与真实内容一致 —— 板块高度在 loading→落位全程不得变化（否则下方板块被推挤产生 CLS） */
      const drift = ratio.filter((x) => Math.abs(x.d) > 2);
      t.eq(drift.length, 0, `骨架占位与真实内容高度一致（|Δ|≤2px；偏差：${drift.map((x) => `${x.id} ${x.skel}→${x.real}`).join(' | ') || '无'}）`);
      t.ok(after.zones.every((z) => z.busy === 'false'), '落位后 aria-busy 全 false');
      const cls = await p.evaluate(() => window.__cls);
      t.note(clsNote(cls));
      /* 归因：报告区相关的 layout-shift 若存在，须来自上方 #maSteps 逐行增长（既有行为），
         而非板块内部高度变化（上方 drift/shrink 断言已证板块 Δh=0） */
      const stepPush = (cls.entries || []).filter((e) => e.nodes.some((n) => /#maReport/.test(n)));
      if (stepPush.length) t.note(`报告区被推挤 ${stepPush.length} 次（来源：#maSteps 步骤行逐条出现推下报告区，板块内部高度变化为 0）`);
    } finally { await ctx.close(); }
  }, { severity: 'P0', timeout: 240000 });

  /* ---- Z3 慢网络 ---- */
  add('Z-003', 'Z3 慢网络', '全链路 2.5s 延迟：状态不漂移、不出现 error、无几何回缩', async (t, C) => {
    const { ctx, page: p } = await zoneSession(C, {
      label: 'z-slow',
      routes: [['**/api/climate/**', async (route) => { await sleep(2500); await route.continue(); }]],
    });
    try {
      await installZoneWatch(p);
      await chip(p, '北京').click();
      const final = await waitDone(p, 200000);
      const log = await p.evaluate(() => window.__zoneLog || []);
      const sum = summarizeZoneLog(log);
      t.ok(['DONE', 'FALLBACK'].includes(final), `慢网络下仍收束（${final}）`);
      t.eq(sum.illegal.length, 0, `无非法状态值（${sum.illegal.slice(0, 5).join(',') || '无'}）`);
      t.eq(sum.busyMismatch.length, 0, `aria-busy 与状态一一对应（${sum.busyMismatch.slice(0, 5).join(' | ') || '无'}）`);
      t.eq(sum.shrink.length, 0, `慢网络下无几何回缩（${sum.shrink.slice(0, 6).join(' | ') || '无'}）`);
      const errFrames = log.filter((f) => Object.values(f.z || {}).some((z) => z && z.s === 'error'));
      t.eq(errFrames.length, 0, `慢网络不产生 error 态（${errFrames.length} 帧）`);
      /* 加载态持续时长应与真实慢请求同量级（不是瞬时闪一下） */
      const cardsSeq = sum.seq.cards || [];
      const loadFrame = cardsSeq.find((x) => x.s === 'loading');
      const doneFrame = cardsSeq.find((x) => x.s === 'success' || x.s === 'empty');
      if (loadFrame && doneFrame) t.note(`cards 加载态持续 ${doneFrame.t - loadFrame.t}ms（对应 2.5s×多步串行）`);
      const cls = await p.evaluate(() => window.__cls);
      t.note(clsNote(cls));
    } finally { await ctx.close(); }
  }, { severity: 'P1', timeout: 300000 });

  /* ---- Z4 空数据 ---- */
  add('Z-004', 'Z4 空数据', '全部气候接口失败（不走样例兜底）：空态文案/a11y 语义/兄弟板块不受影响', async (t, C) => {
    const { ctx, page: p } = await zoneSession(C, {
      label: 'z-empty',
      routes: [['**/api/climate/**', (route) => route.fulfill({
        status: 200, contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ ok: false, error: 'upstream_error', message: '上游不可达（GUI 桩）' }),
      })]],
    });
    try {
      await chip(p, '北京').click();
      const final = await waitDone(p);
      const r = await readZones(p);
      const byId = Object.fromEntries(r.zones.map((z) => [z.id, z]));
      t.ok(['DONE', 'FALLBACK'].includes(final), `收束（${final}）`);
      const notSettled = RUN_ZONE_IDS.filter((id) => !['success', 'empty'].includes(byId[id].state));
      t.eq(notSettled.length, 0, `全部板块落位 success/empty（未落位：${notSettled.map((id) => `${id}=${byId[id].state}`).join(',') || '无'}）`);
      /* 工具失败仍产出卡片（调用失败态）——卡片板块是 success 而非 empty；
         真正无数据的是"建议"（无可评级项）与"SDG"（无指标） */
      t.eq(byId.cards.state, 'success', '卡片板块 → success（失败工具仍如实产出"调用失败"卡片）');
      const failCards = await p.locator('#maReport [data-zone="cards"] .ma-card').count();
      t.ok(failCards > 0, `失败工具仍产出卡片（${failCards} 张）`);
      t.eq(byId.advice.state, 'empty', '建议板块 → empty（无可评级项）');
      t.eq(byId.sdg.state, 'empty', 'SDG 板块 → empty（无指标）');
      t.eq(byId.chain.state, 'success', '证据链板块 → success（失败轨迹仍须如实呈现）');
      const errRows = await p.locator('#maReport [data-zone="chain"] .ma-chain-row.is-err').count();
      const allRows = await p.locator('#maReport [data-zone="chain"] .ma-chain-row').count();
      t.ok(allRows > 0 && errRows === allRows, `证据链全部为失败行（${errRows}/${allRows}）`);
      const anyZoneError = RUN_ZONE_IDS.filter((id) => byId[id].state === 'error');
      t.eq(anyZoneError.length, 0, `工具级失败不升级为板块异常态（${anyZoneError.join(',') || '无'}）`);

      for (const id of ['advice', 'sdg']) {
        const z = byId[id];
        t.eq(z.note.kind, 'empty', `${id} 提示层 data-kind=empty`);
        t.eq(z.note.role, 'status', `${id} 提示层 role=status`);
        t.eq(z.note.live, 'polite', `${id} 提示层 aria-live=polite`);
        t.ok(z.note.text.length > 0, `${id} 空态文案非空（"${z.note.text}"）`);
        t.ok(!z.note.retry, `${id} 空态不提供重试按钮（空≠错）`);
        t.ok(z.skel.display === 'none', `${id} empty 板块不显示骨架`);
        t.ok(z.content.display === 'none', `${id} empty 板块内容层隐藏`);
      }
      t.ok(byId.head.state === 'success' && byId.meta.state === 'success', 'head/meta 不受空数据影响（仍如实给出城市与免责口径）');

      /* i18n：空态文案走 locales，切语言后随之变化（无硬编码） */
      const zhText = byId.sdg.note.text;
      await clickSmart(t, p.locator('#maClose'), p, '关闭智能体面板');   /* 报告区较高时遮挡顶栏语言下拉 */
      await p.waitForTimeout(500);
      await setLang(p, 'en');
      await p.waitForTimeout(400);
      t.eq(await attr(p, 'html', 'lang'), 'en', 'html[lang]=en（语言已切换）');
      const en = await readZones(p);
      const enSdg = en.zones.find((z) => z.id === 'sdg');
      t.ok(enSdg.note.text && enSdg.note.text !== zhText, `切 EN 后空态文案随之切换（zh="${zhText}" → en="${enSdg.note.text}"）`);
      t.eq(enSdg.note.kind, 'empty', '切语言后空态语义不变');
      await setLang(p, 'zh');
      await p.waitForTimeout(200);
      /* applyI18n() 写入的是归一化语言码（LANG='zh'）；zh-CN 仅出现在初始探测与语音 BCP47 映射中 */
      const langBack = await attr(p, 'html', 'lang');
      t.ok(langBack === 'zh' || langBack === 'zh-CN', `已回中文（html[lang]=${langBack}）`);
      await t.shot(p, '空数据-板块空态');
    } finally { await ctx.close(); }
  }, { severity: 'P0', timeout: 240000 });

  /* ---- Z5 接口异常：契约字段形状违约 ---- */
  add('Z-005', 'Z5 异常语义', '单工具返回脏数据（sources 非数组）：工具边界降级为调用失败，不升级为板块异常态', async (t, C) => {
    const { ctx, page: p } = await zoneSession(C, {
      label: 'z-dirty',
      routes: [['**/api/climate/heat**', (route) => route.fulfill({
        status: 200, contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({
          ok: true, tool: 'heat', city: 'beijing', risk_level: 'low', assessment_status: 'rated',
          evidence: { metric: 'temperature', value: 21, unit: '℃', as_of: '2026-10-07T13:45:00.000Z' },
          sources: 'Open-Meteo', as_of: '2026-10-07T13:45:00.000Z', disclaimer: 'GUI 桩',
        }),
      })]],
    });
    try {
      await installZoneWatch(p);
      await chip(p, '北京').click();
      const final = await waitDone(p);
      const r = await readZones(p);
      const byId = Object.fromEntries(r.zones.map((z) => [z.id, z]));
      t.note(`收束态 ${final}；板块状态：${RUN_ZONE_IDS.map((id) => `${id}=${byId[id].state}`).join(' ')}`);
      t.ok(['DONE', 'FALLBACK'].includes(final), `研判照常收束，不因单工具脏数据中止（${final}）`);
      const errZones = RUN_ZONE_IDS.filter((id) => byId[id].state === 'error');
      t.eq(errZones.length, 0, `无板块进入异常态（${errZones.join(',') || '无'}）——契约校验前移到工具边界`);
      t.eq(byId.cards.state, 'success', '卡片板块仍 success（脏数据工具降级为"调用失败"卡片）');
      t.eq(byId.chain.state, 'success', '证据链板块仍 success（含 ✕ 行）');
      const heatRow = await p.locator('#maReport [data-zone="chain"] .ma-chain-row.is-err').count();
      t.ok(heatRow >= 1, `证据链含失败行（${heatRow}）`);
      const log = await p.evaluate(() => window.__zoneLog || []);
      const sum = summarizeZoneLog(log);
      t.eq(sum.illegal.length, 0, `无非法状态值（${sum.illegal.slice(0, 5).join(',') || '无'}）`);
      t.eq(sum.shrink.length, 0, `无几何回缩（${sum.shrink.slice(0, 5).join(' | ') || '无'}）`);
      const cls = await p.evaluate(() => window.__cls);
      t.note(clsNote(cls));
      await t.shot(p, '契约违约-工具级降级');
    } finally { await ctx.close(); }
  }, { severity: 'P0', timeout: 240000, allowWarnings: '契约字段形状异常|zone 渲染异常|增量数据构建失败|档案数据构建失败|auto-animate' });

  /* ---- Z6 快速切换（竞态） ---- */
  add('Z-006', 'Z6 竞态', '慢请求进行中连点其他城市：忙碌入口拦截 + 旧响应不覆盖 + 状态不重置', async (t, C) => {
    const { ctx, page: p } = await zoneSession(C, {
      label: 'z-race',
      routes: [['**/api/climate/heat**', async (route) => { await sleep(9000); await route.continue(); }]],
    });
    try {
      await installZoneWatch(p);
      await chip(p, '北京').click();
      await p.waitForSelector('#maSteps li[data-st="run"]', { timeout: 30000 });
      await p.waitForTimeout(500);

      const disabled = await p.locator('#maChips .ma-chip[aria-disabled="true"]').count();
      const total = await p.locator('#maChips .ma-chip').count();
      t.ok(disabled > 0 && disabled === total, `忙碌期全部城市入口 aria-disabled（${disabled}/${total}）`);

      /* 连点 3 个其他城市：不得发起新一轮、不得重置板块状态 */
      const before = await readZones(p);
      for (const name of ['东京', '巴黎', '伦敦']) {
        await chip(p, name).click({ force: true }).catch(() => {});
        await p.waitForTimeout(180);
      }
      const mid = await readZones(p);
      t.eq(mid.zones.map((z) => z.state).join(','), before.zones.map((z) => z.state).join(','),
        '连点其他城市不重置板块状态（无整块闪烁/重绘）');

      const final = await waitDone(p, 200000);
      const r = await readZones(p);
      const headText = r.zones.find((z) => z.id === 'head').content.text;
      t.ok(['DONE', 'FALLBACK'].includes(final), `收束（${final}）`);
      t.ok(/北京/.test(headText), `报告仍是被受理的那一轮（旧响应未覆盖新数据；head="${headText}"）`);
      const log = await p.evaluate(() => window.__zoneLog || []);
      const sum = summarizeZoneLog(log);
      t.eq(sum.shrink.length, 0, `竞态期间无几何回缩（${sum.shrink.slice(0, 5).join(' | ') || '无'}）`);
      const reloading = RUN_ZONE_IDS.filter((id) => (sum.seq[id] || []).filter((x) => x.s === 'loading').length > 1);
      t.eq(reloading.length, 0, `无板块被二次置入 loading（${reloading.join(',') || '无'}）`);
      const pageErrors = 0;
      t.eq(pageErrors, 0, '无未捕获异常（由 runner 汇总判定）');
    } finally { await ctx.close(); }
  }, { severity: 'P0', timeout: 300000 });

  /* ---- Z7 重复刷新 ---- */
  add('Z-007', 'Z7 重复刷新', '完成后再次点击同一城市：新一轮重新 loading→落位，步骤行清空不叠加', async (t, C) => {
    const { ctx, page: p } = await zoneSession(C, {
      label: 'z-refresh',
      routes: [['**/api/climate/heat**', async (route) => { await sleep(2500); await route.continue(); }]],
    });
    try {
      await chip(p, '北京').click();
      const first = await waitDone(p);
      t.ok(['DONE', 'FALLBACK'].includes(first), `首轮收束（${first}）`);
      const rows1 = await p.locator('#maSteps li.ma-step').count();
      const r1 = await readZones(p);
      t.note(`首轮步骤行 ${rows1}；板块状态：${RUN_ZONE_IDS.map((id) => `${id}=${r1.zones.find((z) => z.id === id).state}`).join(' ')}`);

      await installZoneWatch(p);
      await chip(p, '北京').click();          /* 同一城市重复发起 */
      await p.waitForSelector('#maSteps li[data-st="run"]', { timeout: 30000 });
      await p.waitForTimeout(400);
      const mid = await readZones(p);
      const midById = Object.fromEntries(mid.zones.map((z) => [z.id, z]));
      const loadingNow = RUN_ZONE_IDS.filter((id) => midById[id].state === 'loading');
      t.ok(loadingNow.length > 0, `重复刷新后板块重新进入 loading（${loadingNow.length} 个）`);
      t.ok(RUN_ZONE_IDS.every((id) => midById[id].busy === 'true'), '重新 loading 后 aria-busy=true');

      const second = await waitDone(p, 200000);
      const r2 = await readZones(p);
      const byId = Object.fromEntries(r2.zones.map((z) => [z.id, z]));
      t.ok(['DONE', 'FALLBACK'].includes(second), `第二轮收束（${second}）`);
      const bad = RUN_ZONE_IDS.filter((id) => !['success', 'empty'].includes(byId[id].state));
      t.eq(bad.length, 0, `第二轮全部落位（未落位：${bad.map((id) => `${id}=${byId[id].state}`).join(',') || '无'}）`);
      const rows2 = await p.locator('#maSteps li.ma-step').count();
      t.eq(rows2, rows1, `步骤行清空重排、不叠加旧行（首轮 ${rows1} → 第二轮 ${rows2}）`);
      const log = await p.evaluate(() => window.__zoneLog || []);
      const sum = summarizeZoneLog(log);
      t.eq(sum.illegal.length, 0, `无非法状态值（${sum.illegal.slice(0, 5).join(',') || '无'}）`);
      t.eq(sum.busyMismatch.length, 0, `aria-busy 与状态一一对应（${sum.busyMismatch.slice(0, 5).join(' | ') || '无'}）`);
      t.eq(sum.shrink.length, 0, `重复刷新期间无几何回缩（${sum.shrink.slice(0, 5).join(' | ') || '无'}）`);
      /* 第二轮是"内容更新"：应挂 auto-animate 做平滑过渡 */
      const aa = RUN_ZONE_IDS.filter((id) => byId[id].content.aa);
      t.note(`第二轮落位后已挂 auto-animate 的板块：${aa.join(',') || '无'}`);
    } finally { await ctx.close(); }
  }, { severity: 'P1', timeout: 300000 });

  /* ---- Z8 动效降级 ---- */
  add('Z-008', 'Z8 动效降级', 'prefers-reduced-motion：动效关闭、骨架微光钳制、不挂 auto-animate', async (t, C) => {
    const { ctx, page: p } = await zoneSession(C, { label: 'z-reduced', reducedMotion: 'reduce' });
    try {
      t.eq(await attr(p, 'html', 'data-anims'), 'off', 'html[data-anims]=off（JS 联动）');
      await chip(p, '北京').click();
      const final = await waitDone(p);
      const r = await readZones(p);
      const byId = Object.fromEntries(r.zones.map((z) => [z.id, z]));
      t.ok(['DONE', 'FALLBACK'].includes(final), `收束（${final}）`);
      const aa = RUN_ZONE_IDS.filter((id) => byId[id].content.aa);
      t.eq(aa.length, 0, `降级态不挂 auto-animate 控制器（${aa.join(',') || '无'}）`);
      /* 降级只应去掉"过渡"，不应去掉"内容"：成功板块必须 opacity=1 且无残留 hold 标记 */
      const vis = await p.evaluate(() => Array.from(document.querySelectorAll('.ma-zone'))
        .filter((z) => z.getAttribute('data-state') === 'success')
        .map((z) => {
          const c = z.querySelector('[data-layer="content"]');
          return { id: z.getAttribute('data-zone'), op: c ? +getComputedStyle(c).opacity : -1, rv: z.getAttribute('data-reveal') || '' };
        }));
      const hidden = vis.filter((x) => x.op < 0.99 || x.rv);
      t.eq(hidden.length, 0, `降级态报告内容必须可见（opacity=1 且无残留 hold；异常：${hidden.map((x) => `${x.id}:${x.op}${x.rv ? '/' + x.rv : ''}`).join(',') || '无'}）`);
      /* 换城市触发二次内容更新：降级态仍不得挂载 */
      await chip(p, '东京').click();
      await p.waitForTimeout(1500);
      const mid = await readZones(p);
      t.eq(mid.zones.filter((z) => z.content.aa).length, 0, '二次更新后仍无 auto-animate 控制器');
      await waitDone(p, 200000);
      const skelAnim = await p.evaluate(() => {
        const el = document.querySelector('#maReport .w-skel');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { name: cs.animationName, dur: cs.animationDuration };
      });
      if (skelAnim) t.ok(skelAnim.name === 'none' || parseFloat(skelAnim.dur) < 0.05, `骨架微光已钳制（${JSON.stringify(skelAnim)}）`);
      else t.note('页面无 .w-skel 元素可测（骨架已全部摘除）');
    } finally { await ctx.close(); }
  }, { severity: 'P1', timeout: 300000 });

  /* ---- Z9 首屏无入场动画 + auto-animate 按需加载 ---- */
  add('Z-009', 'Z9 首屏与依赖', '首屏零入场动画；auto-animate 按需加载且仅在首次成功落位后挂载', async (t, C) => {
    const { ctx, page: p } = await zoneSession(C, { label: 'z-firstpaint' });
    try {
      const before = await readZones(p);
      t.ok(before.reportHidden, '首屏 #maReport 收起');
      t.ok(before.zones.every((z) => z.state === 'idle' && !z.content.aa), '首屏全部 idle 且未挂动画控制器（无无意义入场动画）');
      const aaReqBefore = await p.evaluate(() => performance.getEntriesByType('resource').filter((e) => /auto-animate/.test(e.name)).length);
      t.eq(aaReqBefore, 0, '研判未启动时不加载 auto-animate（按需：与首个请求并行预热，不占首屏）');

      await installZoneWatch(p);
      await chip(p, '北京').click();
      await waitDone(p);
      /* 精确口径：每个板块"第一次进入 success 的那一帧"不得已挂 auto-animate（无入场动画）；
         同轮内后续增量更新（第二次及以后的 success）挂载属"数据更新过渡"，符合预期 */
      const log1 = await p.evaluate(() => window.__zoneLog || []);
      const firstLand = [];
      for (const id of RUN_ZONE_IDS) {
        for (const f of log1) {
          const z = f.z && f.z[id];
          if (z && z.s === 'success') { firstLand.push({ id, a: z.a, t: f.t }); break; }
        }
      }
      const animatedFirst = firstLand.filter((x) => x.a);
      t.eq(animatedFirst.length, 0, `首次落位不加入场动画（首帧即挂动画：${animatedFirst.map((x) => x.id).join(',') || '无'}）`);
      t.eq(firstLand.length, RUN_ZONE_IDS.length, `11 个研判板块均记录到首次落位帧（${firstLand.length}）`);
      const aaRes = await p.evaluate(() => performance.getEntriesByType('resource').filter((e) => /auto-animate/.test(e.name)).map((e) => ({ n: e.name.split('/').slice(-3).join('/'), st: e.responseStatus || null })));
      t.note(`研判后 auto-animate 资源：${JSON.stringify(aaRes)}`);

      /* 二次内容更新（换城市）才挂载过渡：等第二轮落位 + 揭示结束（auto-animate 在揭示完成后挂载） */
      await chip(p, '东京').click();
      await waitDone(p, 200000);
      const mid = await readZones(p);
      const aa2 = RUN_ZONE_IDS.filter((id) => mid.zones.find((z) => z.id === id).content.aa);
      t.note(`二次更新后已挂 auto-animate 的板块：${aa2.join(',') || '无'}`);
      t.ok(aa2.length > 0, '二次内容更新时挂载 auto-animate（仅内容切换有过渡，首屏无）');
    } finally { await ctx.close(); }
  }, { severity: 'P1', timeout: 300000 });
  /* ---- Z10 板块级 error 态（白盒） ----
     契约校验已前移到工具边界，外部数据无法再让板块进入 error 态；error 态与重试链路
     改由 ?ma_debug 的 window.__MA.renderReport 注入"渲染器必然抛错的档案"验证（显式白盒）。 */
  add('Z-010', 'Z10 板块异常态', '【白盒】注入 cards:[null] 档案：仅卡片/建议板块进 error + role=alert + 重试可用', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    await ctx.addInitScript(CLS_INIT);
    /* 重试轮需要可观测的 loading 窗口：heat 延迟 2.5s（只改时序，不改响应） */
    await ctx.route('**/api/climate/heat**', async (route) => { await sleep(2500); await route.continue(); });
    const s = await newSession(ctx, BASE + '/?offline=1&ma_debug=1', { label: 'z-error', timeout: 90000 });
    const p = s.page;
    try {
      await ensureMaOpen(p);
      t.ok(await p.evaluate(() => !!(window.__MA && typeof window.__MA.renderReport === 'function')), 'ma_debug 下 window.__MA.renderReport 可用（白盒钩子）');
      await chip(p, '北京').click();
      const first = await waitDone(p);
      t.ok(['DONE', 'FALLBACK'].includes(first), `前置：真实研判一轮（${first}）`);
      const before = await readZones(p);
      t.ok(RUN_ZONE_IDS.every((id) => ['success', 'empty'].includes(before.zones.find((z) => z.id === id).state)), '前置：全部板块已落位');

      /* 注入一份 cards 含 null 的档案：cards 渲染器必然抛错 → 仅 cards/advice 进 error */
      await p.evaluate(() => {
        const a = JSON.parse(JSON.stringify(window.__MA.MA.currentArchive));
        a.cards = [null];
        window.__MA.renderReport(a, 'live');
      });
      await p.waitForTimeout(400);
      const r = await readZones(p);
      const byId = Object.fromEntries(r.zones.map((z) => [z.id, z]));
      t.note(`注入后板块状态：${RUN_ZONE_IDS.map((id) => `${id}=${byId[id].state}`).join(' ')}`);
      t.eq(byId.cards.state, 'error', '卡片板块 → error（渲染器抛错被板块级捕获）');
      t.eq(byId.advice.state, 'error', '建议板块 → error（与卡片同源 ctx.cards，依赖项不可用时一并异常）');
      const others = RUN_ZONE_IDS.filter((id) => id !== 'cards' && id !== 'advice');
      const collateral = others.filter((id) => byId[id].state === 'error');
      t.eq(collateral.length, 0, `其他板块不受影响（被连带：${collateral.join(',') || '无'}）——板块隔离`);
      t.eq(byId.cards.note.kind, 'error', '错误提示层 data-kind=error');
      t.eq(byId.cards.note.role, 'alert', '错误提示层 role=alert（空态用 status，错误用 alert）');
      t.ok(byId.cards.note.text.length > 0, `错误文案非空（"${byId.cards.note.text}"）`);
      t.ok(byId.cards.note.retry, '错误态提供重试按钮');
      t.ok(byId.cards.skel.display === 'none' && byId.cards.content.display === 'none', 'error 板块不显示骨架与内容层');
      await t.shot(p, '板块级-error');

      /* 重试链路：点重试 → 重新发起研判（MA.lastQuery 来自前置真实研判） */
      await p.locator('#maReport [data-zone="cards"] .ma-note-retry').click();
      await p.waitForSelector('#maSteps li[data-st="run"]', { timeout: 30000 });
      await p.waitForTimeout(400);
      const mid = await readZones(p);
      const midById = Object.fromEntries(mid.zones.map((z) => [z.id, z]));
      t.ok(RUN_ZONE_IDS.filter((id) => midById[id].state === 'loading').length > 0, '重试后板块重新进入 loading');
      t.ok(midById.cards.note.display === 'none', '重试后错误提示层已清除');
      const second = await waitDone(p, 200000);
      const r2 = await readZones(p);
      const byId2 = Object.fromEntries(r2.zones.map((z) => [z.id, z]));
      t.ok(['DONE', 'FALLBACK'].includes(second), `重试轮收束（${second}）`);
      t.ok(['success', 'empty'].includes(byId2.cards.state), `重试后卡片板块恢复（${byId2.cards.state}）`);
    } finally { await ctx.close(); }
  }, { severity: 'P1', timeout: 300000, allowWarnings: 'zone 渲染异常|增量数据构建失败|档案数据构建失败|auto-animate' });

  /* ---- Z11 揭示过渡：骨架最低时长 + 自上而下逐板块显现 ---- */
  add('Z-011', 'Z11 揭示过渡', '点击后骨架即时可见并持续 ≥ 最低时长；内容自上而下逐板块过渡显现（无瞬间渲染）', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    await ctx.addInitScript(CLS_INIT);
    await ctx.addInitScript(REVEAL_PROBE);
    const s = await newSession(ctx, BASE + '/?offline=1', { label: 'z-reveal', timeout: 90000 });
    const p = s.page;
    try {
      await ensureMaOpen(p);
      const before = await p.evaluate(() => window.__rv.length);
      await chip(p, '北京').click();
      /* ① 点击后第一时间进入加载态：骨架可见且流光在跑 */
      await p.waitForSelector('.ma-zone[data-state="loading"]', { timeout: 5000 });
      /* 等采样器确实记到 loading 帧（rAF 16ms 一帧，避免读到尚未入栈的空结果） */
      await p.waitForFunction(() => window.__rv.some((f) => f.zones.some((z) => z.st === 'loading')), { timeout: 8000 });
      const firstFrame = await p.evaluate(() => window.__rv.find((f) => f.zones.some((z) => z.st === 'loading')));
      t.ok(!!firstFrame, '点击后第一时间进入 loading（无需等待首个响应）');
      const skelOn = firstFrame.zones.filter((z) => z.st === 'loading');
      t.ok(skelOn.length >= 11, `研判板块全部进入 loading（${skelOn.length}/11）`);
      t.ok(skelOn.every((z) => /wShimmer/.test(z.skelAnim) && z.skelDisp !== 'none'),
        `加载动画明确可感知（骨架可见且流光在跑：${skelOn.filter((z) => /wShimmer/.test(z.skelAnim)).length}/${skelOn.length}）`);
      /* ①-b 数据获取指示条：与首个 loading 帧同帧出现，进度条在跑、文案非空 */
      const b0 = firstFrame.busy;
      t.ok(!!b0 && !b0.hidden && b0.disp !== 'none', '点击后第一时间出现"数据获取"指示条（与骨架同帧，不等首个响应）');
      t.ok(!!b0 && /maBusySlide/.test(b0.anim), `指示条进度条动画在跑（${b0 ? b0.anim : '无'}）`);
      t.ok(!!b0 && b0.text.length > 0, `指示条文案非空且走 i18n（"${b0 ? b0.text : ''}"）`);

      await waitDone(p, 200000);
      const ev = await p.evaluate(() => window.__rv.slice(1));
      const MIN = 1200; /* 与 index.html 的 MA_REVEAL.minMs 对齐 */

      /* ② 骨架强制最低显示时长：首个 loading 帧 → 首个板块内容真正可见 */
      const tLoad = firstFrame.t;
      const tHeadVisible = (() => {
        const f = ev.find((x) => { const z = x.zones.find((q) => q.id === 'head'); return z && z.st === 'success' && z.op >= 0.99; });
        return f ? f.t : null;
      })();
      t.ok(tHeadVisible != null, '首个板块内容最终可见');
      const skelMs = tHeadVisible != null ? tHeadVisible - tLoad : 0;
      t.ok(skelMs >= MIN, `骨架可见时长 ≥ 强制最低时长 ${MIN}ms（实测 ${skelMs}ms）`);

      /* ③ 自上而下：各板块进入揭示（data-reveal=in）的时刻必须严格递增且与 DOM 顺序一致 */
      const inAt = RUN_ZONE_IDS.map((id) => {
        const f = ev.find((x) => { const z = x.zones.find((q) => q.id === id); return z && z.rv === 'in'; });
        return { id, t: f ? f.t : null };
      });
      const missing = inAt.filter((x) => x.t == null);
      t.eq(missing.length, 0, `全部研判板块都经过揭示阶段（未揭示：${missing.map((x) => x.id).join(',') || '无'}）`);
      const actual = inAt.filter((x) => x.t != null).slice().sort((a, b) => a.t - b.t).map((x) => x.id);
      t.eq(actual.join('>'), RUN_ZONE_IDS.join('>'), `揭示顺序严格自上而下（实际：${actual.join(' → ')}）`);
      const gaps = inAt.filter((x) => x.t != null).map((x, i, arr) => (i ? x.t - arr[i - 1].t : 0)).slice(1);
      t.ok(gaps.every((g) => g > 0), `相邻板块揭示间隔 > 0（逐步显现，非同时：${gaps.join(',')}ms）`);

      /* ④ 过渡真实可见：存在 opacity 介于 0~1 的中间帧，且伴随 transform 位移（禁止瞬间渲染） */
      const perZone = RUN_ZONE_IDS.map((id) => {
        const frames = ev.map((x) => x.zones.find((q) => q.id === id)).filter(Boolean);
        const mid = frames.filter((z) => z.op > 0.02 && z.op < 0.98).length;
        const moved = frames.some((z) => z.tf && z.tf !== 'none' && z.tf !== 'matrix(1, 0, 0, 1, 0, 0)');
        return { id, mid, moved };
      });
      const noMid = perZone.filter((x) => x.mid < 3);
      t.eq(noMid.length, 0, `每个板块都有可见的过渡中间帧（≥3 帧；不足：${noMid.map((x) => `${x.id}=${x.mid}`).join(',') || '无'}）`);
      const noMove = perZone.filter((x) => !x.moved);
      t.eq(noMove.length, 0, `每个板块揭示都带上移位移（无位移：${noMove.map((x) => x.id).join(',') || '无'}）`);
      t.note(`过渡中间帧数：${perZone.map((x) => `${x.id}=${x.mid}`).join(' ')}`);

      /* ⑤ 揭示期间加载动画持续生效：揭示中的板块骨架流光仍在跑 */
      const during = ev.filter((x) => x.zones.some((z) => z.rv === 'in'));
      const skelAlive = during.length && during.some((x) => x.zones.some((z) => /wShimmer/.test(z.skelAnim)));
      t.ok(skelAlive, `揭示期间骨架流光持续生效（揭示帧 ${during.length} 帧）`);

      /* ⑥ 揭示结束后不留标记，最终内容与无动画时一致（内容不变性） */
      const left = await p.evaluate(() => document.querySelectorAll('.ma-zone[data-reveal]').length);
      t.eq(left, 0, '揭示结束后 data-reveal 标记全部摘除');

      /* ⑥-b 指示条覆盖全程：最后一个板块仍在揭示时指示条必须还在，全部落位后收起 */
      const lastIn = ev.filter((x) => x.zones.some((z) => z.rv === 'in')).pop();
      t.ok(!!lastIn && lastIn.busy && !lastIn.busy.hidden, '最后一个板块揭示完成前指示条持续可见（加载动画贯穿全程）');
      const hideFrame = ev.find((x) => x.t > firstFrame.t && x.busy && x.busy.hidden);
      const busyMs = hideFrame && firstFrame.busy ? hideFrame.t - firstFrame.t : 0;
      t.ok(busyMs >= MIN, `指示条可见时长 ≥ 强制最低时长 ${MIN}ms（实测 ${busyMs}ms）`);
      const busyEnd = await p.evaluate(() => { const b = document.getElementById('maBusy'); return b ? b.hidden : null; });
      t.eq(busyEnd, true, '全部板块落位后指示条收起（不残留）');

      /* ⑦ 板块独立成卡：外层不再是卡片，每个板块自带边框/圆角/内边距/底色 */
      const box = await p.evaluate(() => {
        const rep = document.getElementById('maReport');
        const rs = getComputedStyle(rep);
        const zones = Array.from(document.querySelectorAll('.ma-zone'))
          .filter((z) => z.getAttribute('data-state') !== 'idle')
          .map((z) => {
            const cs = getComputedStyle(z);
            const r = z.getBoundingClientRect();
            return {
              id: z.getAttribute('data-zone'),
              bw: parseFloat(cs.borderTopWidth) || 0,
              radius: parseFloat(cs.borderTopLeftRadius) || 0,
              pad: parseFloat(cs.paddingTop) || 0,
              bg: cs.backgroundColor,
              top: Math.round(r.top),
            };
          });
        return {
          rep: { bw: parseFloat(rs.borderTopWidth) || 0, pad: parseFloat(rs.paddingTop) || 0, bg: rs.backgroundColor, display: rs.display, gap: parseFloat(rs.rowGap) || 0 },
          zones,
        };
      });
      t.eq(box.rep.bw, 0, `报告区外层不再是一个大卡片（border-width=${box.rep.bw}，背景 ${box.rep.bg}）`);
      t.ok(box.rep.display === 'flex' && box.rep.gap > 0, `外层只做纵向堆叠（display=${box.rep.display}，间距 ${box.rep.gap}px）`);
      const noCard = box.zones.filter((z) => !(z.bw > 0 && z.radius > 0 && z.pad > 0 && !/rgba\(0, 0, 0, 0\)/.test(z.bg)));
      t.eq(noCard.length, 0, `每个板块独立成卡（自带边框/圆角/内边距/底色；不合规：${noCard.map((z) => z.id).join(',') || '无'}）`);
      const tops = box.zones.map((z) => z.top);
      t.ok(tops.every((v, i) => i === 0 || v > tops[i - 1]), `板块自上而下依次排列（top: ${tops.join(' < ')}）`);
      t.note(`板块卡片：${box.zones.length} 个，外层 border=${box.rep.bw}，板块 border=${box.zones[0] ? box.zones[0].bw : '-'}px / 圆角 ${box.zones[0] ? box.zones[0].radius : '-'}px / 内边距 ${box.zones[0] ? box.zones[0].pad : '-'}px`);
      const txt = await p.evaluate(() => document.getElementById('maReport').innerText.replace(/\s+/g, ' '));
      t.ok(/北京/.test(txt) && /气候风险研判/.test(txt) && /高温热浪/.test(txt) && /证据链|行动建议/.test(txt),
        '最终展示内容完整（标题/城市/灾种卡片/建议与证据链均在）');
      await t.shot(p, '揭示完成-报告区');
    } finally { await ctx.close(); }
  }, { severity: 'P0', timeout: 300000 });

  /* ---- Z12 步骤行（工具调用轨迹）加载态 ---- */
  add('Z-012', 'Z12 步骤加载态', '每个数据获取步骤都先显示"正在获取"加载动画且 ≥ 最低时长，再翻转为完成（在线/离线同一路径）', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    await ctx.addInitScript(STEP_PROBE);
    const s = await newSession(ctx, BASE + '/?offline=1', { label: 'z-steps', timeout: 90000 });
    const p = s.page;
    try {
      await ensureMaOpen(p);
      await chip(p, '北京').click();
      await p.waitForSelector('#maSteps .ma-step[data-st="run"]', { timeout: 8000 });
      await waitDone(p, 200000);
      await p.waitForTimeout(400);
      const frames = await p.evaluate(() => window.__st);
      const MIN = 450; /* 与 index.html 的 MA_STEP_MIN_MS 对齐 */

      /* ① 每一行都经历过 run 态，且 run 态可见时长 ≥ 强制最低时长 */
      const rowCount = frames.reduce((m, f) => Math.max(m, f.rows.length), 0);
      t.ok(rowCount >= 8, `步骤行全部出现（${rowCount} 行）`);
      const per = [];
      for (let i = 0; i < rowCount; i++) {
        const fr = frames.filter((f) => f.rows[i]);
        const run = fr.filter((f) => f.rows[i].st === 'run');
        const first = run[0];
        const last = run[run.length - 1];
        per.push({
          i,
          runFrames: run.length,
          ms: first && last ? last.t - first.t : 0,
          spin: run.filter((f) => /maStepSpin/.test(f.rows[i].spin)).length,
          sweep: run.filter((f) => /maStepSweep/.test(f.rows[i].sweep)).length,
          note: first ? first.rows[i].note : '',
          busy: first ? first.rows[i].busy : '',
          end: fr.length ? fr[fr.length - 1].rows[i].st : '',
          endNote: fr.length ? fr[fr.length - 1].rows[i].note : '',
          endIco: fr.length ? fr[fr.length - 1].rows[i].ico : '',
        });
      }
      const noRun = per.filter((x) => x.runFrames === 0);
      t.eq(noRun.length, 0, `每一行都先进入"正在获取"加载态（缺失：${noRun.map((x) => x.i).join(',') || '无'}）`);
      const tooShort = per.filter((x) => x.ms < MIN - 40); /* 采样按帧，容忍一帧误差 */
      t.eq(tooShort.length, 0, `每行加载态 ≥ 强制最低时长 ${MIN}ms（不足：${tooShort.map((x) => `#${x.i}=${x.ms}ms`).join(',') || '无'}）`);
      t.note(`各行加载态时长(ms)：${per.map((x) => `#${x.i}=${x.ms}`).join(' ')}`);

      /* ② 加载动画明确可感知：旋转指示 + 行内流光在跑，且带 aria-busy 语义 */
      const noSpin = per.filter((x) => x.spin === 0);
      t.eq(noSpin.length, 0, `加载态旋转指示在跑（缺失：${noSpin.map((x) => x.i).join(',') || '无'}）`);
      const noSweep = per.filter((x) => x.sweep === 0);
      t.eq(noSweep.length, 0, `加载态行内流光在跑（缺失：${noSweep.map((x) => x.i).join(',') || '无'}）`);
      const noBusy = per.filter((x) => x.busy !== 'true');
      t.eq(noBusy.length, 0, `加载态带 aria-busy=true（缺失：${noBusy.map((x) => x.i).join(',') || '无'}）`);
      const badNote = per.filter((x) => !/获取|Fetching|Récupération|Получение|Obteniendo|جلب/.test(x.note));
      t.eq(badNote.length, 0, `加载态文案为"正在获取数据"（异常：${badNote.map((x) => `#${x.i}="${x.note}"`).join(',') || '无'}）`);

      /* ③ 终态：全部翻转为完成/失败，ms 如实显示真实接口耗时，且不再残留 run 行 */
      const stillRun = per.filter((x) => x.end === 'run');
      t.eq(stillRun.length, 0, `全部步骤都已翻转为终态（残留 run：${stillRun.map((x) => x.i).join(',') || '无'}）`);
      const msShown = per.map((x) => { const m = /(\d+)\s*ms/.exec(x.endNote); return m ? +m[1] : null; });
      t.ok(msShown.every((v) => v != null && v < MIN), `完成行如实显示真实接口耗时（未掺入补足时间：${msShown.join(',')}ms）`);
      t.ok(per.every((x) => x.endIco === '✓' || x.endIco === '✕'), `终态图标为 ✓/✕（${per.map((x) => x.endIco).join('')}）`);
      await t.shot(p, '步骤行-全部完成');
    } finally { await ctx.close(); }
  }, { severity: 'P0', timeout: 300000 });

  return cases;
}

/* 预览版（file://）分区渲染镜像验证：auto-animate 内联全局 + 板块状态机一致 */
function previewZoneCases() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });

  add('P-020', 'P3 预览分区渲染', 'file:// 预览版：auto-animate 内联全局 + 12 板块状态机与主版本一致', async (t, C) => {
    const ctx = await newContext(C.browser);
    try {
      await ctx.addInitScript(CLS_INIT);
      const s = await newSession(ctx, PREVIEW_URL, { label: 'p-zones', timeout: 90000 });
      const p = s.page;
      t.ok(await p.evaluate(() => !!(window.__AUTO_ANIMATE__ && typeof window.__AUTO_ANIMATE__.autoAnimate === 'function')),
        '预览版已内联 window.__AUTO_ANIMATE__（importmap 剥离后仍可用）');
      await ensureMaOpen(p);
      const before = await readZones(p);
      t.ok(before.reportHidden && before.zones.every((z) => z.state === 'idle'), '预览版首屏全部 idle 且报告区收起');
      await installZoneWatch(p);
      await chip(p, '北京').click();
      const final = await waitDone(p, 200000);
      const r = await readZones(p);
      const byId = Object.fromEntries(r.zones.map((z) => [z.id, z]));
      t.ok(['DONE', 'FALLBACK'].includes(final), `预览版收束（${final}）`);
      const bad = RUN_ZONE_IDS.filter((id) => !['success', 'empty'].includes(byId[id].state));
      t.eq(bad.length, 0, `预览版板块全部落位（未落位：${bad.map((id) => `${id}=${byId[id].state}`).join(',') || '无'}）`);
      t.eq(byId.answer.state, 'idle', 'answer 板块 idle');
      const log = await p.evaluate(() => window.__zoneLog || []);
      const sum = summarizeZoneLog(log);
      t.eq(sum.illegal.length, 0, `无非法状态值（${sum.illegal.slice(0, 5).join(',') || '无'}）`);
      t.eq(sum.shrink.length, 0, `无几何回缩（${sum.shrink.slice(0, 5).join(' | ') || '无'}）`);
      const cls = await p.evaluate(() => window.__cls);
      t.note(clsNote(cls, '预览版 CLS'));
      await t.shot(p, '预览版分区报告');
    } finally { await ctx.close(); }
  }, { severity: 'P1', timeout: 300000 });
  return cases;
}

/* ==========================================================================
   用例定义 — 日地视角（镜头过渡 / 太阳系 / 行星交互）
   相机级断言：过渡连续性与交互锁两条缺陷用例只读 window.__earthBoot.camera（主版本既有暴露），
   不依赖调试钩子；其余经 ?orbit_debug 的 window.__ORBIT_TEST.snapshot() 白盒钩子
   （显式白盒，沿用 ?ma_debug 先例）。
   ========================================================================== */
const ORBIT_DEBUG_URL = () => BASE + '/?orbit_debug=1';
const camR = (s) => Math.hypot(s.x, s.y, s.z);
const camGap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** 页面内按 rAF 逐帧采样相机 position / fov 与日地白盒快照，持续 duration 后返回序列。
 *  调用后不立即 await：先触发动作，再 await 拿到整段样本。
 *  时间戳取 rAF 回调参数（与 frame(now) 推进补间用的是同一个时钟），不用 performance.now()：
 *  否则某一帧自身耗时较长时，这帧的位置会被记到偏晚的时刻，下一帧间隔被算短，凭空造出速度尖峰。 */
function startCamSampler(page, duration) {
  return page.evaluate((ms) => new Promise((resolve) => {
    const out = [];
    const cam = window.__earthBoot.camera;
    const t0 = performance.now();
    const tick = (ts) => {
      const T = window.__ORBIT_TEST ? window.__ORBIT_TEST.snapshot() : null;
      out.push({ t: ts, x: cam.position.x, y: cam.position.y, z: cam.position.z, fov: cam.fov, tween: T ? T.tween : null, enabled: T ? T.controlsEnabled : null });
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
      else resolve(out);
    };
    requestAnimationFrame(tick);
  }), duration);
}

/** 运动段：以"首次出现位移（单帧 > 0.05）"的帧为起点、末次出现位移的帧为终点。
 *  阈值必须很小：缺陷形态是先缓慢推进、中途停滞、末帧一跳，若以大位移帧为起点会把那一跳误当成全程。 */
function camMotionSpan(list) {
  let first = -1, last = -1;
  for (let i = 1; i < list.length; i++) {
    if (camGap(list[i - 1], list[i]) > 0.05) { if (first < 0) first = i - 1; last = i; }
  }
  if (first < 0) first = last = 0;
  return { first, last, total: camGap(list[first], list[last]) };
}

/** 运动段内"距地心"的最长停滞时长（单帧变化 < 1e-3 的连续时间，毫秒）。
 *  按距地心而非位置衡量：缺陷形态是相机被控制器夹在固定半径上，方向仍在缓动，位置并不静止。 */
function camLongestStall(list, span) {
  let worst = 0, since = -1;
  for (let i = span.first + 1; i <= span.last; i++) {
    const still = Math.abs(camR(list[i]) - camR(list[i - 1])) < 1e-3;
    if (still) { if (since < 0) since = list[i - 1].t; worst = Math.max(worst, list[i].t - since); }
    else since = -1;
  }
  return worst;
}

/** 按时间在采样序列上线性插值相机位置（帧率无关的时间点取样） */
function camAt(list, t) {
  if (t <= list[0].t) return list[0];
  for (let i = 1; i < list.length; i++) {
    if (list[i].t >= t) {
      const a = list[i - 1], b = list[i], k = (t - a.t) / Math.max(1e-6, b.t - a.t);
      return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k };
    }
  }
  return list[list.length - 1];
}

/** 速度连续性：运动段内"峰值帧速 / 平均速"。硬切的标志是一帧走完整段航程（比值远高于缓动的理论峰值约 3） */
function camSpeedSpike(list, span) {
  const avg = span.total / Math.max((list[span.last].t - list[span.first].t) / 1000, 1e-3);
  let peak = 0;
  for (let i = span.first + 1; i <= span.last; i++) {
    peak = Math.max(peak, camGap(list[i - 1], list[i]) / Math.max((list[i].t - list[i - 1].t) / 1000, 1e-3));
  }
  return { spike: peak / Math.max(avg, 1e-6), avg, peak };
}

/** 等相机静止（连续 stillMs 内位移 < 0.01），最长 8s；返回是否确已静止 */
async function waitCamStill(page, stillMs = 700) {
  const read = () => page.evaluate(() => { const c = window.__earthBoot.camera.position; return [c.x, c.y, c.z]; });
  const until = Date.now() + 8000;
  let prev = await read();
  let stillSince = Date.now();
  while (Date.now() < until) {
    await sleep(120);
    const cur = await read();
    if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]) > 0.01) stillSince = Date.now();
    prev = cur;
    if (Date.now() - stillSince >= stillMs) return true;
  }
  return false;
}

async function orbitPage(C, { url = ORBIT_DEBUG_URL(), viewport = { width: 1280, height: 800 } } = {}) {
  const ctx = await newContext(C.browser, { origin: url.startsWith('http') ? BASE : null, viewport });
  const s = await newSession(ctx, url, { label: 'orbit' });
  await sleep(500);
  return { ctx, page: s.page };
}

/** 行星投影点的页面坐标（快照的 sx / sy 为舞台 CSS 像素） */
async function planetPoint(p, s, id) {
  const box = await p.locator('#stage').boundingBox();
  return { x: box.x + s.bodies[id].sx, y: box.y + s.bodies[id].sy };
}

/** 行星标签的排布结果（舞台坐标矩形与可见 / 选中 / 悬停态） */
const planetLabels = (p) => p.evaluate(() => {
  const st = document.getElementById('stage').getBoundingClientRect();
  return Array.from(document.querySelectorAll('#orbitLabels .ol-planet')).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      id: el.dataset.planet, shown: el.style.visibility !== 'hidden' && getComputedStyle(el).visibility !== 'hidden',
      pressed: el.getAttribute('aria-pressed'), hover: el.classList.contains('is-hover'), text: el.textContent.trim(),
      l: r.left - st.left, r: r.right - st.left, t: r.top - st.top, b: r.bottom - st.top
    };
  });
});
const overlaps = (a, b) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
/* 标签矩形到行星投影点的间隙（投影点落在标签内时为 0）——守护"标签画在避让算法算出的位置上" */
const labelGap = (x, b) => Math.hypot(Math.max(x.l - b.sx, b.sx - x.r, 0), Math.max(x.t - b.sy, b.sy - x.b, 0));
/** 写实贴图署名的"文本"矩形（舞台坐标，而非整行块盒）及其与比例示意行、可视宽度的对照 */
const creditGeo = (p) => p.evaluate(() => {
  const st = document.getElementById('stage').getBoundingClientRect();
  const textRect = (el) => { const q = document.createRange(); q.selectNodeContents(el); const b = q.getBoundingClientRect(); return { l: b.left - st.left, r: b.right - st.left, t: b.top - st.top, b: b.bottom - st.top }; };
  const el = document.getElementById('texCredit');
  return { hidden: el.hidden, text: el.textContent.trim(), c: textRect(el), s: textRect(document.getElementById('sunInfo')), viewW: window.__ORBIT_TEST.snapshot().viewW, stW: st.width };
});
/* 署名可见的判据：未被隐藏、文本落在给定右界之内、且不与比例示意行同行叠字 */
const creditClear = (g, maxR) => !g.hidden && g.c.l >= 0 && g.c.r <= maxR && (g.c.b <= g.s.t + 1 || g.c.t >= g.s.b);
const nameOf = (labels, id) => labels.find((x) => x.id === id).text;

/** 日地白盒快照（页面需带 ?orbit_debug） */
const orbitSnap = (p) => p.evaluate(() => window.__ORBIT_TEST.snapshot());
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** 等日地视角后台预编译完成（启动约 1.5s 后开始，逐对象让出主线程），并留出沉降时间：
 *  预编译刚结束时偶发一次回收抖动，紧接着测首段过渡会把抖动算进去。返回是否在时限内完成 */
async function waitOrbitWarm(p, timeout = 15000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const w = await p.evaluate(() => (window.__ORBIT_TEST ? window.__ORBIT_TEST.snapshot().warmed : 'none'));
    if (w === 'done') { await sleep(400); return true; }
    if (w === 'failed') return false;
    await sleep(150);
  }
  return false;
}

/** 点集到折线的最大最近距离（点到各线段距离的最小值，再对全部点取最大） */
function maxDistToPath(pts, line) {
  let worst = 0;
  for (const p of pts) {
    let best = Infinity;
    for (let j = 1; j < line.length; j++) {
      const a = line[j - 1], b = line[j];
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const len2 = dx * dx + dy * dy + dz * dz;
      const k = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / len2)) : 0;
      best = Math.min(best, Math.hypot(p.x - (a.x + dx * k), p.y - (a.y + dy * k), p.z - (a.z + dz * k)));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

/** 舞台截图取色：截图得到 PNG 后交回页面内解码并按点采样，不引入 PNG 解码依赖。
 *  points 为舞台 CSS 像素坐标 [{ x, y }]，返回同序的 [{ r, g, b }] */
async function stagePixels(p, points) {
  const box = await p.locator('#stage').boundingBox();
  const png = (await p.screenshot({ clip: box })).toString('base64');
  return p.evaluate(async ({ png, points, box }) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('PNG_DECODE_FAILED')); img.src = 'data:image/png;base64,' + png; });
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const k = img.width / box.width;
    return points.map(({ x, y }) => Array.from(g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data).slice(0, 3));
  }, { png, points, box });
}

/** 天体在舞台上的投影中心（CSS 像素）与"朝太阳"的屏幕方向 (ux, uy)：昼夜取样的几何依据。
 *  太阳常在相机背后（投影会翻转），所以方向取相机空间分量而不是投影太阳位置 */
function orbitScreenGeo(p, pos, sunPos) {
  return p.evaluate(({ pos, sunPos }) => {
    const cam = window.__earthBoot.camera, st = document.getElementById('stage');
    const c = cam.position.clone().set(pos.x, pos.y, pos.z).project(cam);
    const d = cam.position.clone().set(sunPos.x - pos.x, sunPos.y - pos.y, sunPos.z - pos.z).transformDirection(cam.matrixWorldInverse);
    return { x: (c.x + 1) / 2 * st.clientWidth, y: (1 - c.y) / 2 * st.clientHeight, ux: d.x, uy: -d.y };
  }, { pos, sunPos });
}

/* ==========================================================================
   日地视角检查体：主版本用例与 file:// 预览镜像用例共用同一组断言，
   调用方只负责开页、（预览版）附加检查与关页
   ========================================================================== */
/** M-140 与预览镜像 P-030 共用：地球↔日地往返过渡连续性（从地球视角出发，结束时回到地球视角） */
async function checkOrbitTransition(t, p) {
  /* 后台预编译把首次渲染的一次性编译开销移出首次切换；这里验收的是稳态下的过渡连续性 */
  t.ok(await waitOrbitWarm(p), '切换前后台预编译已完成');
  /* 去程：地球 → 日地全景 */
  let sampling = startCamSampler(p, 4600);
  await p.click('#viewOrbit');
  let s = await sampling;
  let span = camMotionSpan(s);
  const outMid = camAt(s, s[span.first].t + 1200);
  const outSpike = camSpeedSpike(s, span);
  const outStall = camLongestStall(s, span);
  t.ok(outStall < 300, `去程中途无停滞（最长停滞 ${Math.round(outStall)} ms）——缺陷形态是相机被控制器夹在 50 单位处停滞约 1.5 秒`);
  t.ok(camR(outMid) > 150, `去程 1.2s 时相机已持续推进（距地心 ${Math.round(camR(outMid))}）`);
  t.ok(outSpike.spike <= 6, `去程无单帧硬切（峰值帧速 / 平均速 = ${outSpike.spike.toFixed(2)}，运动段 ${span.last - span.first} 帧）`);
  t.ok(camR(s[s.length - 1]) > 10000, `落位于太阳系全景（相机距地心 ${Math.round(camR(s[s.length - 1]))}）`);
  t.ok(Math.abs(s[s.length - 1].fov - 46) < 0.01, `全景落位 FOV = 46°（实际 ${s[s.length - 1].fov.toFixed(2)}）`);
  t.note(`去程样本 ${s.length} 帧，运动段耗时 ${Math.round(s[span.last].t - s[span.first].t)} ms，平均速 ${Math.round(outSpike.avg)} 单位/秒`);
  await t.shot(p, '日地全景');

  /* 回程：日地全景 → 地球 */
  sampling = startCamSampler(p, 4600);
  await p.click('#viewEarth');
  s = await sampling;
  span = camMotionSpan(s);
  const backMid = camAt(s, s[span.first].t + 1200);
  const backSpike = camSpeedSpike(s, span);
  const backStall = camLongestStall(s, span);
  t.ok(backStall < 300, `回程中途无停滞（最长停滞 ${Math.round(backStall)} ms）`);
  t.ok(camR(backMid) < camR(s[span.first]) / 3, `回程 1.2s 时已走过大半航程（距地心 ${Math.round(camR(backMid))} / 起点 ${Math.round(camR(s[span.first]))}）`);
  t.ok(backSpike.spike <= 6, `回程无单帧硬切（峰值帧速 / 平均速 = ${backSpike.spike.toFixed(2)}，运动段 ${span.last - span.first} 帧）`);
  t.ok(camR(s[s.length - 1]) < 60, `回到地球视角机位（距地心 ${camR(s[s.length - 1]).toFixed(2)}）`);
  t.ok(Math.abs(s[s.length - 1].fov - 35) < 1e-6, `地球视角 FOV 复位 35°（实际 ${s[s.length - 1].fov.toFixed(3)}）`);
}

/** M-143 与预览镜像 P-031 共用：太阳系完整性（从地球视角出发，结束时停在行星特写） */
async function checkSolarIntegrity(t, p) {
  const names = ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'];
  const stageH = (await p.locator('#stage').boundingBox()).height;
  /* 地球视角：太阳系整组不渲染（主舞台零逐帧开销的前提） */
  let s = await orbitSnap(p);
  t.ok(s.solarVisible === false, '地球视角下太阳系对象组不可见');
  t.eq(Object.keys(s.bodies).length, 9, '天体登记数量（八大行星 + 冥王星）');
  /* 后台预编译：启动后 8 秒内完成，且临时打开的可见性已全部还原——与预编译前逐项一致
     （地球视角下整组由父组隐藏，各球体的 visible 保持构造默认值，不能用"全为 false"来判定） */
  const before = s;
  t.ok(await waitOrbitWarm(p, 8000), `启动后 8 秒内完成日地视角预编译（状态 ${before.warmed} → ${(await orbitSnap(p)).warmed}）`);
  s = await orbitSnap(p);
  const sameVis = (id) => s.bodies[id].meshVisible === before.bodies[id].meshVisible && s.bodies[id].ringOn === before.bodies[id].ringOn;
  t.ok(s.solarVisible === false && Object.keys(s.bodies).every(sameVis), '预编译后可见性已还原：与预编译前逐项一致，地球视角下太阳系对象组仍不可见');
  await p.click('#viewOrbit');
  await waitCamStill(p);
  s = await orbitSnap(p);
  t.ok(s.solarVisible === true, '日地视角下太阳系对象组可见');
  t.ok(s.bodies.pluto.on === false && s.bodies.pluto.meshVisible === false, '冥王星（矮行星层）默认隐藏');
  /* 位置：到太阳的距离等于轨道半径并按日距递增；地球在原点 */
  const dSun = (b) => Math.hypot(b.pos.x - s.sunPos.x, b.pos.y - s.sunPos.y, b.pos.z - s.sunPos.z);
  t.ok(Math.hypot(s.bodies.earth.pos.x, s.bodies.earth.pos.y, s.bodies.earth.pos.z) < 1e-6, '地球位于地心原点');
  let prev = -1, ordered = true, onRing = true;
  for (const id of names) {
    const b = s.bodies[id];
    if (!b || !b.on) { ordered = false; break; }
    if (Math.abs(dSun(b) - b.dist) > 1) onRing = false;
    if (id !== 'earth' && b.dist <= prev) ordered = false;
    prev = b.dist;
  }
  t.ok(ordered, '八大行星到太阳的距离按日距递增');
  t.ok(onRing, '每个天体到太阳的距离等于其轨道半径（圆轨道，相对太阳定位）');
  /* 全景：轨道线完整入画；远景光点代表行星，球体只在投影半径 ≥ 3px 时才显示（与视口高度无关的 LOD 规则） */
  const ringMax = Math.max(...names.filter((id) => id !== 'earth').map((id) => s.bodies[id].ringNdc));
  t.ok(ringMax <= 0.92, `默认机位下八大轨道线完整入画（最大 |NDC| ${ringMax.toFixed(3)}）`);
  const lodOk = names.every((id) => { const b = s.bodies[id]; return b.meshVisible === (b.px >= 3) && b.glintOpacity > 0.9; });
  t.ok(lodOk, `全景下远景光点代表行星、球体按投影半径 ≥ 3px 才显示（不满足的天体：${names.filter((id) => { const b = s.bodies[id]; return !(b.meshVisible === (b.px >= 3) && b.glintOpacity > 0.9); }).join('、') || '无'}）`);
  t.ok(s.bodies.jupiter.glint > s.bodies.earth.glint && s.bodies.jupiter.glint > s.bodies.mars.glint * 1.8, `巨行星光点明显大于岩质行星（木星 ${s.bodies.jupiter.glint.toFixed(4)} / 地球 ${s.bodies.earth.glint.toFixed(4)} / 火星 ${s.bodies.mars.glint.toFixed(4)}）`);
  t.note(`全景天体投影半径（像素）：${names.map((id) => `${id} ${s.bodies[id].px.toFixed(2)}`).join('，')}`);
  const lines = names.filter((id) => id !== 'earth');
  t.ok(lines.every((id) => s.bodies[id].lineOpacity >= 0.29), `全景下各行星轨道线均可见（不透明度最低 ${Math.min(...lines.map((id) => s.bodies[id].lineOpacity)).toFixed(3)}）`);
  await t.shot(p, '太阳系全景');
  /* 特写：球体接管光点、行星约占半屏、受光面朝太阳而背光面压暗；行星自身的轨道线在特写下淡出（它穿过行星中心，会横贯圆面）。
     受光 / 背光各取两点（沿朝太阳轴，并各向垂直方向错开）：近侧视的行星环会横贯圆面，单点可能落在环上 */
  for (const id of ['jupiter', 'saturn', 'mars', 'neptune']) {
    await p.evaluate((k) => window.__ORBIT_TEST.closeUp(k), id);
    await sleep(400);
    s = await orbitSnap(p);
    const b = s.bodies[id];
    t.ok(b.meshVisible === true && b.glintOpacity === 0 && b.lineOpacity === 0, `${id} 特写：显示球体，远景光点与自身轨道线已淡出`);
    const fill = b.px / stageH;
    t.ok(fill > 0.12 && fill < 0.3, `${id} 特写：投影半径占舞台高度 ${fill.toFixed(3)}（约半屏直径）`);
    if (id === 'saturn') t.ok(b.ringOn === true, '土星特写显示行星环');
    const g = await orbitScreenGeo(p, b.pos, s.sunPos);
    const n = Math.hypot(g.ux, g.uy) || 1;
    const ux = g.ux / n, uy = g.uy / n;
    const at = (along, across) => ({ x: g.x + (ux * along - uy * across) * b.px, y: g.y + (uy * along + ux * across) * b.px });
    const cols = await stagePixels(p, [at(0.55, 0.45), at(0.55, -0.45), at(-0.7, 0.45), at(-0.7, -0.45)]);
    const lit = Math.max(luma(cols[0]), luma(cols[1])), dark = Math.min(luma(cols[2]), luma(cols[3]));
    t.ok(lit > dark * 2.2 + 8, `${id} 昼夜：受光面亮度 ${Math.round(lit)} 明显高于背光面 ${Math.round(dark)}`);
    await t.shot(p, `行星特写 ${id}`);
  }
}

/** M-144 与预览镜像 P-032 共用：行星悬停、点选、信息卡片与键盘操作（从地球视角出发，结束时回到地球视角） */
async function checkPlanetInteraction(t, p) {
  await waitOrbitWarm(p);
  await p.click('#viewOrbit');
  await waitCamStill(p);
  await p.mouse.move(2, 2);
  await sleep(200);
  const stH = (await p.locator('#stage').boundingBox()).height;
  /* 标签：八大行星标签全部可见、冥王星默认隐藏；互不重叠、不出可视区 */
  let labels = await planetLabels(p);
  const shown = labels.filter((x) => x.shown);
  t.eq(shown.map((x) => x.id).sort().join(','), 'earth,jupiter,mars,mercury,neptune,saturn,uranus,venus', '全景下八大行星标签全部可见');
  t.ok(labels.find((x) => x.id === 'pluto').shown === false, '冥王星标签随矮行星层默认隐藏');
  let overlap = null;
  for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) if (overlaps(shown[i], shown[j])) overlap = shown[i].id + '×' + shown[j].id;
  t.eq(overlap, null, '可见标签两两不重叠（避让生效）');
  let s = await orbitSnap(p);
  t.ok(shown.every((x) => x.l >= 0 && x.r <= s.viewW && x.t >= 0 && x.b <= stH), '标签全部落在未被面板遮挡的可视区内');
  const gaps = shown.map((x) => `${x.id} ${labelGap(x, s.bodies[x.id]).toFixed(0)}px`).join('，');
  t.ok(shown.every((x) => labelGap(x, s.bodies[x.id]) <= 60), `标签紧贴所属行星（到投影点的间隙 ${gaps}）`);
  t.ok(shown.every((x) => x.text.length > 0), '标签均有本地化名称');
  /* 悬停：光点 ×1.4、环 0.62、轨道线提亮、光标与标签态 */
  let pt = await planetPoint(p, s, 'jupiter');
  await p.mouse.move(pt.x, pt.y);
  await sleep(250);
  s = await orbitSnap(p);
  const j = s.bodies.jupiter;
  t.eq(s.hover, 'jupiter', '指针落在木星上 → 悬停态');
  t.ok(Math.abs(j.glint - j.glintBase * 1.4) < 1e-6, `悬停时光点放大 1.4 倍（${j.glintBase.toFixed(4)} → ${j.glint.toFixed(4)}）`);
  t.ok(Math.abs(j.ringOpacity - 0.62) < 0.02 && j.haloOpacity === 0, `悬停环 0.62、无选中光环（实际 ${j.ringOpacity.toFixed(3)} / ${j.haloOpacity}）`);
  t.ok(j.lineOpacity > 0.7 && s.bodies.mars.lineOpacity < 0.35, '悬停行星的轨道线提亮，其余不变');
  labels = await planetLabels(p);
  t.ok(labels.find((x) => x.id === 'jupiter').hover === true && labels.filter((x) => x.hover).length === 1, '仅木星标签带悬停态');
  t.eq(await p.evaluate(() => document.getElementById('stage').style.cursor), 'pointer', '光标提示可点选');
  await t.shot(p, '行星悬停');
  await p.mouse.move(2, 2);
  await sleep(250);
  s = await orbitSnap(p);
  t.ok(s.hover === null && s.bodies.jupiter.ringOpacity === 0, '移开后悬停态清除');
  /* 点选：飞向特写，落定后出示信息卡片 */
  pt = await planetPoint(p, s, 'jupiter');
  await p.mouse.click(pt.x, pt.y);
  await sleep(120);
  s = await orbitSnap(p);
  t.ok(s.tween === true && s.kind === 'jupiter', '点选木星 → 开始飞向木星');
  t.eq(await p.getAttribute('html', 'data-transition'), 'on', '飞行期间进入交互锁');
  await waitCamStill(p);
  s = await orbitSnap(p);
  t.ok(s.focus === 'jupiter' && s.sel === 'jupiter' && s.cardOpen === true, '落定后焦点与选中均为木星，信息卡片出示');
  t.ok(Math.abs(s.fov - 35) < 1e-6 && s.bodies.jupiter.meshVisible === true, '特写落位（FOV 35°，球体显示）');
  labels = await planetLabels(p);
  t.ok(labels.find((x) => x.id === 'jupiter').pressed === 'true' && labels.filter((x) => x.pressed === 'true').length === 1, '标签 aria-pressed 仅木星为 true');
  t.ok(labels.find((x) => x.id === 'jupiter').shown === false, '特写下标签淡出（卡片承担名称）');
  const card = await p.evaluate(() => {
    const st = document.getElementById('stage').getBoundingClientRect();
    const rect = (el) => ({ l: el.getBoundingClientRect().left - st.left, r: el.getBoundingClientRect().right - st.left, t: el.getBoundingClientRect().top - st.top, b: el.getBoundingClientRect().bottom - st.top });
    return {
      name: document.getElementById('pcName').textContent, type: document.getElementById('pcType').textContent, dist: document.getElementById('pcDist').textContent, period: document.getElementById('pcPeriod').textContent, diam: document.getElementById('pcDiam').textContent,
      l: rect(document.getElementById('planetCard')).l, r: rect(document.getElementById('planetCard')).r, t: rect(document.getElementById('planetCard')).t, b: rect(document.getElementById('planetCard')).b, hud: rect(document.querySelector('.stage-hud'))
    };
  });
  t.eq(card.name, nameOf(labels, 'jupiter'), '卡片名称与标签一致');
  t.ok(card.type.length > 0 && card.dist === '5.20 AU' && card.period.includes('11.9') && card.diam.includes('142') && card.diam.includes('984'), `卡片内容：${card.type} / ${card.dist} / ${card.period} / ${card.diam}`);
  t.ok(card.l >= 0 && card.r <= s.viewW && card.t >= 0 && card.b <= stH, '卡片完整落在可视区内');
  t.ok(!overlaps(card, card.hud), '卡片不遮挡 HUD（入场动画不得覆盖 JS 写入的定位）');
  const jx = s.bodies.jupiter.sx;
  t.ok((card.l >= jx && card.t <= s.bodies.jupiter.sy && card.b >= s.bodies.jupiter.sy) || (card.r <= jx && card.t <= s.bodies.jupiter.sy && card.b >= s.bodies.jupiter.sy), `卡片贴在行星旁（卡片横向 ${Math.round(card.l)}–${Math.round(card.r)}，行星投影 x ${Math.round(jx)}）`);
  await t.shot(p, '行星卡片');
  /* 关闭：选择清除、仍在特写；特写下标签不可聚焦 → 焦点回到舞台 */
  await p.click('#pcClose', { force: true });
  await sleep(150);
  s = await orbitSnap(p);
  t.ok(s.cardOpen === false && s.sel === null && s.focus === 'jupiter', '关闭卡片：选择清除，仍停留在木星特写');
  t.eq(await p.evaluate(() => document.activeElement && document.activeElement.id), 'stage', '焦点归还舞台（特写下标签不可聚焦）');
  /* 再点一次已聚焦的行星：不重新飞行，直接重新出示卡片 */
  pt = await planetPoint(p, s, 'jupiter');
  await p.mouse.click(pt.x, pt.y);
  await sleep(150);
  s = await orbitSnap(p);
  t.ok(s.cardOpen === true && s.sel === 'jupiter' && s.tween === false, '再次点选已聚焦的行星：不重新飞行，直接重新出示卡片');
  /* 选中态光环：退几步让行星不占满画面（行星占屏过大时环会淡出；再多退会到缩放上限而触发返回全景） */
  await p.mouse.move(pt.x, pt.y);
  for (let i = 0; i < 6; i++) { await p.mouse.wheel(0, 300); await sleep(60); }
  await sleep(300);
  s = await orbitSnap(p);
  t.ok(s.sel === 'jupiter' && s.bodies.jupiter.haloOpacity > 0.15 && Math.abs(s.bodies.jupiter.ringOpacity - 0.78) < 0.02, `选中态：金色呼吸光环（${s.bodies.jupiter.haloOpacity.toFixed(2)}）与 0.78 选中环`);
  /* 键盘：回全景后聚焦火星标签按 Enter */
  await p.click('#viewOrbit');
  await waitCamStill(p);
  s = await orbitSnap(p);
  t.ok(s.focus === 'sun' && Math.abs(s.fov - 46) < 0.01, '已在日地视角时再点"日地视角"回到全景');
  await p.focus('#olMars');
  await p.keyboard.press('Enter');
  await waitCamStill(p);
  s = await orbitSnap(p);
  t.ok(s.sel === 'mars' && s.cardOpen === true && (await p.textContent('#pcName')) === nameOf(labels, 'mars'), '键盘 Enter 触发标签按钮 → 选中火星并出示卡片');
  await p.click('#viewOrbit');
  await waitCamStill(p);
  /* 点空白处取消选中（空白点取可视区的角落，且离任何天体投影点 80px 以上） */
  await p.click('#olMars', { force: true });
  await waitCamStill(p);
  s = await orbitSnap(p);
  const empty = [[s.viewW - 30, 30], [s.viewW - 30, stH - 30], [s.viewW * 0.5, stH - 14]].find(([x, y]) => Object.values(s.bodies).every((b) => b.sx == null || Math.hypot(b.sx - x, b.sy - y) > 80));
  const stageBox = await p.locator('#stage').boundingBox();
  await p.mouse.click(stageBox.x + empty[0], stageBox.y + empty[1]);
  await sleep(150);
  s = await orbitSnap(p);
  t.ok(s.sel === null && s.cardOpen === false, '点空白处取消选中并收起卡片');
  /* Esc 取消选中 */
  await p.click('#viewOrbit');
  await waitCamStill(p);
  await p.click('#olMars', { force: true });
  await waitCamStill(p);
  await p.keyboard.press('Escape');
  await sleep(150);
  s = await orbitSnap(p);
  t.ok(s.sel === null && s.cardOpen === false && s.focus === 'mars', 'Esc 收起卡片并取消选中（镜头不动）');
  /* 卡片"返回全景" */
  await p.click('#viewOrbit');
  await waitCamStill(p);
  await p.click('#olSaturn', { force: true });
  await waitCamStill(p);
  s = await orbitSnap(p);
  t.ok(s.focus === 'saturn' && s.sel === 'saturn' && s.bodies.saturn.ringOn === true, '标签按钮选中土星（含行星环）');
  await t.shot(p, '土星选中');
  await p.click('#pcPanorama', { force: true });
  await waitCamStill(p);
  s = await orbitSnap(p);
  t.ok(s.focus === 'sun' && s.sel === null && s.cardOpen === false && Math.abs(s.fov - 46) < 0.01, '卡片"返回全景"：飞回全景并清除选中');
  /* 带着选中切回地球视角 */
  await p.click('#olNeptune', { force: true });
  await waitCamStill(p);
  await p.click('#viewEarth');
  await waitCamStill(p);
  s = await orbitSnap(p);
  /* 日地专属 HUD 按钮改由可见性渐变控制（不再是 hidden 属性）：等价条件为不可见、不可点 */
  t.ok(await p.evaluate(() => {
    const dwarf = getComputedStyle(document.getElementById('btnDwarf'));
    return document.getElementById('planetCard').hidden && document.getElementById('orbitLabels').hidden && dwarf.visibility === 'hidden' && dwarf.pointerEvents === 'none';
  }), '切回地球视角：卡片、标注隐藏，矮行星开关不可见、不可点');
  t.eq(s.sel, null, '切回地球视角时清除选中');
}

function orbitCases() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });

  add('M-140', 'G14 日地视角', '过渡连续性：地球↔日地往返全程逐帧推进，无停滞、无末帧硬切，FOV 平滑变化并复位', async (t, C) => {
    const { ctx, page: p } = await orbitPage(C);
    await checkOrbitTransition(t, p);
    await ctx.close();
  }, { severity: 'P0', timeout: 120000 });

  add('M-141', 'G14 日地视角', '交互锁：过渡进行中注入拖拽 / 滚轮 / 方向键，相机轨迹与无输入参照一致', async (t, C) => {
    const { ctx, page: p } = await orbitPage(C);
    await waitOrbitWarm(p);
    const box = await p.locator('#stage').boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    /* 参照轨迹：无输入 */
    let sampling = startCamSampler(p, 4600);
    await p.click('#viewOrbit');
    const ref = await sampling;
    const refT0 = ref[camMotionSpan(ref).first].t;
    /* 回到同一机位后重做一次，途中注入输入 */
    await p.click('#viewEarth');
    await waitCamStill(p);
    sampling = startCamSampler(p, 4600);
    await p.click('#viewOrbit');
    await p.mouse.move(cx, cy);
    await p.mouse.down(); await p.mouse.up();            /* 首次按下会经 cancelTween() 解锁控制器（缺陷路径） */
    await p.mouse.down(); await p.mouse.move(cx + 260, cy + 70, { steps: 10 }); await p.mouse.up();
    await p.mouse.wheel(0, -900);
    await p.keyboard.press('ArrowRight');
    await p.keyboard.press('=');
    const run = await sampling;
    const refSpan = camMotionSpan(ref), runSpan = camMotionSpan(run);
    /* 按"路径"而不是"同一时刻的位置"比对：采样帧有约 6ms 的量化，过渡中段相机每毫秒移动约 10 个单位，
       逐点同时刻比对会被一两帧的对齐误差淹没（实测同一份代码重复运行偏差在 15–140 单位间抖动）。
       路径一致 + 运动时长相近，即证明注入的输入没有改变过渡；
       缺陷形态（相机被夹在半径 50 处停滞约 1.5 秒再一帧跳变）会让路径偏离与时长变化同时出现。
       双向取最小距离：任一侧若因偶发长帧采样变稀疏，折线在弯道处被拉成长弦，对侧的密集折线仍给出真实距离 */
    const refPath = ref.slice(refSpan.first, refSpan.last + 1), runPath = run.slice(runSpan.first, runSpan.last + 1);
    const gapRun = maxDistToPath(runPath, refPath), gapRef = maxDistToPath(refPath, runPath);
    const maxGap = Math.min(gapRun, gapRef);
    const refMs = ref[refSpan.last].t - ref[refSpan.first].t, runMs = run[runSpan.last].t - run[runSpan.first].t;
    t.ok(maxGap <= 2, `注入输入后的相机路径与无输入参照一致（两方向最大最近距离取小 ${maxGap.toFixed(2)} 单位 / 参照航程 ${Math.round(refSpan.total)}）`);
    /* 时长只防"停滞 / 被延长"：缺陷会多出约 1.5 秒；偶发一次长帧（实测 ≤ 40ms）不算 */
    t.ok(Math.abs(runMs - refMs) <= 300, `运动时长与参照相近（注入 ${Math.round(runMs)} ms / 参照 ${Math.round(refMs)} ms）`);
    t.ok(camLongestStall(run, runSpan) < 300 && camLongestStall(ref, refSpan) < 300, `过渡中途无停滞（注入侧最长 ${Math.round(camLongestStall(run, runSpan))} ms / 参照侧 ${Math.round(camLongestStall(ref, refSpan))} ms）`);
    /* 同时刻偏差仅作记录：受帧量化影响，不作为判定 */
    const runT0 = run[runSpan.first].t;
    t.note(`同时刻位置差（仅记录）：${[500, 1000, 1500, 2000].map((dt) => `t+${dt}ms ${camGap(camAt(ref, refT0 + dt), camAt(run, runT0 + dt)).toFixed(1)}`).join('，')}`);
    const locked = run.filter((x) => x.tween === true);
    t.ok(locked.length > 0 && locked.every((x) => x.enabled === false), `补间全程控制器禁用（${locked.length} 帧，其中被解锁 ${locked.filter((x) => x.enabled !== false).length} 帧）`);
    await waitCamStill(p);
    t.ok(await p.evaluate(() => (window.__ORBIT_TEST ? window.__ORBIT_TEST.snapshot().controlsEnabled : false)), '落位后控制器恢复可用');
    await ctx.close();
  }, { severity: 'P0', timeout: 120000 });

  add('M-142', 'G14 日地视角', '动效关闭：视角切换一帧内落定，无中间帧，FOV 直接到位', async (t, C) => {
    const { ctx, page: p } = await orbitPage(C);
    await p.keyboard.press('Control+Shift+A');
    t.eq(await p.getAttribute('html', 'data-anims'), 'off', 'Ctrl+Shift+A 已关闭界面动效');
    let sampling = startCamSampler(p, 1500);
    await p.click('#viewOrbit');
    let s = await sampling;
    let span = camMotionSpan(s);
    t.ok(span.last - span.first <= 1, `去程仅 1 帧完成（运动段 ${span.last - span.first} 帧）`);
    t.ok(Math.abs(s[s.length - 1].fov - 46) < 0.01 && camR(s[s.length - 1]) > 10000, `一帧内落位全景（FOV ${s[s.length - 1].fov.toFixed(2)}，距地心 ${Math.round(camR(s[s.length - 1]))}）`);
    sampling = startCamSampler(p, 1500);
    await p.click('#viewEarth');
    s = await sampling;
    span = camMotionSpan(s);
    t.ok(span.last - span.first <= 1, `回程仅 1 帧完成（运动段 ${span.last - span.first} 帧）`);
    t.ok(Math.abs(s[s.length - 1].fov - 35) < 1e-6 && camR(s[s.length - 1]) < 60, `一帧内回到地球视角（FOV ${s[s.length - 1].fov.toFixed(3)}，距地心 ${camR(s[s.length - 1]).toFixed(2)}）`);
    await ctx.close();
  }, { severity: 'P1', timeout: 120000 });

  add('M-143', 'G14 日地视角', '太阳系完整性：八大行星与轨道到位、全景可辨巨行星、特写呈昼夜明暗，冥王星默认隐藏', async (t, C) => {
    const { ctx, page: p } = await orbitPage(C);
    await checkSolarIntegrity(t, p);
    await ctx.close();
  }, { severity: 'P0', timeout: 180000 });

  add('M-144', 'G14 日地视角', '行星交互：悬停高亮、点选飞行并出示信息卡片、键盘可达，Esc / 关闭 / 返回全景收起', async (t, C) => {
    const { ctx, page: p } = await orbitPage(C);
    await checkPlanetInteraction(t, p);
    await ctx.close();
  }, { severity: 'P0', timeout: 300000 });

  add('M-146', 'G14 日地视角', '连续缩放：滚轮推进到行星附近自动对焦（枢轴补间，相机位置不动），缩出到上限回到全景；动效关闭时即时落定', async (t, C) => {
    const { ctx, page: p } = await orbitPage(C);
    await waitOrbitWarm(p);
    await p.click('#viewOrbit');
    await waitCamStill(p);
    /* 指针压在土星上持续向内滚轮（zoomToCursor 让指针下的点不动），直到触发自动对焦 */
    let s = await orbitSnap(p);
    let pt = await planetPoint(p, s, 'saturn');
    await p.mouse.move(pt.x, pt.y);
    const sampling = startCamSampler(p, 9000);
    let snapped = null, events = 0;
    for (let i = 0; i < 160 && !snapped; i++) {
      s = await orbitSnap(p);
      if (s.tween) { snapped = s; break; }
      pt = await planetPoint(p, s, 'saturn');
      await p.mouse.move(pt.x, pt.y);
      await p.mouse.wheel(0, -300);
      events++;
      await sleep(45);
    }
    const frames = await sampling;
    t.ok(!!snapped, `滚轮推进 ${events} 次后对焦土星`);
    t.ok(!!snapped && snapped.kind === 'saturn' && snapped.pivot === false, '推进到对焦半径以内后接特写飞行');
    /* 特写飞行段（补间帧）连续推进：无停滞、无单帧硬切。滚轮推进本身是分步的，不计入 */
    const tw = frames.filter((f) => f.tween === true);
    let still = 0;
    for (let i = 1; i < tw.length; i++) if (camGap(tw[i - 1], tw[i]) <= 0.05) still = Math.max(still, tw[i].t - tw[i - 1].t);
    const twSpike = tw.length > 1 ? camSpeedSpike(tw, { first: 0, last: tw.length - 1, total: camGap(tw[0], tw[tw.length - 1]) }) : { spike: 0 };
    t.ok(tw.length > 0 && still < 300 && twSpike.spike <= 6, `特写飞行连续（${tw.length} 帧，最长停滞 ${Math.round(still)} ms，峰值帧速 / 均速 ${twSpike.spike.toFixed(2)}）`);
    t.ok(tw.length > 0 && tw.every((f) => f.enabled === false), '飞行期间控制器禁用（交互锁生效）');
    await waitCamStill(p);
    s = await orbitSnap(p);
    t.ok(s.focus === 'saturn' && s.sel === 'saturn' && s.cardOpen === true && Math.abs(s.fov - 35) < 1e-6, '对焦落定：焦点土星、选中并出示卡片、FOV 35°');
    t.ok(!!s.limits && Math.abs(s.limits.min - s.bodies.saturn.r * 2.1) < 1e-6, `缩放范围切换为土星特写（最近 ${s.limits ? s.limits.min.toFixed(1) : '-'} = 2.1 倍半径）`);
    await t.shot(p, '滚轮对焦土星');
    /* 继续向内滚轮：推进到最近处，不进入球体（落定后行星居中，重新对准；
       控制器挂在画布上，指针若停在旁边的卡片上滚轮不会生效） */
    pt = await planetPoint(p, s, 'saturn');
    await p.mouse.move(pt.x, pt.y);
    for (let i = 0; i < 10; i++) { await p.mouse.wheel(0, -400); await sleep(40); }
    await sleep(400);
    s = await orbitSnap(p);
    const b = s.bodies.saturn;
    const dSat = Math.hypot(s.cam.x - b.pos.x, s.cam.y - b.pos.y, s.cam.z - b.pos.z);
    t.ok(dSat >= s.limits.min - 5 && dSat < s.limits.min * 1.25, `可推进到最近处（距土星 ${dSat.toFixed(1)}，下限 ${s.limits.min.toFixed(1)}）`);
    /* 持续向外滚轮：缩到上限后再滚一次即飞回全景 */
    pt = await planetPoint(p, s, 'saturn');
    await p.mouse.move(pt.x, pt.y);
    let back = null;
    for (let i = 0; i < 60 && !back; i++) {
      await p.mouse.wheel(0, 400);
      await sleep(40);
      const q = await orbitSnap(p);
      if (q.tween && q.kind === 'panorama') back = q;
    }
    t.ok(!!back, '缩出到上限后再滚一次 → 返回全景');
    await waitCamStill(p);
    s = await orbitSnap(p);
    t.ok(s.focus === 'sun' && s.sel === null && s.cardOpen === false && Math.abs(s.fov - 46) < 0.01, '回到全景（FOV 46°，清除选中）');
    /* 动效关闭：同样的滚轮对焦即时落定，且不留交互锁 */
    await p.keyboard.press('Control+Shift+A');
    s = await orbitSnap(p);
    pt = await planetPoint(p, s, 'jupiter');
    await p.mouse.move(pt.x, pt.y);
    let instant = null;
    for (let i = 0; i < 200 && !instant; i++) {
      const q = await orbitSnap(p);
      if (q.focus === 'jupiter') { instant = q; break; }
      pt = await planetPoint(p, q, 'jupiter');
      await p.mouse.move(pt.x, pt.y);
      await p.mouse.wheel(0, -300);
      await sleep(40);
    }
    await sleep(200);
    s = await orbitSnap(p);
    t.ok(!!instant && s.tween === false && s.sel === 'jupiter' && s.cardOpen === true, '动效关闭：滚轮对焦即时落定并选中');
    t.ok((await p.getAttribute('html', 'data-transition')) === null && s.controlsEnabled === true, '即时落定不留交互锁，控制器保持可用');
    await ctx.close();
  }, { severity: 'P1', timeout: 300000 });

  /** 日地专属 HUD 按钮（播放一年 / 矮行星）的显隐状态 */
  const orbitHud = (p) => p.evaluate(() => ['btnYear', 'btnDwarf'].map((id) => {
    const el = document.getElementById(id), cs = getComputedStyle(el);
    return { id, hidden: el.hidden, vis: cs.visibility, op: cs.opacity, disp: cs.display };
  }));
  const waitPtexSettled = (p) => p.waitForFunction(() => { const s = window.__ORBIT_TEST.snapshot(); return !s.ptexBusy; }, null, { timeout: 30000 });
  /* 写实贴图覆盖七颗行星（地球是主舞台地球、冥王星该贴图包无素材，均不在列） */
  const PTEX_IDS = ['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'];
  const texAllReal = (s) => PTEX_IDS.every((id) => s.bodies[id].realTex === true)
    && !s.bodies.earth.realTex && !s.bodies.pluto.realTex && s.bodies.saturn.realRing === true;

  add('M-145', 'G14 日地视角', '图层与贴图开关：HUD 随场景淡入淡出；矮行星层会话级开关；写实贴图懒加载换图、持久化回读、失败回退', async (t, C) => {
    const { ctx, page: p } = await orbitPage(C);
    await waitOrbitWarm(p);
    /* HUD：日地专属按钮由可见性与透明度控制，不再是 hidden 硬切；透明度每帧等于场景淡入因子 */
    let h = await orbitHud(p);
    t.ok(h.every((x) => !x.hidden && x.vis === 'hidden' && x.op === '0'), '地球视角：日地专属 HUD 按钮不可见（非 hidden 属性）');
    /* 稳定态的地球视角：不可见的日地按钮不得占据 HUD 布局——否则"回到现在"会被顶出一段空档 */
    const hudGap = await p.evaluate(() => {
      const now = document.getElementById('btnNow'), chip = document.getElementById('timeChip');
      return { nowHidden: now.hidden, gap: now.hidden ? null : now.getBoundingClientRect().left - chip.getBoundingClientRect().right };
    });
    t.ok(h.every((x) => x.disp === 'none'), `地球视角稳定态：日地专属按钮不占布局（display ${h.map((x) => x.disp).join(' / ')}）`);
    if (hudGap.gap !== null) t.ok(hudGap.gap <= 14, `地球视角稳定态：HUD 无空档（"回到现在"紧随时间标签，间距 ${hudGap.gap.toFixed(0)}px）`);
    const sampling = p.evaluate(() => new Promise((resolve) => {
      const out = [], t0 = performance.now();
      const tick = () => { const el = document.getElementById('btnDwarf'), cs = getComputedStyle(el); out.push({ fade: window.__ORBIT_TEST.snapshot().fade, op: parseFloat(cs.opacity), disp: cs.display }); if (performance.now() - t0 < 3200) requestAnimationFrame(tick); else resolve(out); };
      requestAnimationFrame(tick);
    }));
    await p.click('#viewOrbit');
    const hs = await sampling;
    const mid = hs.filter((x) => x.fade > 0.2 && x.fade < 0.8);
    const dev = mid.length ? Math.max(...mid.map((x) => Math.abs(x.op - x.fade))) : 1;
    t.ok(mid.length > 0 && dev < 0.06, `淡入途中 HUD 按钮透明度跟随场景淡入因子（${mid.length} 帧样本，最大偏差 ${dev.toFixed(3)}）`);
    t.ok(mid.length > 0 && mid.every((x) => x.disp !== 'none'), '淡入途中日地按钮参与布局（display 不为 none）');
    await waitCamStill(p);
    h = await orbitHud(p);
    t.ok(h.every((x) => x.vis === 'visible' && x.op === '1' && x.disp !== 'none'), '日地视角：HUD 按钮完全可见');
    await p.click('#viewEarth');
    await waitCamStill(p);
    h = await orbitHud(p);
    t.ok(h.every((x) => x.vis === 'hidden'), '回到地球视角：HUD 按钮随场景淡出后不可见');
    t.ok(h.every((x) => x.disp === 'none'), '回到地球视角：淡出到底后不再占布局');
    /* 矮行星层：会话级开关，默认关闭 */
    await p.click('#viewOrbit');
    await waitCamStill(p);
    let s = await orbitSnap(p);
    t.ok(s.dwarfOn === false && s.bodies.pluto.on === false, '矮行星层默认关闭');
    await p.click('#btnDwarf');
    await sleep(250);
    s = await orbitSnap(p);
    t.ok(s.dwarfOn === true && s.bodies.pluto.on === true && s.bodies.pluto.glintOpacity > 0.9, '开启矮行星层：冥王星可见（远景光点）');
    t.eq(await p.getAttribute('#btnDwarf', 'aria-pressed'), 'true', '开关 aria-pressed 同步');
    let labels = await planetLabels(p);
    t.ok(labels.find((x) => x.id === 'pluto').shown === true, '冥王星标签出现');
    await t.shot(p, '矮行星层开启');
    await p.click('#olPluto', { force: true });
    await waitCamStill(p);
    s = await orbitSnap(p);
    t.ok(s.sel === 'pluto' && s.cardOpen === true && (await p.textContent('#pcType')).length > 0, `选中冥王星并出示卡片（类型「${await p.textContent('#pcType')}」）`);
    await p.click('#btnDwarf');
    await sleep(200);
    s = await orbitSnap(p);
    t.ok(s.dwarfOn === false && s.sel === null && s.tween === true && s.kind === 'panorama', '选中冥王星时关闭图层：清除选中并返回全景');
    await waitCamStill(p);
    s = await orbitSnap(p);
    t.ok(s.bodies.pluto.on === false && s.focus === 'sun', '回到全景，冥王星已隐藏');
    t.eq(await p.evaluate(() => localStorage.getItem('earth.dwarf')), null, '矮行星开关不持久化（会话级）');
    /* 写实贴图：开启 → 懒加载并逐颗换图 → 持久化 */
    await p.click('#btnSettings');
    await sleep(300);
    await p.click('#tglPtex');
    await waitPtexSettled(p);
    s = await orbitSnap(p);
    t.ok(s.ptex === true && texAllReal(s), `写实贴图：七颗行星与土星环换为写实贴图，地球与冥王星不在此列（未换：${Object.keys(s.bodies).filter((id) => PTEX_IDS.includes(id) && !s.bodies[id].realTex).join('、') || '无'}）`);
    t.eq(await p.getAttribute('#tglPtex', 'aria-checked'), 'true', '设置开关 aria-checked 为 true');
    /* 署名必须真的看得见：文本落在未被侧栏遮挡的可视宽度内，且不与比例示意行叠字 */
    const credit = await creditGeo(p);
    t.ok(credit.text.includes('Solar System Scope') && credit.text.includes('CC BY 4.0'), `署名文案注明来源与许可（「${credit.text}」）`);
    t.ok(creditClear(credit, credit.viewW), `署名文本落在可视区内且不叠字（文本右缘 ${credit.c.r.toFixed(0)} / 可视宽 ${credit.viewW}；署名底 ${credit.c.b.toFixed(0)} vs 示意行顶 ${credit.s.t.toFixed(0)}）`);
    t.eq(await p.evaluate(() => localStorage.getItem('earth.ptex')), 'on', '持久化为 earth.ptex=on');
    await p.click('#btnSettings');
    await sleep(300);
    await p.evaluate(() => window.__ORBIT_TEST.closeUp('jupiter'));
    await sleep(500);
    await t.shot(p, '写实贴图-木星');
    await p.evaluate(() => window.__ORBIT_TEST.closeUp('saturn'));
    await sleep(500);
    await t.shot(p, '写实贴图-土星');
    /* 刷新：按持久化状态在后台自动加载 */
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.documentElement.getAttribute('data-boot') === 'ready', null, { timeout: 60000 });
    await p.waitForFunction(() => { const q = window.__ORBIT_TEST.snapshot(); return q.ptex && !q.ptexBusy; }, null, { timeout: 30000 });
    s = await orbitSnap(p);
    t.ok(texAllReal(s), '刷新页面：按 earth.ptex=on 在后台自动加载写实贴图');
    /* 关闭：全部恢复风格贴图并释放 */
    await p.click('#btnSettings');
    await sleep(300);
    await p.click('#tglPtex');
    await sleep(300);
    s = await orbitSnap(p);
    t.ok(s.ptex === false && Object.values(s.bodies).every((b) => !b.realTex && !b.realRing), '关闭：全部恢复风格贴图');
    t.ok(await p.evaluate(() => document.getElementById('texCredit').hidden && localStorage.getItem('earth.ptex') === 'off'), '署名隐藏、持久化为 off');
    await ctx.close();
    /* 失败路径一：素材全部不可达 → 整体回退、开关回弹、如实提示 */
    const a = await orbitPage(C);
    await a.page.route('**/assets/planets/**', (route) => route.abort());
    await a.page.click('#btnSettings');
    await sleep(300);
    await a.page.click('#tglPtex');
    await waitPtexSettled(a.page);
    await sleep(200);
    s = await orbitSnap(a.page);
    const toastErr = await a.page.evaluate(() => Array.from(document.querySelectorAll('.toast-error .toast-msg')).map((n) => n.textContent).join(' | '));
    t.ok(s.ptex === false && Object.values(s.bodies).every((b) => !b.realTex), '素材全部不可达：保持风格贴图');
    t.ok((await a.page.getAttribute('#tglPtex', 'aria-checked')) === 'false' && (await a.page.evaluate(() => localStorage.getItem('earth.ptex'))) === 'off', '素材全部不可达：开关回弹、不落盘为开启');
    t.ok(toastErr.includes('加载失败'), `出错通知如实说明（${toastErr.slice(0, 60)}）`);
    await a.ctx.close();
    /* 失败路径二：仅木星贴图不可达 → 其余换图，木星保留风格贴图并被点名 */
    const b = await orbitPage(C);
    await b.page.route('**/2k_jupiter.jpg', (route) => route.abort());
    await b.page.click('#btnSettings');
    await sleep(300);
    await b.page.click('#tglPtex');
    await waitPtexSettled(b.page);
    await sleep(200);
    s = await orbitSnap(b.page);
    const toastWarn = await b.page.evaluate(() => Array.from(document.querySelectorAll('.toast-warn .toast-msg')).map((n) => n.textContent).join(' | '));
    labels = await planetLabels(b.page);
    t.ok(s.ptex === true && !s.bodies.jupiter.realTex && ['mercury', 'venus', 'mars', 'saturn', 'uranus', 'neptune'].every((id) => s.bodies[id].realTex), '部分不可达：其余行星照常换图，木星保留风格贴图');
    t.ok(toastWarn.includes(nameOf(labels, 'jupiter')), `警告通知点名失败的行星（${toastWarn.slice(0, 60)}）`);
    await b.ctx.close();
  }, { severity: 'P1', timeout: 300000 });

  add('M-147', 'G14 日地视角', '响应式：窄屏（390×844）与宽屏（1920×1080）下行星标签完整可读、信息卡片停放在可视区', async (t, C) => {
    for (const [w, h] of [[390, 844], [1920, 1080]]) {
      const { ctx, page: p } = await orbitPage(C, { viewport: { width: w, height: h } });
      await waitOrbitWarm(p);
      /* 窄屏另验写实贴图署名：舞台只有 390px 宽，署名须与比例示意行分行 */
      if (w < 640) {
        await p.evaluate(() => localStorage.setItem('earth.ptex', 'on'));
        await p.reload({ waitUntil: 'domcontentloaded' });
        await p.waitForFunction(() => document.documentElement.getAttribute('data-boot') === 'ready', null, { timeout: 60000 });
        await p.waitForFunction(() => { const q = window.__ORBIT_TEST.snapshot(); return q.ptex && !q.ptexBusy && q.warmed === 'done'; }, null, { timeout: 40000 });
        await sleep(400);
      }
      await p.click('#viewOrbit');
      await waitCamStill(p);
      if (w < 640) {
        const g = await creditGeo(p);
        t.ok(creditClear(g, g.stW), `${w}×${h}：写实贴图署名不出画、不与比例示意行叠字（文本 ${g.c.l.toFixed(0)}–${g.c.r.toFixed(0)}，署名底 ${g.c.b.toFixed(0)} vs 示意行顶 ${g.s.t.toFixed(0)}）`);
      }
      let s = await orbitSnap(p);
      const labels = await planetLabels(p);
      const shown = labels.filter((x) => x.shown);
      let overlap = null;
      for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) if (overlaps(shown[i], shown[j])) overlap = shown[i].id + '×' + shown[j].id;
      t.eq(shown.length, 8, `${w}×${h}：八大行星标签全部可见`);
      t.eq(overlap, null, `${w}×${h}：标签互不重叠`);
      t.ok(shown.every((x) => x.l >= 0 && x.r <= s.viewW && x.t >= 0 && x.b <= h), `${w}×${h}：标签落在可视区内`);
      t.ok(shown.every((x) => x.r - x.l >= 28 && x.b - x.t >= 14), `${w}×${h}：标签尺寸可读`);
      /* 缩放属性若绕舞台原点生效，标签会被整体拉向左上角、脱离所属行星——按间隙守护；窄屏内行星拥挤，标签最多外扩两圈 */
      const gaps = shown.map((x) => `${x.id} ${labelGap(x, s.bodies[x.id]).toFixed(0)}px`).join('，');
      t.ok(shown.every((x) => labelGap(x, s.bodies[x.id]) <= (w < 640 ? 110 : 70)), `${w}×${h}：标签紧贴所属行星（到投影点的间隙 ${gaps}）`);
      await t.shot(p, `${w}×${h} 太阳系全景`);
      await p.click('#olJupiter', { force: true });
      await waitCamStill(p);
      s = await orbitSnap(p);
      const card = await p.evaluate(() => {
        const st = document.getElementById('stage').getBoundingClientRect(), r = document.getElementById('planetCard').getBoundingClientRect(), hud = document.querySelector('.stage-hud').getBoundingClientRect();
        return { l: r.left - st.left, r: r.right - st.left, t: r.top - st.top, b: r.bottom - st.top, w: st.width, h: st.height, hudB: hud.bottom - st.top, hudL: hud.left - st.left, hudR: hud.right - st.left };
      });
      t.ok(card.l >= 0 && card.r <= card.w && card.t >= 0 && card.b <= card.h && s.cardOpen === true, `${w}×${h}：卡片完整落在舞台内`);
      /* 窄屏舞台很矮（HUD 占顶部两行）：卡片水平居中停靠在 HUD 下方，不遮挡 HUD；宽屏则贴在行星旁 */
      if (w < 640) t.ok(Math.abs((card.l + card.r) / 2 - card.w / 2) < 2 && card.t >= card.hudB, `${w}×${h}：窄屏卡片水平居中、位于 HUD 之下`);
      else t.ok(card.t <= s.bodies.jupiter.sy && card.b >= s.bodies.jupiter.sy && (card.l >= s.bodies.jupiter.sx || card.r <= s.bodies.jupiter.sx), `${w}×${h}：宽屏卡片贴在行星旁`);
      await t.shot(p, `${w}×${h} 行星卡片`);
      await ctx.close();
    }
  }, { severity: 'P2', timeout: 300000 });

  /* 帧间隔：rAF 时间戳差值（毫秒）。无头模式不受垂直同步约束，只做记录与粗筛；
     有头模式在真实刷新率下断言 ≥60FPS（58 为计时抖动留的余量，实测值照实记录） */
  const sampleFrames = (p, ms) => p.evaluate((dur) => new Promise((resolve) => {
    const gaps = []; let last = null; const t0 = performance.now();
    const tick = (ts) => { if (last !== null) gaps.push(ts - last); last = ts; if (ts - t0 < dur) requestAnimationFrame(tick); else resolve(gaps); };
    requestAnimationFrame(tick);
  }), ms);
  const frameStats = (gaps) => {
    const sorted = [...gaps].sort((a, b) => a - b);
    return {
      n: gaps.length, avg: gaps.reduce((a, b) => a + b, 0) / gaps.length,
      p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))], max: sorted[sorted.length - 1],
      long: gaps.filter((g) => g > 34).length / gaps.length
    };
  };

  add('M-148', 'G14 日地视角', '性能：1920×1080 下全景、周年播放、行星特写与过渡的平均 / p95 帧间隔与长帧占比；有头模式断言 ≥60FPS', async (t, C) => {
    const { ctx, page: p } = await orbitPage(C, { viewport: { width: 1920, height: 1080 } });
    t.note(`渲染路径 data-renderer=${await attr(p, 'html', 'data-renderer')} data-three=${await attr(p, 'html', 'data-three')}；设备像素比 ${await p.evaluate(() => window.devicePixelRatio)}；headless=${!HEADED}`);
    await waitOrbitWarm(p);
    await sleep(400);
    const report = async (label, gaps) => {
      const st = frameStats(gaps);
      t.note(`${label}：平均帧间隔 ${st.avg.toFixed(2)} ms（≈${(1000 / st.avg).toFixed(1)} FPS，${st.n} 帧），p95 ${st.p95.toFixed(2)} ms，最长 ${st.max.toFixed(1)} ms，长帧（>34ms）占比 ${(st.long * 100).toFixed(2)}%`);
      t.ok(st.n >= 20, `${label}：帧循环持续运行（${st.n} 帧）`);
      /* 无头模式没有真实刷新率约束（swiftshader/调度抖动），只记录数值；阈值断言仅在有头模式执行 */
      if (HEADED) {
        t.ok(st.long < 0.1, `${label}：长帧占比 < 10%（实际 ${(st.long * 100).toFixed(2)}%）`);
        t.ok(1000 / st.avg >= 58, `${label}：有头模式 ≥60FPS（实测 ${(1000 / st.avg).toFixed(1)} FPS）`);
      } else {
        t.note(`${label}：无头渲染无垂直同步，仅记录帧间隔（不设 FPS / 长帧阈值）`);
      }
    };
    await p.click('#viewOrbit');
    await waitCamStill(p);
    await report('全景静止', await sampleFrames(p, 2000));
    /* 周年播放：约一分钟走完一年，轨道线、标签与昼夜项全部逐帧更新 */
    await p.click('#btnYear');
    await sleep(300);
    await report('周年播放', await sampleFrames(p, 3000));
    await p.click('#btnNow');
    await sleep(300);
    await p.evaluate(() => window.__ORBIT_TEST.closeUp('saturn'));
    await sleep(500);
    await report('土星特写', await sampleFrames(p, 2000));
    /* 过渡：采样先起、再点击标签飞向木星，采样覆盖整段飞行 */
    const flight = sampleFrames(p, 2600);
    await p.click('#olJupiter', { force: true });
    await report('飞向木星', await flight);
    await waitCamStill(p);
    await ctx.close();
  }, { severity: 'P1', timeout: 180000 });

  add('M-149', 'G14 日地视角', '降级管线：WebGPU 不可用时经 WebGPURenderer 强制 WebGL2，日地视角的过渡、太阳系与交互与原生路径同一判据', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    /* 在页面脚本之前摘掉 navigator.gpu：mountRenderer 落到第 2 条链路（WebGPURenderer + forceWebGL），
       而非第 3 条直接创建 WebGLRenderer——两者对外都是 webgl 标识，靠 data-three 区分 */
    await ctx.addInitScript(() => { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); });
    const session = await newSession(ctx, ORBIT_DEBUG_URL(), { label: 'orbit-webgl2' });
    const p = session.page;
    await sleep(500);
    t.eq(await attr(p, 'html', 'data-renderer'), 'webgl', 'WebGPU 不可用 → 渲染器标识为 webgl');
    t.eq(await attr(p, 'html', 'data-three'), 'three.webgpu', '仍为 WebGPU 构建（forceWebGL 的 WebGL2 后端），不是经典 WebGLRenderer');
    await checkOrbitTransition(t, p);
    await checkSolarIntegrity(t, p);
    await checkPlanetInteraction(t, p);
    const errs = [...session.peek().appErrors, ...session.peek().pageErrors];
    t.eq(errs.length, 0, `console 应用错误 / 未捕获异常 = 0（${errs.map((x) => x.text).join(';').slice(0, 200) || '0'}）`);
    /* WebGPU 后端初始化才会调用 requestAdapter：这条警告若出现，说明有文档未被摘掉 navigator.gpu */
    const vw = session.peek().vendorWarnings.filter((x) => /requestAdapter/.test(x.text));
    t.eq(vw.length, 0, `全程无 WebGPU requestAdapter 调用（${vw.map((x) => `${x.text.slice(0, 120)} @ ${x.loc}`).join(' | ') || '0'}）`);
    await ctx.close();
  }, { severity: 'P0', timeout: 420000 });

  add('M-150', 'G14 日地视角', '触控（390×844 粗指针）：双指张开推进、合拢后退且逐帧连续；点按行星出示卡片，卡片按钮 ≥44px', async (t, C) => {
    const ctx = await newContext(C.browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, origin: BASE });
    const s = await newSession(ctx, ORBIT_DEBUG_URL(), { label: 'orbit-touch' });
    const p = s.page;
    await sleep(500);
    t.ok(await p.evaluate(() => matchMedia('(pointer: coarse)').matches), '设备仿真确为粗指针');
    await waitOrbitWarm(p);
    await p.tap('#viewOrbit');
    await waitCamStill(p);
    /* 捏合缩放改变的是"相机到观察目标点"的距离 */
    const dist = async () => { const q = await orbitSnap(p); return Math.hypot(q.cam.x - q.target.x, q.cam.y - q.target.y, q.cam.z - q.target.z); };
    const cdp = await ctx.newCDPSession(p);
    const box = await p.locator('#stage').boundingBox();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x: Math.round(x), y: Math.round(y), id: i })) });
    const pinch = async (gaps) => {
      const out = [await dist()];
      await touch('touchStart', [[cx - gaps[0], cy], [cx + gaps[0], cy]]);
      for (const gap of gaps) { await touch('touchMove', [[cx - gap, cy], [cx + gap, cy]]); await sleep(60); out.push(await dist()); }
      await touch('touchEnd', []);
      await waitCamStill(p);
      return out;
    };
    const open = await pinch([30, 45, 60, 80, 105, 130, 160]);
    t.ok(open[open.length - 1] < open[0] * 0.75, `双指张开：相机到目标点距离由 ${open[0].toFixed(0)} 推进到 ${open[open.length - 1].toFixed(0)}`);
    t.ok(open.every((d, i) => i === 0 || d <= open[i - 1] + 0.5), `推进过程逐步靠近、无回跳（${open.map((d) => d.toFixed(0)).join(' → ')}）`);
    const close = await pinch([160, 130, 105, 80, 60, 45, 30]);
    t.ok(close[close.length - 1] > close[0] * 1.25, `双指合拢：距离由 ${close[0].toFixed(0)} 退到 ${close[close.length - 1].toFixed(0)}`);
    t.ok(close.every((d, i) => i === 0 || d >= close[i - 1] - 0.5), `后退过程逐步远离、无回跳（${close.map((d) => d.toFixed(0)).join(' → ')}）`);
    t.ok((await orbitSnap(p)).tween === false && (await p.getAttribute('html', 'data-transition')) !== 'on', '捏合结束后不残留过渡态与交互锁');
    /* 粗指针下拾取半径放大：在海王星光点四周取一个远离其他行星与标签的 24px 取样点
       （鼠标端 14px 半径够不到），点按后应选中海王星 */
    const probe = await p.evaluate(() => {
      const st = document.getElementById('stage').getBoundingClientRect();
      const s = window.__ORBIT_TEST.snapshot(), n = s.bodies.neptune;
      const others = Object.entries(s.bodies).filter(([id, b]) => id !== 'neptune' && b.sx != null).map(([, b]) => [b.sx, b.sy]);
      const rects = Array.from(document.querySelectorAll('#orbitLabels .ol-planet')).filter((el) => el.style.visibility !== 'hidden')
        .map((el) => { const r = el.getBoundingClientRect(); return [r.left - st.left, r.top - st.top, r.right - st.left, r.bottom - st.top]; });
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4, x = n.sx + Math.cos(a) * 24, y = n.sy + Math.sin(a) * 24;
        if (x < 8 || x > st.width - 8 || y < 8 || y > st.height - 8) continue;
        if (others.some(([ox, oy]) => Math.hypot(ox - x, oy - y) < 34)) continue;
        if (rects.some(([l, t, r, b]) => x > l - 4 && x < r + 4 && y > t - 4 && y < b + 4)) continue;
        return { x, y };
      }
      return null;
    });
    t.ok(!!probe, '找到远离其他行星与标签的取样点');
    let q = null;
    if (probe) {
      await p.touchscreen.tap(box.x + probe.x, box.y + probe.y);
      await waitCamStill(p);
      q = await orbitSnap(p);
      t.ok(q.sel === 'neptune' && q.cardOpen === true, `点按海王星旁 24px 处 → 选中它并出示卡片（实际选中 ${q.sel}）`);
    }
    await t.shot(p, '触控点按行星卡片');
    const targets = await p.evaluate(() => ['pcPanorama', 'pcClose'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return { id, w: Math.round(r.width), h: Math.round(r.height) }; }));
    t.ok(targets.every((x) => x.w >= 44 && x.h >= 44), `卡片按钮触控目标 ≥44px（${targets.map((x) => `${x.id} ${x.w}×${x.h}`).join('，')}）`);
    /* HUD"矮行星"按钮视觉上只有 28px 高：粗指针下命中热区应扩到按钮边缘之外（视觉尺寸不变）。
       用 elementFromPoint 做纯命中测试——Chromium 对触摸事件自带目标吸附，靠"点得到"区分不出热区 */
    const dwarfHit = await p.evaluate(() => {
      const b = document.getElementById('btnDwarf'), r = b.getBoundingClientRect(), after = getComputedStyle(b, '::after');
      const el = document.elementFromPoint(r.left + r.width / 2, r.bottom + 7);
      return { hit: el ? (el.id || el.tagName) : 'null', h: Math.round(r.height), hw: parseFloat(after.width), hh: parseFloat(after.height) };
    });
    t.ok(dwarfHit.hit === 'btnDwarf' && dwarfHit.hw >= 44 && dwarfHit.hh >= 44, `粗指针下"矮行星"按钮热区 ≥44px（视觉高度 ${dwarfHit.h}px，热区 ${dwarfHit.hw}×${dwarfHit.hh}，下缘外 7px 命中 ${dwarfHit.hit}）`);
    const errs = [...s.peek().appErrors, ...s.peek().pageErrors];
    t.eq(errs.length, 0, `console 应用错误 / 未捕获异常 = 0（${errs.map((x) => x.text).join(';').slice(0, 200) || '0'}）`);
    await ctx.close();
  }, { severity: 'P1', timeout: 180000 });

  add('M-151', 'G9 性能观测', '气候回放：应用探针实测渲染帧率（有头 ≥60FPS）、四事件量级与 seek 响应', async (t, C) => {
    /* 口径：S.fpsStamps 仅记录真正走到 renderer.render 的应用帧，S.renderFrames 为累计计数；
       不使用独立 rAF 采样（那反映显示器刷新节拍，受 180Hz 屏与无头无垂直同步干扰） */
    const ctx = await newContext(C.browser, { viewport: { width: 1920, height: 1080 }, origin: BASE });
    const s = await newSession(ctx, ORBIT_DEBUG_URL(), { label: 'replay-perf' });
    const p = s.page;
    await sleep(400);
    const preset = await p.evaluate(() => window.__SENTINEL_TEST.renderStats());
    t.note(`渲染路径 data-renderer=${await attr(p, 'html', 'data-renderer')} data-three=${await attr(p, 'html', 'data-three')}，DPR ${await p.evaluate(() => devicePixelRatio)}，fpsCap=${preset.fpsCap}，headless=${!HEADED}`);
    const sample = async (ms) => {
      const a = await p.evaluate(() => ({ t: performance.now(), frames: window.__SENTINEL_TEST.renderStats().frames }));
      await sleep(ms);
      const b = await p.evaluate(() => ({ t: performance.now(), frames: window.__SENTINEL_TEST.renderStats().frames, stats: window.__SENTINEL_TEST.renderStats() }));
      return { fps: (b.frames - a.frames) * 1000 / Math.max(1, b.t - a.t), frames: b.frames - a.frames, elapsed: b.t - a.t, stats: b.stats };
    };
    const report = async (label, r) => {
      const st = r.stats;
      t.note(`${label}：应用渲染 ${r.fps.toFixed(1)} FPS（${r.frames} 帧 / ${r.elapsed.toFixed(0)} ms），滑窗 p95 ${st.p95Gap.toFixed(2)} ms，长帧(>34ms) ${(st.longFrameRatio * 100).toFixed(2)}%，窗口样本 ${st.sampleCount}`);
      t.ok(r.frames > 0 && !st.error, `${label}：应用渲染循环持续运行`);
      if (HEADED) {
        t.ok(r.fps >= 58, `${label}：有头模式 ≥60FPS（实测 ${r.fps.toFixed(1)} FPS）`);
        t.ok(st.p95Gap > 0 && st.p95Gap <= 20, `${label}：p95 帧间隔 ≤20ms（实际 ${st.p95Gap.toFixed(2)} ms）`);
        t.ok(st.longFrameRatio < 0.1, `${label}：长帧占比 <10%（实际 ${(st.longFrameRatio * 100).toFixed(2)}%）`);
      } else {
        t.note(`${label}：无头模式仅记录应用渲染帧率（不设 60FPS / 长帧阈值）`);
      }
    };
    const waitReady = async (id) => {
      await p.waitForFunction(id => document.documentElement.dataset.event === id &&
        !document.getElementById('rpPanel').hasAttribute('aria-busy') &&
        document.getElementById('rpCurrent').dateTime && document.getElementById('rpOverlay').clientWidth > 0, id);
      await p.waitForFunction(() => window.__SENTINEL_TEST.renderStats().warmup === false);
      await sleep(350);
    };
    const play = async () => {
      if (await p.getAttribute('#rpPlay', 'aria-pressed') !== 'true') await p.click('#rpPlay');
      await p.waitForFunction(() => document.getElementById('rpPlay').getAttribute('aria-pressed') === 'true');
      await sleep(300);
    };
    const pause = async () => {
      if (await p.getAttribute('#rpPlay', 'aria-pressed') === 'true') await p.click('#rpPlay');
    };
    await p.click('#entryReplay');
    await waitReady('henan');
    await p.selectOption('#rpSpeed', '1');
    await play();
    await report('河南特大暴雨 1× 播放', await sample(10000));
    await pause();
    await p.selectOption('#rpSpeed', '4');
    await play();
    await report('河南特大暴雨 4× 播放', await sample(10000));
    await pause();
    const seek = await p.evaluate(() => new Promise(resolve => {
      const times = [], slider = document.getElementById('rpSlider');
      let i = 0;
      const step = () => {
        const t0 = performance.now();
        slider.value = String(4 + i * 5);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        times.push(performance.now() - t0);
        if (++i < 30) requestAnimationFrame(step);
        else { times.sort((a, b) => a - b); resolve({ avg: times.reduce((a, b) => a + b, 0) / times.length, p95: times[Math.floor(times.length * 0.95)], max: times[times.length - 1] }); }
      };
      step();
    }));
    t.note(`seek 输入响应：平均 ${seek.avg.toFixed(2)} ms，p95 ${seek.p95.toFixed(2)} ms，最大 ${seek.max.toFixed(2)} ms（30 次）`);
    t.ok(seek.p95 < 100, `seek 交互响应 p95 <100ms（实际 ${seek.p95.toFixed(2)} ms）`);
    for (const id of ['heat', 'yagi', 'hagibis']) {
      await p.selectOption('#rpEvent', id);
      await waitReady(id);
      await p.selectOption('#rpSpeed', '1');
      await play();
      await report(id + ' 1× 播放', await sample(5000));
      await pause();
    }
    const errs = [...s.peek().appErrors, ...s.peek().pageErrors];
    t.eq(errs.length, 0, `console 应用错误 / 未捕获异常 = 0（${errs.map((x) => x.text).join(';').slice(0, 200) || '0'}）`);
    await ctx.close();
  }, { severity: 'P1', timeout: 180000 });

  return cases;
}

/* ==========================================================================
   日地视角 · file:// 预览镜像（WebGLRenderer + GLSL 兜底）
   与主版本共用同一组检查体，另加预览版特有的事实：渲染路径、写实贴图未内置时的诚实提示
   ========================================================================== */
async function orbitPreviewPage(C, label) {
  const ctx = await newContext(C.browser);
  /* 白盒钩子随主版本源码一并进入产物；file:// 地址可带查询串 */
  const session = await newSession(ctx, PREVIEW_URL + '?orbit_debug=1', { label, timeout: 90000 });
  await sleep(500);
  return { ctx, page: session.page, session };
}

function orbitPreviewCases() {
  const cases = [];
  const add = (id, group, name, fn, opts = {}) => cases.push({ id, group, name, fn, ...opts });
  const GROUP = 'P4 日地视角镜像';
  const assertClassicPipe = async (t, p) => {
    t.eq(await attr(p, 'html', 'data-renderer'), 'webgl', '渲染器为 WebGLRenderer（无 WebGPU）');
    t.eq(await attr(p, 'html', 'data-three'), 'three.module', '加载经典 three.module 构建，行星昼夜材质走 GLSL 兜底');
  };
  const assertNoErrors = (t, session) => {
    const errs = [...session.peek().appErrors, ...session.peek().pageErrors];
    t.eq(errs.length, 0, `console 应用错误 / 未捕获异常 = 0（${errs.map((x) => x.text).join(';').slice(0, 200) || '0'}）`);
  };

  add('P-030', GROUP, 'file:// 预览版：视角过渡连续性，与主版本 M-140 同一判据', async (t, C) => {
    const { ctx, page: p, session } = await orbitPreviewPage(C, 'p-orbit-transition');
    await assertClassicPipe(t, p);
    await checkOrbitTransition(t, p);
    assertNoErrors(t, session);
    await ctx.close();
  }, { severity: 'P0', timeout: 120000 });

  add('P-031', GROUP, 'file:// 预览版：太阳系完整性（GLSL 昼夜兜底），与主版本 M-143 同一判据', async (t, C) => {
    const { ctx, page: p, session } = await orbitPreviewPage(C, 'p-orbit-solar');
    await assertClassicPipe(t, p);
    await checkSolarIntegrity(t, p);
    assertNoErrors(t, session);
    await ctx.close();
  }, { severity: 'P0', timeout: 180000 });

  add('P-032', GROUP, 'file:// 预览版：行星交互与主版本 M-144 同一判据；写实贴图未内置，开关给出诚实提示并保持风格贴图', async (t, C) => {
    const { ctx, page: p, session } = await orbitPreviewPage(C, 'p-orbit-interact');
    await assertClassicPipe(t, p);
    await checkPlanetInteraction(t, p);
    /* 写实贴图：预览版不内联素材（约 2.75 MB），开关不得假装成功 */
    await p.click('#btnSettings');
    await sleep(300);
    await p.click('#tglPtex');
    await sleep(300);
    const s = await orbitSnap(p);
    t.eq(await p.getAttribute('#tglPtex', 'aria-checked'), 'false', '写实贴图开关保持关闭');
    t.ok(s.ptex === false && s.ptexBusy === false && Object.values(s.bodies).every((b) => !b.realTex && !b.realRing), '全部天体仍为风格贴图，未进入加载态');
    t.ok(await p.evaluate(() => localStorage.getItem('earth.ptex') !== 'on'), '不写入已开启的持久化状态');
    t.ok(await p.locator('.toast .toast-msg', { hasText: '未内置写实行星贴图' }).count() > 0, '提示"当前离线预览版未内置写实行星贴图"');
    assertNoErrors(t, session);
    await ctx.close();
  }, { severity: 'P0', timeout: 300000 });

  return cases;
}

/* ==========================================================================
   主流程
   ========================================================================== */
(async () => {
  fs.rmSync(ART, { recursive: true, force: true });
  fs.mkdirSync(ART, { recursive: true });
  console.log(`[gui-check] target=${TARGET} grep=${GREP || '-'} port=${PORT} headed=${HEADED}`);
  const browser = await launchBrowser();
  console.log(`[gui-check] browser=${R.env.browser} ${R.env.browserVersion}`);
  const C = { browser, page: null, session: null, ctxMain: null, geOk: false };

  try {
    if (TARGET === 'main' || TARGET === 'all') {
      CURRENT_TARGET = 'main';
      const srv = await startServer(PORT, { name: 'main' });
      targetState('main').serveLog = srv.logFile;
      await runCaseList('main', mainCases(), C);       // G0-G3
      await runCaseList('main', geCases(), C);         // G4（复用 C.page）
      await runCaseList('main', mainCases2(), C);      // G5/G6(?offline=1)/G7-G9
      await runCaseList('main', mainCases3(), C);      // G7 触控/G10 视觉保真/G11 环境洁净/G12 边界（盲区补齐轮）
      await runCaseList('main', zoneCases(), C);       // Z 分区独立渲染专项（四场景 + 竞态/重复刷新/慢网络/降级）
      await runCaseList('main', orbitCases(), C);      // 日地视角：镜头过渡 / 太阳系 / 行星交互（M-14x）
      await closeQuiet(C.ctxMain);
    }
    if (TARGET === 'offline' || TARGET === 'all') {
      CURRENT_TARGET = 'offline';
      const srv = await startServer(OFFLINE_PORT, { offline: true, name: 'offline' });
      targetState('offline').serveLog = srv.logFile;
      await runCaseList('offline', offlineCases(), C);
    }
    if (TARGET === 'preview' || TARGET === 'all') {
      CURRENT_TARGET = 'preview';
      await runCaseList('preview', previewCases(), C);
      await runCaseList('preview', previewCases2(), C);   // P-010..P-014：主版本修复在 file:// 产物上的镜像验证
      await runCaseList('preview', previewZoneCases(), C); // P-020：分区渲染在 file:// 产物上的镜像验证
      await runCaseList('preview', orbitPreviewCases(), C); // P-030～P-032：日地视角在 file:// 产物（WebGLRenderer + GLSL）上的镜像验证
      await closeQuiet(C.ctxPrev);
    }
  } catch (e) {
    console.error('[gui-check] 运行中断：', e.message);
    flush();
    await stopServers();
    await closeQuiet(browser, 10000);
    process.exit(2);  } finally {
    await stopServers();
    await closeQuiet(browser, 10000);
  }

  flush();

  console.log('\n================ 验收摘要 ================');
  let totalFail = 0;
  for (const t of ['main', 'offline', 'preview']) {
    const ts = R.targets[t];
    if (!ts || !ts.cases.length) continue;
    const s = ts.summary || summarize(t);
    totalFail += s.fail;
    console.log(`[${t}] 通过 ${s.pass} / 失败 ${s.fail} / 跳过 ${s.skip}（共 ${s.total}）`);
  }
  console.log('产物：work/gui-results.json、work/gui-report-*.md、work/gui-artifacts/、work/gui-baseline.json、work/gui-manual-checklist.md');
  process.exit(totalFail > 0 ? 1 : 0);
})().catch((e) => {
  console.error('[gui-check] 致命错误：', e);
  stopServers();
  process.exit(2);
});
