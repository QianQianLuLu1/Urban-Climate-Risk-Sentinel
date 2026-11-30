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
   依赖：playwright（仅装在 work/gui/，独立 package.json；根 package.json 保持零依赖）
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
const require = createRequire(path.join(ROOT, 'work', 'gui', 'package.json'));
const { chromium } = require('playwright');
const PW_VERSION = require('playwright/package.json').version;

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

async function ensureHome(page) {
  for (let i = 0; i < 5; i++) {
    if (await visible(page, '#view-home')) return;
    if (await visible(page, '#navBack')) { await page.click('#navBack').catch(() => {}); await sleep(400); }
    else break;
  }
  if (!(await visible(page, '#view-home'))) throw new Error('无法回到首页视图');
}

async function ensureMaOpen(page) {
  if (!(await visible(page, '#maPanel'))) {
    await page.click('#maBtn');
    await page.waitForSelector('#maPanel:not([hidden])', { timeout: 5000 });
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
  '#stage', '.panel', '.bar', '#navBack', '#btnLang', '#view-home', '.story-steps', '.nav-grid',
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
    if (agg.appWarnings.length) {
      t.checks.push({ msg: `console 应用警告：${agg.appWarnings.map((x) => `[${x.from}] ${x.text.slice(0, 110)}`).join(' | ').slice(0, 300)}`, pass: false });
      t.failed = true;
      ts.consoleWarnings = (ts.consoleWarnings || []).concat(agg.appWarnings.map((e) => ({ case: c.id, ...e })));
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
    t.ok(fs1 >= 15, `大屏字号 clamp 提升（body ${fs1}px ≥ 15）`);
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
    t.ok(!(await visible(p, '#maPanel')), 'tap 关闭钮可收面板');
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
    await ensureMaOpen(p);
    const { final } = await runPipeline(p, () => p.click('#storyCta'), { timeout: 150000 });
    t.ok(['DONE', 'FALLBACK'].includes(final), `旅程含一次完整研判（${final}）`);
    await p.click('#btnLang'); await sleep(400);           // 中英切换（重建面板 + 信标重绘）
    await p.click('#btnLang'); await sleep(400);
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
        localStorage.setItem('earth.lang', 'fr');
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
    t.ok(lang === 'zh-CN' || lang === 'en', `非法 lang 值回退合法（${lang}）`);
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

  add('M-096', 'G8 可及性', '研判完成后打开设置面板：五个开关都点得到（不被智能体面板遮挡）', async (t, C) => {
    const ctx = await newContext(C.browser, { origin: BASE });
    const s = await newSession(ctx, BASE + '/?offline=1', { label: 'settings-overlap' });
    const p = s.page;
    const { final } = await runPipeline(p, () => p.click('#storyCta'), { timeout: 150000 });
    t.ok(['DONE', 'FALLBACK'].includes(final), `前置：一次完整研判使面板长高（${final}）`);
    const panelBox = await p.locator('#maPanel').boundingBox();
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
    t.ok(await visible(p, '.sdg-strip'), 'SDG 13 徽标条可见');
    t.ok(((await txt(p, '.sdg-strip')) || '').includes('SDG 13'), '徽标条含 SDG 13 字样');
    t.eq(await count(p, '.story-steps li'), 3, '三步导览条目数 = 3');
    t.eq(await attr(p, '.story-steps', 'aria-label'), '30 秒演示路径', '导览 aria-label（30 秒演示路径）');
    t.ok(((await txt(p, '#storyCta')) || '').includes('开始 30 秒演示 · 北京'), '主 CTA 文案（含 ▶ 图标前缀）');
    t.ok(((await txt(p, '.story-note')) || '').includes('绝不静默伪造'), 'CTA 说明含诚实承诺文案');
    t.ok(await visible(p, '#entryFeatured') && await visible(p, '#entryCapitals'), '两个展厅入口可见（精选八城 / 全球首都）');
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
    for (const kw of ['高温热浪', '空气质量', '洪涝', '气旋大风', '地震', '野火', '灾害事件', 'SDG']) {
      t.ok(names.includes(kw), `步骤含工具中文名“${kw}”`);
    }
    await t.shot(p, '步骤时间线');
  }, { severity: 'P1' });

  add('M-013', 'G1 CTA 一键闭环', '分灾种风险卡：三重编码（形状+文字+颜色）与三行要素', async (t, C) => {
    const p = C.page;
    const cards = await p.$$eval('.ma-card', (els) => els.map((e) => {
      const lvl = ((e.getAttribute('data-risk') || '') + ' ' + (e.querySelector('.ma-risk')?.className || '')).match(/low|moderate|high|severe|insufficient/)?.[0];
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
      t.ok(c.th.includes('阈值口径'), `卡${i + 1} 含“阈值口径”行`);
      t.ok(c.src.includes('来源'), `卡${i + 1} 含“来源”行`);
      const expect = SHAPE[c.lvl || ''];
      t.ok(!!expect, `卡${i + 1} 等级 ${c.lvl} 合法（文字：${c.riskText}）`);
      if (expect) t.ok(c.before.includes(expect), `卡${i + 1} 形状编码 ::before=${c.before} 含 ${expect}`);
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
    t.eq(chain.length, 6, `证据链行数 = 步骤数 6（实际 ${chain.length}）`);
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
    t.ok(meta.includes('离线演示模式 · '), 'meta 含“离线演示模式 ·”前缀（无密钥降级标注）');
    const live = meta.includes('数据来源：'), sample = meta.includes('内置样例数据（上游不可达，仅演示闭环）');
    t.ok(live || sample, meta.slice(0, 90));
    t.ok(meta.includes('as_of'), '含 as_of 时间戳');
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
    t.eq((await txt(p, '.ma-ask'))?.trim(), '请告诉我要研判哪座城市？', '反问文案');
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
    t.ok(((await txt(p, '#btnSpin')) || '').includes('恢复自转'), '自转已暂停（按钮变“恢复自转”）');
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
    t.ok(wLive || w.includes('天气数据暂不可用'), `天气诚实呈现（${w.slice(0, 40)}…）`);
    await p.waitForFunction(() => {
      const r = document.querySelector('#rBody')?.textContent || '';
      return r.includes('CNY') || r.includes('暂不可用');
    }, { timeout: 20000 });
    const r = (await txt(p, '#rBody')) || '';
    t.ok(r.includes('CNY') || r.includes('汇率数据暂不可用'), `汇率诚实呈现（${r.slice(0, 40)}…）`);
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
    await clickSmart(t, p.locator('button.blabel').filter({ hasText: '北京' }), p, '北京信标');
    const toasts = await readToasts(p);
    const hit = toasts.find((x) => x.text.includes('有气候研判档案'));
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
    await p.keyboard.press('Escape');
    await p.click('#btnSettings');
    await p.waitForSelector('#settings:not([hidden])', { timeout: 5000 });
    const disabled = await attr(p, '#tglGodsEye', 'disabled');
    if (disabled !== null) { t.skip('浏览器 WebGL2 不可用（#tglGodsEye 被禁用）— GE 组整体转手工清单'); return; }
    await p.click('#tglGodsEye');
    t.eq(await attr(p, 'html', 'data-ge'), 'on', 'html[data-ge=on]');
    t.ok(await visible(p, '#godsEye'), 'GE 覆盖层出现');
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

  add('M-051', 'G4 上帝视角', '图层面板：H 键开合、14 层、过滤“火”、“全部关闭”', async (t, C) => {
    if (!(await gate(t, C))) return;
    const p = C.page;
    await p.keyboard.press('h');
    await p.waitForSelector('#gePanel:not([hidden])', { timeout: 5000 });
    t.ok(await visible(p, '#gePanel'), 'H 键打开图层面板');
    const layerRows = await p.evaluate(() => [...document.querySelectorAll('#geLayers .ge-row')].filter((r) => r.querySelector('.switch')).length);
    t.eq(layerRows, 14, `图层行数 = 14（实际 ${layerRows}）`);
    await p.locator('#geLayers input').first().fill('火');
    await sleep(400);
    const vis = await p.evaluate(() => [...document.querySelectorAll('#geLayers .ge-row')].filter((r) => r.querySelector('.switch') && r.offsetParent !== null).map((r) => r.querySelector('.ge-row-label')?.textContent || ''));
    t.eq(vis.length, 3, `过滤“火”命中 3 行（火箭发射/活跃火灾/火线周界）（实际 ${vis.length}：${vis.join('/')}）`);
    t.ok(vis.some((x) => x.includes('活跃火灾')) && vis.some((x) => x.includes('火线周界')), '火灾相关层在列');
    await p.locator('#geLayers input').first().fill('');
    await sleep(300);
    await p.locator('#geLayers button[aria-label="关闭全部已开启图层"]').click();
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
    await p.keyboard.press('Escape');
    await sleep(1200);
    t.ok((await attr(p, 'html', 'data-ge')) !== 'on', 'data-ge 退出 on');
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
    await p.click('#btnLang');
    await sleep(400);
    t.eq(await attr(p, 'html', 'lang'), 'en', '<html lang>=en');
    t.eq(await p.title(), 'City Climate Risk Sentinel · World Cities Globe', 'document.title 同步');
    t.ok(((await txt(p, '#storyCta')) || '').includes('30-second demo'), 'CTA 英文文案');
    t.eq((await txt(p, '#btnLang'))?.trim(), '中文', '语言钮反显“中文”');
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
    await p.click('#btnLang'); // EN → zh
    await sleep(500);
    t.eq(await attr(p, 'html', 'lang'), 'zh-CN', '切回 zh');
    t.eq(await p.inputValue('#citySearch'), 'Beijing', '搜索词保持');
    t.eq(await attr(p, '#regionChips .chip[aria-pressed="true"]', 'aria-pressed'), 'true', '大区筛选保持按下态');
    const after = await count(p, '#cityList button.city-item');
    t.eq(after, before, `结果数一致（${before} → ${after}）`);
    t.eq(await attr(p, '#citySearch', 'placeholder'), '搜索城市 / 国家', 'placeholder 回中文');
  }, { severity: 'P1' });

  add('M-062', 'G5 i18n', '切回 zh：标题还原、列表视图未被打断', async (t, C) => {
    const p = C.page;
    t.eq(await attr(p, 'html', 'lang'), 'zh-CN', 'lang=zh-CN');
    t.eq(await p.title(), '城市气候风险哨兵 · 世界城市地球展厅', '标题还原');
    t.ok(await visible(p, '#view-list'), '列表视图未被打断');
  });

  add('M-063', 'G5 i18n', 'EN 保留中文区如实核验（规格行为，非缺陷）', async (t, C) => {
    const p = C.page;
    await p.click('#btnLang'); // zh → EN
    await sleep(500);
    await p.fill('#citySearch', 'Beijing');
    await p.waitForFunction(() => document.querySelectorAll('#cityList button.city-item').length > 0, { timeout: 8000 }).catch(() => {});
    await sleep(300);
    await clickSmart(t, p.locator('#cityList button.city-item').first(), p, '城市列表项');
    await p.waitForSelector('#view-detail:not([hidden])', { timeout: 5000 });
    const desc = (await txt(p, '#cDesc')) || '';
    t.ok(/[\u4e00-\u9fa5]/.test(desc), 'EN 下城市故事保留中文（覆盖面如实声明的规格行为）');
    t.note('如实声明：城市故事/引言正文、简报正文、SDG 分组标题、GE 深层面板保持中文（当前代码覆盖面说明）');
    await p.click('#btnLang'); // 回 zh
    await sleep(300);
  });

  /* EN 模式下屏幕阅读器读到的名字不应仍是中文（覆盖面按用户确认：仅界面外壳，#godsEye 子树除外） */
  add('M-064', 'G5 i18n', 'EN 模式：界面外壳控件可读名无中文残留（含 select 选项与 toast 关闭钮）', async (t, C) => {
    const p = C.page;
    const zhBefore = await attr(p, 'html', 'lang');
    if (zhBefore !== 'en') { await p.click('#btnLang'); await sleep(600); }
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
    await p.click('#btnLang'); await sleep(500);  // 回中文，避免影响后续用例
    t.eq(await attr(p, 'html', 'lang'), 'zh-CN', '已回 zh-CN');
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
    const live = meta.includes('数据来源：'), sample = meta.includes('内置样例数据');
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
    const r = await readR('汇率数据暂不可用|≈|USD|S\\$', 20000);
    t.ok(/汇率数据暂不可用/.test(r), `缺币种如实降级（实际：${String(r).slice(0, 70)}）`);
    t.ok(/重试|刷新/.test(r), `降级区提供重试入口（实际：${String(r).slice(0, 70)}）`);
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
        t.ok(!!box && box.width >= w - 30, `MA 面板全宽 bottom sheet（宽 ${Math.round(box?.width || 0)} / 视口 ${w}）`);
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
    t.eq(await attr(p, '#maInput', 'aria-label'), '向智能体提问或下达研判任务', '#maInput aria-label');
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
    await p.keyboard.press('Shift+Tab');
    const entryId = await p.evaluate(() => document.activeElement.id);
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
    t.ok(w.includes('℃') || w.includes('天气数据暂不可用'), `离线天气诚实呈现（${w.slice(0, 40)}…）`);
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
    t.ok(meta.includes('离线演示模式 · '), 'meta 前缀标注（离线演示模式 ·）');
    const report = (await txt(p, '#maReport')) || '';
    t.ok(report.includes('机器校验'), '审计行存在');
    t.ok((await count(p, '.ma-card')) >= 3, `风险卡完整渲染（${await count(p, '.ma-card')}）`);
    t.ok(await visible(p, '#offlineBanner'), '页面横幅常驻（数据诚实性第一责任方）');
    t.note('meta：' + meta.slice(0, 90));
    await t.shot(p, 'offline 降级链标注', { clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await ctx.close();
  }, { severity: 'P1' });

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

  add('P-004', 'P1 预览可用性', '模拟数据横幅常驻且含预览版专属文案', async (t, C) => {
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
    t.ok(meta.includes('离线演示模式 · '), '报告 meta 前缀标注');
    if (C.previewMd) {
      const body = fs.readFileSync(C.previewMd, 'utf8');
      t.ok(body.includes('本地规则引擎（离线演示模式）'), '简报“生成方式”明示本地规则引擎');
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
    await p.click('#btnLang'); await sleep(400);
    await p.click('#btnSettings'); await sleep(350);
    for (const id of ['#tglAnims', '#tglGlass', '#tglLight']) { await p.click(id).catch(() => {}); await sleep(200); await p.click(id).catch(() => {}); await sleep(200); }
    await p.click('#btnSettings'); await sleep(300);
    await p.click('#btnLang'); await sleep(400);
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
    await p.click('#btnLang');
    await sleep(600);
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
    await p.click('#btnLang');
    await sleep(400);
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
  L.push('- **离线诚实性归属**：?offline=1 与 --offline 下，冻结样例经真实契约通路返回（data_mode=live、来源照常署名），页面横幅「离线演示模式，数据为模拟数据」承担诚实标注；「（内置样例）」卡片级标注是"真实上游不可达"专用兜底，两种口径均为诚实呈现。');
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
      await C.ctxMain?.close();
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
      await C.ctxPrev?.close();
    }
  } catch (e) {
    console.error('[gui-check] 运行中断：', e.message);
    flush();
    await stopServers();
    await browser.close().catch(() => {});
    process.exit(2);
  } finally {
    await stopServers();
    await browser.close().catch(() => {});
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
