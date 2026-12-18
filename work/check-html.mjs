/* 开发工具：抽取 index.html 内联 <script> 逐块 node --check，并校验 serve.mjs / work 脚本 /
   supabase/functions/climate/core.mjs / supabase/functions/llm/core.mjs 语法；
   另做文档路径引用不变量检查：AGENTS.md 与 .qoder/commands/*.md 中提及的仓库路径必须真实存在；
   以及 markup 不变量（在线 validator.w3.org 受审批策略限制不可 POST 的本地替代层，
   保真基准 = 磁盘 Nu v26.10.2 输出 w3c-result.json：0 error + 已知 warning 类集合）。
   用法：node work/check-html.mjs   （exit 0 = 全部通过；npm run validate 即本脚本） */
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/* fileURLToPath 推导而非 import.meta.dirname：后者需 Node ≥ 20.11，validate 直连本脚本须兼容 Node 18+ */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const tmp = mkdtempSync(join(tmpdir(), 'gecheck-'));
let bad = 0;

const tags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
let n = 0;
for (const [full, attrs, body] of tags) {
  if (/\bsrc\s*=/.test(attrs)) continue;
  const tm = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i);
  const type = tm ? tm[1].toLowerCase() : 'text/javascript';
  if (!/^(module|text\/javascript|)$/.test(type)) continue; /* 只查 JS；importmap/data JSON 块跳过 */
  if (!body.trim()) continue;
  const file = join(tmp, `inline-${++n}.mjs`);
  writeFileSync(file, body, 'utf8');
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (r.status !== 0) {
    bad++;
    console.error(`[inline #${n}] 语法错误:\n${r.stderr}`);
  } else {
    console.log(`[inline #${n}] OK (${body.length} 字符)`);
  }
}

for (const f of ['serve.mjs', 'work/clean.mjs', 'work/fetch-climate-data.mjs', 'work/check-climate.mjs', 'work/check-llm.mjs', 'work/check-offline.mjs', 'work/fetch-vendor.mjs', 'work/build-sample-data.mjs', 'work/build-standalone.mjs', 'work/locales-core.mjs', 'work/build-locales.mjs', 'work/check-locales.mjs', 'work/i18n.test.mjs', 'supabase/functions/climate/core.mjs', 'supabase/functions/llm/core.mjs']) {
  const r = spawnSync(process.execPath, ['--check', join(ROOT, f)], { encoding: 'utf8' });
  if (r.status !== 0) {
    bad++;
    console.error(`[${f}] 语法错误:\n${r.stderr}`);
  } else {
    console.log(`[${f}] OK`);
  }
}
rmSync(tmp, { recursive: true, force: true });

/* —— 文档路径引用不变量（纯只读）：AGENTS.md 与 .qoder/commands/*.md 中提及的仓库路径必须存在。
   抽取范围限定为带根前缀（work/ supabase/ .qoder/）与裸根文件名（index.html serve.mjs
   AGENTS.md package.json）；清理注记里的裸历史文件名（如 land2js.mjs）与 <占位符> 天然不在范围，
   避免对有意保留的历史说明产生误报。 */
const DOC_PREFIX_RE = /(?:work|supabase|src|\.qoder)\/[A-Za-z0-9_@*.\-/]+/g;
const DOC_ROOTFILE_RE = /(?<![\w./-])(?:index\.html|serve\.mjs|AGENTS\.md|package\.json)(?![\w-])/g;
const URL_RE = /https?:\/\/[^\s`'"<>）)]+/g;

function docSources() {
  const sources = ['AGENTS.md'];
  try {
    sources.push(...readdirSync(join(ROOT, '.qoder', 'commands')).filter((f) => f.endsWith('.md')).sort()
      .map((f) => `.qoder/commands/${f}`));
  } catch { /* .qoder/commands 不存在时仅查 AGENTS.md */ }
  return sources;
}

/** 只读正则提取 work/clean.mjs 的 DELETIONS 清单（path → 理由），不 import 不执行（其 main 有交互副作用）。 */
function knownDeletions() {
  const map = new Map();
  try {
    const text = readFileSync(join(ROOT, 'work', 'clean.mjs'), 'utf8');
    for (const m of text.matchAll(/\{\s*path:\s*'([^']+)',\s*gitRecoverable:\s*(?:true|false),\s*reason:\s*'([^']+)'/g)) {
      map.set(m[1], m[2]);
    }
  } catch { /* 无 clean.mjs 时 gap 注释退化为通用文案 */ }
  return map;
}

/** 单层通配存在性：`*` 匹配单个路径段内任意字符，逐段下探，任一叶子命中即真。 */
function globExists(pattern) {
  const segToRe = (seg) => new RegExp('^' + seg.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  const walk = (base, segs) => {
    let entries;
    try { entries = readdirSync(base, { withFileTypes: true }); } catch { return false; }
    const re = segToRe(segs[0]);
    const last = segs.length === 1;
    for (const e of entries) {
      if (!re.test(e.name)) continue;
      if (last || (e.isDirectory() && walk(join(base, e.name), segs.slice(1)))) return true;
    }
    return false;
  };
  return walk(ROOT, pattern.split('/'));
}

/** 返回缺失引用数；0 = 通过（引用清单为空时视为通过，不报错）。 */
function checkDocPaths() {
  const deletions = knownDeletions();
  let refs = 0;
  let gaps = 0;
  for (const src of docSources()) {
    let text;
    try { text = readFileSync(join(ROOT, src), 'utf8'); } catch { continue; }
    const fileGaps = [];
    const seen = new Set();
    text.split(/\r?\n/).forEach((raw, i) => {
      const line = raw.replace(URL_RE, ' ');
      for (const m of [...line.matchAll(DOC_PREFIX_RE), ...line.matchAll(DOC_ROOTFILE_RE)]) {
        const tok = m[0].replace(/[./]+$/, '');
        if (!tok || seen.has(tok)) continue;
        seen.add(tok);
        refs += 1;
        const ok = tok.includes('*') ? globExists(tok) : existsSync(join(ROOT, tok));
        if (!ok) {
          gaps += 1;
          const why = deletions.has(tok) ? `已知清理移除项 —— ${deletions.get(tok)}` : '从未存在或拼写有误';
          fileGaps.push(`    L${i + 1}  ${tok}（${why}）`);
        }
      }
    });
    if (fileGaps.length) {
      console.error(`[doc-path] ${src}：${fileGaps.length} 条缺失引用`);
      for (const l of fileGaps) console.error(l);
    } else {
      console.log(`[doc-path] ${src}：${seen.size} 条引用全部存在`);
    }
  }
  if (refs === 0) console.log('[doc-path] 未提取到路径引用，跳过');
  else if (gaps === 0) console.log('[doc-path] 全部文档路径引用存在');
  return gaps;
}

bad += checkDocPaths();

/* ==========================================================================
   markup 不变量（Layer A，在线 W3C 校验的本地替代；Layer B = GUI runner 用例 M-122
   用浏览器真实 HTML5 解析器做差分）。零依赖、纯正则/字符扫描，只读。
   判定：error 必须为 0；warning 必须 ⊆ 下方豁免集（与磁盘 Nu 基线对账见文件末尾）。
   ========================================================================== */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'div', 'dl', 'fieldset', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
const ARIA = new Set(['aria-activedescendant', 'aria-atomic', 'aria-autocomplete', 'aria-busy', 'aria-checked', 'aria-colcount', 'aria-colindex', 'aria-colspan', 'aria-controls', 'aria-current', 'aria-describedby', 'aria-description', 'aria-details', 'aria-disabled', 'aria-dropeffect', 'aria-errormessage', 'aria-expanded', 'aria-flowto', 'aria-grabbed', 'aria-haspopup', 'aria-hidden', 'aria-invalid', 'aria-keyshortcuts', 'aria-label', 'aria-labelledby', 'aria-level', 'aria-live', 'aria-modal', 'aria-multiline', 'aria-multiselectable', 'aria-orientation', 'aria-owns', 'aria-placeholder', 'aria-posinset', 'aria-pressed', 'aria-readonly', 'aria-relevant', 'aria-required', 'aria-roledescription', 'aria-rowcount', 'aria-rowindex', 'aria-rowspan', 'aria-selected', 'aria-setsize', 'aria-sort', 'aria-valuemax', 'aria-valuemin', 'aria-valuenow', 'aria-valuetext']);
const ROLES = new Set(['alert', 'alertdialog', 'application', 'article', 'banner', 'button', 'cell', 'checkbox', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'dialog', 'directory', 'document', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell', 'group', 'heading', 'img', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'marquee', 'math', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'meta', 'navigation', 'none', 'note', 'option', 'list', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row', 'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem']);
/* Nu 基线里已存在且刻意保留的提示类（改动会牵动 DOM 语义，收益低于风险，逐项注明） */
const WARN_ALLOW = new Map([
  ['region-on-section', 'section#stage/#godsEye 等带 aria-label 的 region：显式 role 便于读屏器在多处 region 间跳转（Nu 仅提示冗余）'],
  ['h1-not-top-level', 'hero h1 位于 .panel 内：整页唯一 h1，改层级会破坏标题大纲'],
  ['empty-heading', '展签标题 h2#cName 等运行时填充，静态为空是模板形态（Nu 规则较窄只报 1 处，本规则把所有静态空标题都列出）'],
  ['article-without-heading', 'article#maReport 等内容由智能体动态生成，静态无标题'],
  ['void-trailing-slash', 'input 尾斜杠为 XHTML 风格残留，HTML5 下无副作用'],
]);
const URL_OK_HOSTS = [/^cdn\.jsdelivr\.net$/, /^unpkg\.com$/, /^esm\.sh$/]; /* 锁定版本镜像白名单（实际由 JS 常量拼接，markup 内通常为空） */

function parseAttrs(raw) {
  const body = raw.replace(/^<\/?[a-zA-Z][\w-]*/s, '').replace(/\/?>$/s, '');
  const list = [];
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]*)))?/g;
  let m;
  while ((m = re.exec(body))) {
    if (!m[1]) continue;
    list.push({
      name: m[1].toLowerCase(),
      value: m[2] ?? m[3] ?? m[4] ?? '',
      hasValue: m[0].includes('='),
      quoted: m[2] !== undefined || m[3] !== undefined,
    });
  }
  return list;
}

function parseMarkup(src) {
  const tags = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) break;
    if (src.startsWith('!--', lt + 1)) { const e = src.indexOf('-->', lt); i = e < 0 ? src.length : e + 3; continue; }
    if (src.startsWith('!', lt + 1)) { const e = src.indexOf('>', lt); i = e < 0 ? src.length : e + 1; continue; }
    const nm = /^<\/?([a-zA-Z][\w-]*)/.exec(src.slice(lt));
    if (!nm) { i = lt + 1; continue; }
    let j = lt + 1, quote = null;
    while (j < src.length) {
      const c = src[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j++;
    }
    tags.push({ closing: src[lt + 1] === '/', name: nm[1].toLowerCase(), raw: src.slice(lt, Math.min(j + 1, src.length)), attrs: parseAttrs(src.slice(lt, Math.min(j + 1, src.length))), line: src.slice(0, lt).split('\n').length });
    i = j + 1;
  }
  return tags;
}

function checkMarkup() {
  const cut = html.indexOf('<script type="module');
  let markup = cut > 0 ? html.slice(0, cut) : html;
  /* 去样式与脚本体（含 importmap 与 JSON 数据块），只留 markup 骨架 */
  markup = markup.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => '\n'.repeat((m.match(/\n/g) || []).length));
  const errs = [], warns = new Map();
  const warn = (cls, msg) => { if (!WARN_ALLOW.has(cls)) errs.push(`[新提示类] ${cls}：${msg}（应就地修复；确需保留再登记进 WARN_ALLOW 并写明理由）`); else warns.set(cls, (warns.get(cls) || 0) + 1); };

  if (!/<meta[^>]+charset/i.test(html.slice(0, 2048))) errs.push('首 2KB 内缺 <meta charset>');
  /* JSON 数据块必须是可解析的整体：块内若出现裸 </script> 序列，正则会在真闭合前截断 → parse 失败即报，
     这条同时兜住了"必须用 \u003c 转义"的项目约定 */
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/json["'][^>]*>([\s\S]*?)<\/script>/g)) {
    try { JSON.parse(m[1]); } catch (e) { errs.push('JSON 数据块不可解析（疑似内含未转义 </ 序列或截断）：' + e.message.slice(0, 80)); }
  }

  const tags = parseMarkup(markup);
  const ids = new Map(), stack = [], openTag = new Map(), idStack = [], langSelects = [];
  for (const t of tags) {
    const A = Object.create(null);
    for (const a of t.attrs) {
      if (A[a.name]) errs.push(`L${t.line} <${t.name}> 重复属性 ${a.name}`);
      A[a.name] = a;
      if (a.hasValue && !a.quoted && /\s/.test(a.value)) errs.push(`L${t.line} <${t.name}> 属性值未加引号：${a.name}=${a.value}`);
    }
    for (const a of t.attrs) {
      if (a.name.startsWith('aria-') && !ARIA.has(a.name)) errs.push(`L${t.line} 未知 ARIA 属性 ${a.name}`);
      if (a.name === 'role' && a.value && !ROLES.has(a.value)) errs.push(`L${t.line} 未知 role 值 "${a.value}"`);
      if (/^(?:href|src)$/.test(a.name) && /^https?:\/\//i.test(a.value)) {
        let host = '';
        try { host = new URL(a.value).hostname; } catch { host = '?'; }
        if (!URL_OK_HOSTS.some((re) => re.test(host))) errs.push(`L${t.line} markup 直引外部 URL（须走 vendor/ 本地主路径）：${a.value}`);
      }
    }
    if (t.closing) {
      const last = stack[stack.length - 1];
      if (!last) errs.push(`L${t.line} 多余的结束标签 </${t.name}>`);
      else if (last !== t.name) errs.push(`L${t.line} 标签不配平：<${openTag.get(last)}> 未闭合却遇到 </${t.name}>`);
      else { stack.pop(); openTag.delete(last); idStack.pop(); }
      continue;
    }
    if (VOID.has(t.name) || /\/>$/.test(t.raw)) continue; /* void 与自闭合（含 SVG <path/>/<circle/>）不入栈 */
    if (t.name === 'select' && A.id && ['langSelect', 'rpLang', 'maLangSelect'].includes(A.id.value)) {
      langSelects.push({ id: A.id.value, inSettings: idStack.includes('settings'), line: t.line });
    }
    stack.push(t.name);
    idStack.push(A.id ? A.id.value : '');
    openTag.set(t.name, `<${t.name} ...> @L${t.line}`);
    /* 结构规则 */
    if (t.name === 'img' && !A.alt) errs.push(`L${t.line} <img> 缺 alt`);
    if (A.role && A.role.value === 'switch' && !A['aria-checked']) errs.push(`L${t.line} role=switch 缺 aria-checked`);
    if (A['aria-hidden'] && A.hidden !== undefined) warn('aria-hidden-with-hidden', `L${t.line} <${t.name}> 同时有 hidden 与 aria-hidden（冗余）`);
    if (t.name === 'section' && A.role && A.role.value === 'region') warn('region-on-section', `L${t.line} <section> 冗余 role=region`);
    if (t.name === 'h1' && stack.filter((s) => s === 'h1').length > 0) warn('h1-not-top-level', `L${t.line} h1 非顶层`);
    if (t.name === 'article') warn('article-without-heading', `L${t.line} <article> 静态无标题（运行期填充）`);
    for (const ref of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'for']) {
      if (!A[ref]) continue;
      for (const r of A[ref].value.split(/\s+/).filter(Boolean)) ids.set(r, (ids.get(r) || 0));
    }
    if (A.id) ids.set(A.id.value, (ids.get(A.id.value) || 0) + 1);
  }
  const idCount = new Map();
  for (const t of tags) { const a = t.attrs.find((x) => x.name === 'id'); if (a) idCount.set(a.value, (idCount.get(a.value) || 0) + 1); }
  for (const [id, c] of idCount) if (c > 1) errs.push(`id 重复：${id}（${c} 次）`);
  const idSet = new Set(idCount.keys());
  for (const t of tags) {
    for (const ref of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'for']) {
      const a = t.attrs.find((x) => x.name === ref);
      if (!a) continue;
      for (const r of a.value.split(/\s+/).filter(Boolean)) if (!idSet.has(r)) errs.push(`L${t.line} <${t.name}> ${ref}="${r}" 悬空（无此 id）`);
    }
  }
  if (!tags.some((t) => !t.closing && t.name === 'button')) errs.push('未提取到任何 <button>（markup 切片异常，规则失效）');
  /* 语言入口收口：全站语言下拉恰好一个，为 #langSelect 且位于 #settings 内；其余位置不得再出现 */
  if (langSelects.length !== 1 || langSelects[0].id !== 'langSelect' || !langSelects[0].inSettings) {
    errs.push(`语言下拉应全站唯一、为 #langSelect 且位于 #settings 内，实际：${langSelects.map((x) => `#${x.id}${x.inSettings ? '' : '@outside-settings'}@L${x.line}`).join('，') || '无'}`);
  }
  for (const t of stack) if (t !== 'html' && t !== 'body') errs.push(`未闭合标签残留：<${t}> @${openTag.get(t) || '?'}`);

  /* void 尾斜杠（Nu 风格提示） */
  for (const t of tags) if (!t.closing && VOID.has(t.name) && /\/>$/.test(t.raw)) warn('void-trailing-slash', `L${t.line} <${t.name}> 尾斜杠`);
  /* 空标题（Nu 提示类） */
  for (let k = 0; k < tags.length; k++) {
    const t = tags[k];
    if (t.closing || !/^h[1-6]$/.test(t.name)) continue;
    const next = tags[k + 1];
    if (next && next.closing && next.name === t.name) warn('empty-heading', `L${t.line} <${t.name}> 静态为空`);
  }
  return { errs, warns, tagCount: tags.length };
}

function w3cFidelity() {
  const file = join(ROOT, 'w3c-result.json');
  if (!existsSync(file)) { console.log('[w3c-fidelity] 磁盘无 Nu 基线（w3c-result.json，已 gitignore），跳过对账'); return 0; }
  let j;
  try { j = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { console.error(`[w3c-fidelity] 基线解析失败：${e.message}`); return 1; }
  const msgs = Array.isArray(j.messages) ? j.messages : [];
  const nuErr = msgs.filter((m) => m.type === 'error').length;
  const known = (m) => {
    const s = m.message || '';
    if (/region.{0,6}role is unnecessary/i.test(s)) return 'region-on-section';
    if (/aria-hidden/i.test(s) && /unnecessary/i.test(s)) return 'aria-hidden-with-hidden';
    if (/h1.{0,80}top-level/i.test(s)) return 'h1-not-top-level';
    if (/Empty heading/i.test(s)) return 'empty-heading';
    if (/Article lacks heading/i.test(s)) return 'article-without-heading';
    if (/Trailing slash on void/i.test(s)) return 'void-trailing-slash';
    return null;
  };
  const unmapped = msgs.filter((m) => m.type !== 'error' && !known(m));
  console.log(`[w3c-fidelity] Nu ${j.version || '?'} 基线：error ${nuErr} / 提示 ${msgs.length}；本地规则豁免集 ${WARN_ALLOW.size} 类`);
  if (nuErr > 0) { console.error(`[w3c-fidelity] Nu 基线本身含 ${nuErr} 条 error，须先修 HTML`); return 1; }
  if (unmapped.length) { console.error(`[w3c-fidelity] ${unmapped.length} 条 Nu 提示未被本地规则分类，规则覆盖不足：`); for (const m of unmapped.slice(0, 6)) console.error('    ' + m.message); return 1; }
  console.log('[w3c-fidelity] Nu 全部提示类均被本地规则识别');
  return 0;
}

const mk = checkMarkup();
if (mk.errs.length) {
  console.error(`[markup] ${mk.errs.length} 条错误（扫描 ${mk.tagCount} 个标签）`);
  for (const e of mk.errs.slice(0, 40)) console.error('  ✗ ' + e);
  if (mk.errs.length > 40) console.error(`  … 另有 ${mk.errs.length - 40} 条`);
} else {
  console.log(`[markup] 通过：${mk.tagCount} 个标签，0 条 error；豁免告警 ${[...mk.warns].map(([k, v]) => `${k}×${v}`).join('，') || '无'}`);
  for (const [cls, n] of mk.warns) console.log(`  ⚠ ${cls} ×${n}（理由：${WARN_ALLOW.get(cls)}）`);
}
bad += mk.errs.length;
bad += w3cFidelity();
process.exit(bad ? 1 : 0);
