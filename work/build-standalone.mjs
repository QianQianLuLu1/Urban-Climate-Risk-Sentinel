#!/usr/bin/env node
/* work/build-standalone.mjs —— 单文件离线预览版构建器（Node 18+，零依赖）
 *
 * 生成 offline-preview/城市气候风险哨兵-离线预览.html：把主版本 index.html 与其运行依赖
 * 内联为单个自包含 HTML，双击以 file:// 打开即可完整演示（零外联、零服务器、零配置）。
 *
 * 架构（2026-10-06 接入，取代原目录形态 standalone-offline/）：
 *   - 真实 core.mjs（weather/rates/climate/llm）以内联 ES Module 进入页面，承担参数校验/
 *     白名单/统一风险契约/熔断/缓存——桩只替换数据源，契约零放宽；
 *   - 预览运行时（head 经典脚本）接管 fetch：file:// 恒桩；http 先探测 /api/health，可达则
 *     全程透传真实服务器（不破坏 http 行为），失败进入桩模式（纯静态托管也可用）；
 *   - 上游重放桩逐字移植 serve.mjs 离线桩（VOLATILE_QUERY/pinnedOf/coordOf/精确地点匹配/
 *     保留原始时间戳/未覆盖 503），数据源为内联 data/samples/ 冻结样例 + data/climate/ SDG 快照；
 *   - three.core.js / three.module.js / OrbitControls.js 构建期做 ESM→全局最小变换
 *     （剥离 export、改写相对 import 为 window 解构），file:// 模块 CORS 下可加载；
 *     Node vm 冒烟断言防变换破坏；CDN 镜像回退链同步禁用（零外联）；
 *   - auto-animate（内容切换动画库）同样 ESM→全局最小变换为 window.__AUTO_ANIMATE__，
 *     由 index.html 的 maLoadAutoAnimate() 优先读取（importmap 剥离后裸 specifier 不可解析）；
 *   - 上帝视角（Cesium）预览版禁用（Workers 无法 file:// 零外联运行），setGodsEye 单点拦截
 *     并诚实提示；
 *   - importmap 剥离（P6，消除 file:// CORS 噪声）为仅产物补丁；默认八项研判流程由主源码
 *     MA_DEFAULT_STEPS 单一决定（原 P7 预览版补步补丁已于 2026-11-15 移除）；
 *   - 内联完整性校验：P0/P1 所需样例签名（REQUIRED_COVERAGE，与录制管线共用单一事实源）
 *     缺一即构建失败。
 *
 * 用法：
 *   node work/build-standalone.mjs          # 生成/重建 offline-preview/（整目录 wipe）
 *   node work/build-standalone.mjs --check  # 零网络：重建期望产物与现存文件逐字节比对，漂移即非 0
 *
 * 产物为纯构建产物，禁止手工编辑。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createSampleReplay } from '../supabase/functions/shared/samples.mjs';
import { REQUIRED_COVERAGE, coverageGaps } from './build-sample-data.mjs';
import { detectEol, sameText, toEol, toLf } from './eol.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_INDEX = path.join(ROOT, 'index.html');
const DEST = path.join(ROOT, 'offline-preview');
const HTML_NAME = '城市气候风险哨兵-离线预览.html';
const CHECK = process.argv.includes('--check');

/* 读入即归一：任何工作区换行风格（CRLF/LF/混合）都转成 LF 参与补丁与内联，
   写出阶段再按 index.html 的风格还原（见 assemble 末尾）。绝不假设文件恰好是某种换行。 */
const readText = (p) => toLf(readFileSync(p, 'utf8'));

/* 预览特有文案：六语覆盖在 bootstrap 初始化前合并，避免依赖旧内联字典锚点 */
const PREVIEW_OVERRIDES = {
  ar: {
    'banner.offline': 'معاينة دون اتصال · عينات محفوظة، لا تُستخدم لاتخاذ القرارات',
    'banner.details': 'معاينة الملف الواحد: عند فتحها عبر file:// تستخدم عينات مجمّدة ومخطط القواعد المحلي؛ وعبر HTTP، إذا اكتُشف الخادم الرئيسي فستمرّر البيانات وطلبات LLM الحقيقية. راجع وضع البيانات المعروض في الصفحة، ولا تستخدم بيانات العرض لاتخاذ قرارات حقيقية.',
    'preview.ge.disabled': 'معاينة دون اتصال لا تتضمن عرض عين الله؛ شغّل الإصدار الرئيسي لاستخدامه.',
    'app.title': 'حارس مخاطر المناخ الحضرية · كرة المدن العالمية (معاينة دون اتصال)'
  },
  zh: {
    'banner.offline': '单文件预览版 · file:// 研判使用冻结样例，请勿据此决策',
    'banner.details': '单文件预览版：file:// 打开时使用冻结样例与本地规则规划器；经 HTTP 打开时，若检测到主版本服务器则透传真实数据与 LLM。请以页面数据模式标注为准，示例数据不可用于真实决策。',
    'preview.ge.disabled': '预览版不含上帝视角：完整上帝视角请运行主版本（node serve.mjs）',
    'app.title': '城市气候风险哨兵 · 世界城市地球展厅 · 离线预览版'
  },
  en: {
    'banner.offline': 'Offline preview · Archived samples for study only',
    'banner.details': 'Single-file preview: file:// uses frozen samples and the local rule planner; over HTTP, requests pass through to real data and LLM services when the main server is detected. Check the data mode shown on the page; sample data is not for real decisions.',
    'preview.ge.disabled': "God's Eye View is not included in the offline preview — run the main version for it",
    'app.title': 'City Climate Risk Sentinel · World Cities Globe (Offline Preview)'
  },
  fr: {
    'banner.offline': 'Aperçu hors ligne · Échantillons archivés pour étude',
    'banner.details': 'Aperçu en fichier unique : file:// utilise des échantillons figés et le planificateur local ; via HTTP, les requêtes sont transmises aux données et services LLM réels lorsque le serveur principal est détecté. Vérifiez le mode de données affiché ; les données d’aperçu ne servent pas à prendre des décisions réelles.',
    'preview.ge.disabled': 'L’aperçu hors ligne n’inclut pas la vue God’s Eye ; lancez la version principale pour l’utiliser.',
    'app.title': 'Sentinelle du risque climatique urbain · Globe des villes du monde (aperçu hors ligne)'
  },
  ru: {
    'banner.offline': 'Автономный просмотр · Архивные данные для учёбы',
    'banner.details': 'Предпросмотр в одном файле: file:// использует замороженные примеры и локальный планировщик; по HTTP запросы передаются реальным данным и LLM-сервисам при обнаружении основного сервера. Проверяйте режим данных на странице; примеры нельзя использовать для реальных решений.',
    'preview.ge.disabled': 'Офлайн-предпросмотр не включает вид God’s Eye; запустите основную версию.',
    'app.title': 'Страж городских климатических рисков · Глобус городов мира (офлайн-предпросмотр)'
  },
  es: {
    'banner.offline': 'Vista sin conexión · Muestras guardadas para estudio',
    'banner.details': 'Vista previa de archivo único: file:// usa muestras congeladas y el planificador local; por HTTP, las solicitudes pasan a datos y servicios LLM reales cuando se detecta el servidor principal. Consulta el modo de datos mostrado; los datos de muestra no sirven para decisiones reales.',
    'preview.ge.disabled': 'La vista previa sin conexión no incluye God’s Eye; inicia la versión principal para usarlo.',
    'app.title': 'Centinela del riesgo climático urbano · Globo de ciudades del mundo (vista previa sin conexión)'
  }
};

/* ---------- 通用补丁引擎：锚点必须恰好命中 1 次，否则构建失败（防主版本漂移） ----------
   锚点与文本先做同一套换行规范化（均转 LF）再匹配：CRLF 工作区下不再命中 0 次，
   LF/CRLF 两种布局的命中语义完全一致；唯一性断言（必须恰 1 次）保持不变。 */
function patchOnce(text, src, replacement, label) {
  const anchor = toLf(src);
  const count = text.split(anchor).length - 1;
  if (count !== 1) throw new Error(`[build] 补丁锚点非唯一（${label}）：命中 ${count} 次`);
  /* 替换用函数形式：replacement 为字面量（字符串形式的 replace 会展开 $&/$' 等特殊序列，
     内联样例/核心源码中恰好出现这类字节，会把锚点之后的原文整体复制一份） */
  return text.replace(anchor, () => toLf(replacement));
}
function assertNoScriptTerminator(src, label) {
  if (/<\/script/i.test(src) || /<!--/.test(src)) throw new Error(`[build] ${label} 含 script 终止序列（</script 或 <!--），不可内联`);
}

/* ---------- 内联 JSON 防逃逸：< 全部转 \u003c（JSON.parse 语义不变，杜绝 </script） ---------- */
function escapeJsonForHtml(jsonText) {
  return jsonText.replace(/</g, '\\u003c');
}

/* ---------- three ESM→全局最小变换（锁定 0.185.0 构建文件结构） ---------- */
function splitNames(list) {
  return list.split(',').map((s) => s.trim()).filter(Boolean);
}
function exportToObject(list) {
  return '{ ' + splitNames(list).map((n) => {
    const m = n.match(/^(\w+)\s+as\s+(\w+)$/);
    return m ? `${m[2]}: ${m[1]}` : n;
  }).join(', ') + ' }';
}
function importToDestructure(list) {
  return '{ ' + splitNames(list).map((n) => {
    const m = n.match(/^(\w+)\s+as\s+(\w+)$/);
    return m ? `${m[1]}: ${m[2]}` : n;
  }).join(', ') + ' }';
}
function strictIife(src) {
  /* 严格模式 IIFE 包裹：three 各构建文件顶层 const/class 若直接展开为同页经典脚本，
     会与彼此（如 REVISION/mergeUniforms）在全局词法环境冲突——冒烟测试已实证。 */
  return '(function () {\n\'use strict\';\n' + src + '\n})();';
}
function transformCore(src) {
  const m = src.match(/^export \{([^}]*)\};\s*$/m);
  if (!m) throw new Error('[build] three.core.js 未找到 ^export {...}; 语句');
  return strictIife(src.replace(m[0], () => 'window.__THREE_CORE__ = ' + exportToObject(m[1]) + ';'));
}
function transformModule(src) {
  const im = src.match(/^import \{([^}]*)\} from '\.\/three\.core\.js';\s*$/m);
  if (!im) throw new Error('[build] three.module.js 未找到 ./three.core.js import 语句');
  let out = src.replace(im[0], () => 'const ' + importToDestructure(im[1]) + ' = window.__THREE_CORE__;');
  const re = out.match(/^export \{([^}]*)\} from '\.\/three\.core\.js';\s*$/m);
  if (!re) throw new Error('[build] three.module.js 未找到 ./three.core.js re-export 语句');
  out = out.replace(re[0], () => '/* 预览版：re-export 并入下方 window.THREE（__THREE_CORE__ 已含全部核心导出） */');
  const ex = out.match(/^export \{([^}]*)\};\s*$/m);
  if (!ex) throw new Error('[build] three.module.js 未找到自有 ^export {...}; 语句');
  out = out.replace(ex[0], () => 'window.THREE = Object.assign({}, window.__THREE_CORE__, ' + exportToObject(ex[1]) + ');');
  return strictIife(out);
}
function transformOrbitControls(src) {
  const im = src.match(/^import \{([\s\S]*?)\} from 'three';\s*$/m);
  if (!im) throw new Error("[build] OrbitControls.js 未找到 from 'three' import 语句");
  let out = src.replace(im[0], () => 'const ' + importToDestructure(im[1]) + ' = window.THREE;');
  const ex = out.match(/^export \{([^}]*)\};\s*$/m);
  if (!ex) throw new Error('[build] OrbitControls.js 未找到 ^export {...}; 语句');
  out = out.replace(ex[0], () => 'window.__THREE_ADDONS__ = ' + exportToObject(ex[1]) + ';');
  return strictIife(out);
}

/* ---------- auto-animate ESM→全局最小变换（单文件 min 构建，尾部唯一 export 语句） ----------
   主版本经 importmap 用 import('auto-animate') 按需加载；预览版 importmap 被 P6 剥离，
   故构建期内联为 window.__AUTO_ANIMATE__，由 index.html 的 maLoadAutoAnimate() 优先读取。 */
function transformAutoAnimate(src) {
  const ex = src.match(/export\s*\{([^}]*)\}\s*;?\s*$/);
  if (!ex) throw new Error('[build] auto-animate index.min.js 未找到尾部 export {...} 语句');
  const body = src.slice(0, ex.index);
  if (/(^|[\s;])import[\s{*]/.test(body)) throw new Error('[build] auto-animate index.min.js 含 import 语句，预览内联要求自包含');
  return strictIife(body + '\nwindow.__AUTO_ANIMATE__ = ' + exportToObject(ex[1]) + ';\n');
}
function smokeTestAutoAnimate(src) {
  const sandbox = { console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'auto-animate.js' });
  const probe = vm.runInContext(
    '(function(){' +
    '  var a = window.__AUTO_ANIMATE__;' +
    '  return { ok: !!a, fn: typeof (a && a.autoAnimate) === "function", dflt: typeof (a && a.default) === "function" }; })()',
    sandbox, { filename: 'preview-smoke-aa.js' });
  if (!probe.ok || !probe.fn) throw new Error('[build] auto-animate 冒烟失败：' + JSON.stringify(probe));
  return probe;
}

/* ---------- Node vm 冒烟：变换后的三件套必须可执行且导出完整 ---------- */
function smokeTestThree(coreSrc, moduleSrc, ocSrc) {
  const sandbox = { console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.navigator = {};
  sandbox.location = { protocol: 'file:' };
  vm.createContext(sandbox);
  vm.runInContext(coreSrc, sandbox, { filename: 'three.core.js' });
  vm.runInContext(moduleSrc, sandbox, { filename: 'three.module.js' });
  vm.runInContext(ocSrc, sandbox, { filename: 'OrbitControls.js' });
  const probe = vm.runInContext(
    '(function(){' +
    '  var ok = { core: !!window.__THREE_CORE__, three: !!window.THREE, oc: !!window.__THREE_ADDONS__ };' +
    '  ok.scene = typeof window.THREE.Scene === "function" && !!new window.THREE.Scene();' +
    '  ok.camera = typeof window.THREE.PerspectiveCamera === "function" && !!new window.THREE.PerspectiveCamera(50, 1, 0.1, 100);' +
    '  ok.renderer = typeof window.THREE.WebGLRenderer === "function";' +
    '  ok.orbit = typeof window.__THREE_ADDONS__.OrbitControls === "function";' +
    '  ok.revision = window.THREE.REVISION;' +
    '  return ok; })()',
    sandbox, { filename: 'preview-smoke.js' });
  const need = [['core', true], ['three', true], ['oc', true], ['scene', true], ['camera', true], ['renderer', true], ['orbit', true]];
  for (const [k, v] of need) {
    if (probe[k] !== v) throw new Error(`[build] three 冒烟失败：${k}=${probe[k]}`);
  }
  if (probe.revision !== '185') throw new Error(`[build] three 冒烟失败：REVISION=${probe.revision} ≠ 185`);
  return probe;
}

/* ---------- 预览运行时（head 经典脚本；移植 serve.mjs 离线桩 + /api 分发） ---------- */
const RUNTIME_JS = `(function () {
'use strict';
/* [由 work/build-standalone.mjs 生成 —— 单文件离线预览版运行时]
 * 无服务器环境（file:// 双击 / 纯静态托管）下接管 fetch：/api/* 分发给内联的真实 core.mjs
 * （参数校验/白名单/统一契约/熔断/缓存全走真实代码），上游数据由内联冻结样例重放
 * （host+path+固定参数签名 + 精确地点匹配 + 保留原始时间戳，逐字移植 serve.mjs 离线桩）。
 * 模式判定：file:// 恒桩；http 先探测 /api/health，可达（ok + service=earth-showroom）则全程
 * 透传真实服务器（不破坏 http 行为）。样例未覆盖的上游一律 503（零外联、无假数据）。 */
if (window.__GE_PREVIEW__) return;
var RAW_FETCH = window.fetch.bind(window);
var CT_JSON = { 'content-type': 'application/json; charset=utf-8' };
var BOOT_AT = Date.now();
var FILE_PROTO = window.location.protocol === 'file:';
var modePromise = null;
var dataCache = null;
var sdgCache = null;
var sampleReplay = null;
var climateContext = null;

function ensureData() {
  if (dataCache) return dataCache;
  var injected = window.__GE_PREVIEW_INJECT__; /* 仅测试钩子（work/check-offline.mjs Node 侧驱动） */
  if (injected && injected.manifest && injected.files) { dataCache = injected; return dataCache; }
  dataCache = JSON.parse(document.getElementById('ge-preview-data').textContent);
  return dataCache;
}
function ensureSdg() {
  if (sdgCache) return sdgCache;
  var injected = window.__GE_PREVIEW_INJECT__;
  if (injected && injected.sdg) { sdgCache = injected.sdg; return sdgCache; }
  sdgCache = JSON.parse(document.getElementById('ge-preview-sdg').textContent);
  return sdgCache;
}
function climateSnapshot() { return Promise.resolve(ensureSdg()); }

/* Shared replay implementation is embedded verbatim by the builder. */
${createSampleReplay.toString()}
function samples() {
  if (!sampleReplay) {
    var data = ensureData();
    sampleReplay = createSampleReplay(data.manifest, function (file) { return data.files[file]; });
  }
  return sampleReplay;
}
function lookupSample(url) { return samples().lookupSample(url); }
function replayUpstream(url) { return samples().replay(url); }

/* ---- /api/* 分发：合成 health + 内联真实 core ---- */
function syntheticHealth() {
  var man = ensureData().manifest;
  var body = {
    ok: true, service: 'earth-showroom', mode: 'mock', effective: 'mock',
    node: 'preview', uptime_s: Math.round((Date.now() - BOOT_AT) / 1000),
    sample_cities: man.cities || [], captured_at: man.captured_at || null,
    time: new Date().toISOString()
  };
  return new Response(JSON.stringify(body), { status: 200, headers: CT_JSON });
}
function toPreviewRequest(u, input, init, stripKeys) {
  var method = 'GET';
  var rawHeaders = null;
  var bodySrc = null;
  if (input && typeof input === 'object' && typeof input.url === 'string' && typeof input.method === 'string') {
    method = input.method;
    rawHeaders = input.headers;
    if (method !== 'GET' && method !== 'HEAD' && input.body) bodySrc = input.clone().text();
  } else if (init) {
    method = init.method || 'GET';
    rawHeaders = init.headers || null;
    if (method !== 'GET' && method !== 'HEAD' && init.body != null) bodySrc = Promise.resolve(init.body);
  }
  var make = function (body) {
    var h = new Headers(rawHeaders || undefined);
    if (stripKeys) { h.delete('x-ge-key'); h.delete('authorization'); h.delete('x-ge-provider'); }
    return new Request('http://preview.local' + u, { method: method, headers: h, body: body });
  };
  return bodySrc ? bodySrc.then(make) : Promise.resolve(make(undefined));
}
function handleApi(u, input, init) {
  var path = (u || '').split('?')[0];
  if (path === '/api/health') return Promise.resolve(syntheticHealth());
  var c = window.__PREVIEW_CORES__;
  if (!c || !c.weather || !c.rates || !c.climate || !c.llm) {
    return Promise.resolve(new Response(JSON.stringify({ ok: false, error: 'preview_booting', message: '预览内核尚未就绪，请稍候重试' }), { status: 503, headers: CT_JSON }));
  }
  /* 桩模式下的 LLM 路由恒为 demo：密钥不出浏览器、不上游；HTTP 服务器透传模式不使用此分支。 */
  var stripKeys = path.lastIndexOf('/api/llm/', 0) === 0;
  return toPreviewRequest(u, input, init, stripKeys).then(function (req) {
    if (path === '/api/weather') return c.weather.handleWeather(req);
    if (path === '/api/rates') return c.rates.handleRates(req);
    if (path.lastIndexOf('/api/climate/', 0) === 0) {
      if (!climateContext) climateContext = c.climate.createClimateContext({
        dataMode: 'sample', capturedAt: ensureData().manifest.captured_at,
        fetch: function (input) { return samples().replay(input); }
      });
      return c.climate.handleClimateRoute(req, climateSnapshot, climateContext);
    }
    if (stripKeys) return c.llm.handleLlmRoute(req);
    /* GE 专属代理（预览版无 GE）与未知 /api 路由：按不可达语义 */
    return new Response('', { status: 503, statusText: 'offline-sample-missing' });
  }).catch(function (err) {
    return new Response(JSON.stringify({ ok: false, error: 'preview_error', message: String((err && err.message) || err) }), { status: 500, headers: CT_JSON });
  });
}
function detectMode() {
  if (!modePromise) {
    if (FILE_PROTO) { modePromise = Promise.resolve('stub'); }
    else {
      modePromise = RAW_FETCH('/api/health', { signal: AbortSignal.timeout(1500) })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { return (j && j.ok && j.service === 'earth-showroom') ? 'server' : 'stub'; })
        .catch(function () { return 'stub'; });
    }
  }
  return modePromise;
}
window.fetch = function (input, init) {
  var u = '';
  try {
    u = (typeof input === 'string' || input instanceof URL) ? String(input) : ((input && input.url) || '');
  } catch (e) { u = ''; }
  /* /api 识别兼顾绝对 URL（Request 对象的 url 恒为绝对形态）：同源 /api 在桩模式下也应走内联内核，
     否则会误入上游重放桩按未知 host 合成 503。Node 自测 shim 无 location.href/origin，try 内自动退化为仅相对路径识别。 */
  var apiPath = null;
  if (u.lastIndexOf('/api/', 0) === 0) {
    apiPath = u;
  } else {
    try {
      var abs = new URL(u, window.location.href);
      if (abs.origin === window.location.origin && abs.pathname.lastIndexOf('/api/', 0) === 0) {
        apiPath = abs.pathname + abs.search;
      }
    } catch (e) { /* 非同源或解析失败：按上游重放路径处理 */ }
  }
  if (apiPath) {
    return detectMode().then(function (mode) {
      return mode === 'stub' ? handleApi(apiPath, input, init) : RAW_FETCH(input, init);
    });
  }
  return detectMode().then(function (mode) {
    if (mode !== 'stub') return RAW_FETCH(input, init);
    var url;
    try { url = new URL(u); } catch (e) { return new Response('', { status: 503 }); }
    return replayUpstream(url);
  });
};
window.__GE_PREVIEW__ = {
  handleApi: handleApi, replayUpstream: replayUpstream, lookupSample: lookupSample,
  syntheticHealth: syntheticHealth, detectMode: detectMode
};
})();
`;

/* ---------- 产物 README 模板 ---------- */
const README_MD = `# 城市气候风险哨兵 · 单文件预览版

**双击 \`城市气候风险哨兵-离线预览.html\` 即可演示**——无需 Node、无需安装、无需联网。

## 这是什么

- 主版本（项目根目录，经 \`node serve.mjs\` 运行）的单文件预览构建产物，用于快速查看界面与核心研判流程。
- 预览版保留真实 \`core.mjs\` 的参数校验、白名单、风险契约、熔断与缓存逻辑；只替换数据源，不放宽校验。
- 完整在线能力请运行主版本：\`node serve.mjs\` → http://localhost:8787 。

## 从一个事件开始

1. 选择首页的 **河南特大暴雨**。默认停在 2021 年 7 月 20 日 17 时，降水量对应此前一小时。ERA5 和 ECMWF IFS 是两套模型资料，郑州国家气象站记录单独列出。
2. 拖动时间轴，按左右方向键逐小时移动。固定 A 后移动到 B 查看差值，或切换为跨城比较。点曲线检查来源和网格位置。按 Esc 回到现在。
3. 同样可以离线重放京津冀高温、台风“摩羯”和台风“海贝思”。CSV 含时间、单位、资料来源、缺测标记和回放片段。
4. 从 **中国全境** 进入 34 个省级分组，按名称、拼音或首字母查找 418 个代表点。离线天气样例主要覆盖精选八城，其他位置会标明缺口。

历史资料采用 Open-Meteo、JMA 及各事件官方记录，地形采用 NOAA ETOPO1。地名来源包括 cn-division、© GeoNames（CC BY 4.0）和 Wikidata。第三方许可随 HTML 的 preview-licenses 数据块分发。手动打开外部原文链接需要联网。

## 运行模式

| 打开方式 | 数据与智能体 |
|---|---|
| \`file://\` 双击 | 内联事件包、名录、冻结样例和本地规则规划器，页面不主动外联 |
| HTTP + 主版本服务器 | \`/api/health\` 识别成功后，\`/api/*\`（包括 \`/api/llm/*\`）透传真实服务器；数据与 LLM 能力由服务器配置决定 |
| HTTP 静态托管 | 健康探测失败后使用内置离线桩，行为与 \`file://\` 相同 |

## 预览版边界

- **数据**：冻结样例由 \`work/build-sample-data.mjs\` 录制，保留原始时间戳与采集时间；样例未覆盖的上游在桩模式下如实返回不可达，不伪造数据。
- **智能体**：默认执行温度、空气、洪涝、气旋、地震、野火、灾害事件、SDG 八步；七灾种展示风险或证据状态，洪涝当前不评级，SDG 为国家层面背景。
- **上帝视角**：预览版不含上帝视角，请运行主版本体验。
- **渲染**：预览版内联 Three.js WebGL 构建，不使用 WebGPU；主版本优先 WebGPU/TSL，失败后降级到 WebGL2。
- **CDN**：预览版禁用 CDN 回退；\`file://\` 打开时不会主动发起 HTTP/HTTPS 请求。

## 打开方式

1. **双击** \`城市气候风险哨兵-离线预览.html\`（file:// 直开，零环境）。
2. 或经主版本本地服务器：\`node serve.mjs\` 后打开 \`http://localhost:8787/offline-preview/城市气候风险哨兵-离线预览.html\`。服务器可达时 API 请求会透传真实服务；上帝视角仍禁用，CDN 回退仍禁用。
3. 任意纯静态托管同样可用；健康探测失败时自动进入内置离线桩。

> 容器镜像按 \`.dockerignore\` 排除 \`offline-preview/\`，预览版不随镜像分发，仅宿主目录可用。

## 维护

- 纯构建产物，**禁止手工编辑**：\`node work/build-standalone.mjs\` 整目录重建；
  \`node work/build-standalone.mjs --check\` 重建期望产物并与现存文件逐字节比对，漂移即非 0。
- 浏览器要求：Chrome/Edge ≥ 111、Firefox ≥ 115、Safari ≥ 17。
`;

/* ---------- 资源收集 ---------- */
function collectSampleData() {
  const manifestPath = path.join(ROOT, 'data', 'samples', 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error('[build] data/samples/manifest.json 不存在：先运行 node work/build-sample-data.mjs 录制样例');
  }
  const manifest = JSON.parse(readText(manifestPath));
  const upstreamDir = path.join(ROOT, 'data', 'samples', 'upstream');
  const files = {};
  if (existsSync(upstreamDir)) {
    for (const host of readdirSync(upstreamDir)) {
      const hostDir = path.join(upstreamDir, host);
      if (!statSync(hostDir).isDirectory()) continue;
      for (const f of readdirSync(hostDir)) {
        /* 样例正文归一为 LF 再内联：产物字节与工作区换行风格无关（LF/CRLF 检出得到同一份产物），
           校验侧按同一规则双边归一比对，除换行外仍逐字节一致。 */
        files['upstream/' + host + '/' + f] = readText(path.join(hostDir, f));
      }
    }
  }
  const missing = (manifest.routes || []).filter((r) => files[r.file] == null);
  if (missing.length) throw new Error('[build] manifest 引用的样例文件缺失：' + missing.map((r) => r.file).join(', '));
  return { manifest, files };
}

/* ---------- 组装（build 与 --check 共用，保证逐字节确定性） ---------- */
function assemble() {
  const indexRaw = readFileSync(SRC_INDEX, 'utf8');
  const EOL = detectEol(indexRaw); /* 产物换行风格跟随主源码（CRLF 工作区 → 全 CRLF 产物） */
  const html = toLf(indexRaw);
  const i18nextSrc = readText(path.join(ROOT, 'vendor/i18next/27.2.7/i18next.min.js'));
  const localeSrc = readText(path.join(ROOT, 'src/locales/resources.generated.js'));
  assertNoScriptTerminator(i18nextSrc, 'i18next.min.js');
  assertNoScriptTerminator(localeSrc, 'resources.generated.js');

  /* 内联源读取与断言 */
  const threeDir = path.join(ROOT, 'vendor', 'three', '0.185.0');
  const coreSrc = readText(path.join(threeDir, 'build', 'three.core.js'));
  const moduleSrc = readText(path.join(threeDir, 'build', 'three.module.js'));
  const ocSrc = readText(path.join(threeDir, 'examples', 'jsm', 'controls', 'OrbitControls.js'));
  assertNoScriptTerminator(coreSrc, 'three.core.js');
  assertNoScriptTerminator(moduleSrc, 'three.module.js');
  assertNoScriptTerminator(ocSrc, 'OrbitControls.js');

  const cores = [
    { key: 'weather', rel: 'supabase/functions/weather/core.mjs', exports: ['handleWeather'] },
    { key: 'rates', rel: 'supabase/functions/rates/core.mjs', exports: ['handleRates'] },
    { key: 'climate', rel: 'supabase/functions/climate/core.mjs', exports: ['handleClimateRoute', 'createClimateContext'] },
    { key: 'llm', rel: 'supabase/functions/llm/core.mjs', exports: ['handleLlmRoute'] },
  ].map((c) => {
    const src = readText(path.join(ROOT, c.rel));
    assertNoScriptTerminator(src, c.rel);
    if (/^\s*import[\s{]/m.test(src)) throw new Error(`[build] ${c.rel} 含 import 语句，预览内联要求自包含`);
    return { ...c, src };
  });

  const coreT = transformCore(coreSrc);
  const moduleT = transformModule(moduleSrc);
  const ocT = transformOrbitControls(ocSrc);
  smokeTestThree(coreT, moduleT, ocT);

  /* auto-animate：主版本按需 import('auto-animate')，预览版内联为全局（P6 剥离 importmap 后仍可用） */
  const aaSrc = readText(path.join(ROOT, 'vendor', 'auto-animate', '0.10.2', 'index.min.js'));
  assertNoScriptTerminator(aaSrc, 'auto-animate/index.min.js');
  const aaT = transformAutoAnimate(aaSrc);
  smokeTestAutoAnimate(aaT);

  const { manifest, files } = collectSampleData();
  /* 内联完整性校验（防复发，2026-10-07）：P0/P1 所需样例签名必须全部可命中，缺失即构建失败。
     REQUIRED_COVERAGE/coverageGaps 与录制管线共用单一事实源（work/build-sample-data.mjs）。 */
  const coverageGapsList = coverageGaps(manifest);
  if (coverageGapsList.length) {
    throw new Error('[build] 内联完整性校验失败（P0 样例缺失 ' + coverageGapsList.length + ' 项，'
      + 'REQUIRED 共 ' + REQUIRED_COVERAGE.length + ' 项；先重跑 node work/build-sample-data.mjs）：\n  - '
      + coverageGapsList.join('\n  - '));
  }
  const sdgRaw = readText(path.join(ROOT, 'data', 'climate', 'sdg-indicators-v1.json'));
  JSON.parse(sdgRaw); /* 语法兜底 */

  const dataJson = escapeJsonForHtml(JSON.stringify({ manifest, files }));
  const sdgJson = escapeJsonForHtml(sdgRaw);
  const eventIndex = JSON.parse(readText(path.join(ROOT, 'data/events/manifest.json')));
  const atlas = { 'china/places-v1.json': JSON.parse(readText(path.join(ROOT, 'data/china/places-v1.json'))),
    'events/manifest.json': eventIndex };
  for (const e of eventIndex.cases) {
    if (!/^[a-z]+-v\d+\.json$/.test(e.path)) throw new Error('Invalid event path');
    atlas['events/' + e.path] = JSON.parse(readText(path.join(ROOT, 'data/events', e.path)));
  }
  const plotSrc = readText(path.join(ROOT, 'vendor/uplot/1.6.32/uPlot.iife.min.js'));
  const licenses = Object.fromEntries(Object.entries({
    'Three.js 0.185.0': 'vendor/three/0.185.0/LICENSE',
    'uPlot 1.6.32': 'vendor/uplot/1.6.32/LICENSE',
    'i18next 27.2.7': 'vendor/i18next/27.2.7/LICENSE',
    '@formkit/auto-animate 0.10.2': 'vendor/auto-animate/0.10.2/LICENSE',
    'cn-division 2026.0.1': 'data/china/LICENSE.cn-division.txt'
  }).map(([name,file]) => [name, readText(path.join(ROOT,file))]));
  const plotCss = readText(path.join(ROOT, 'vendor/uplot/1.6.32/uPlot.min.css'));
  assertNoScriptTerminator(plotSrc, 'uPlot');
  if (/<\/style/i.test(plotCss)) throw new Error('Unexpected style terminator');

  const coreModules = cores.map((c) =>
    '<script type="module">\n/* [预览版内联 ' + c.rel + ' —— 真实核心，承担校验/契约/熔断/缓存] */\n'
    + c.src + '\nwindow.__PREVIEW_CORES__ = window.__PREVIEW_CORES__ || {};\n'
    + 'window.__PREVIEW_CORES__.' + c.key + ' = { ' + c.exports.join(', ') + ' };\n</script>'
  ).join('\n');

  const resources = [
    '<!-- [由 work/build-standalone.mjs 生成 —— 单文件离线预览版内联资源，禁止手工编辑] -->',
    '<script type="application/json" id="ge-preview-data">' + dataJson + '</script>',
    '<script type="application/json" id="ge-preview-sdg">' + sdgJson + '</script>',
    '<script type="application/json" id="preview-licenses">' + escapeJsonForHtml(JSON.stringify(licenses)) + '</script>',
    '<script type="application/octet-stream" id="relief-preview">' + readFileSync(path.join(ROOT, 'data/relief/etopo1-8m.bin')).toString('base64') + '</script>',
    '<script type="application/json" id="atlas-preview">' + escapeJsonForHtml(JSON.stringify(atlas)) + '</script>',
    '<script>\n/* [预览版内联 vendor/three/0.185.0/build/three.core.js —— ESM→全局变换] */\n' + coreT + '\n</script>',
    '<script>\n/* [预览版内联 vendor/three/0.185.0/build/three.module.js —— ESM→全局变换，WebGL 构建] */\n' + moduleT + '\n</script>',
    '<script>\n/* [预览版内联 vendor/three/0.185.0/examples/jsm/controls/OrbitControls.js —— ESM→全局变换] */\n' + ocT + '\n</script>',
    '<script>\n/* [预览版内联 vendor/auto-animate/0.10.2/index.min.js —— ESM→全局变换，供 maLoadAutoAnimate() 读取] */\n' + aaT + '\n</script>',
    coreModules,
  ].join('\n');

  let out = html;
  out = patchOnce(out, '<link rel="stylesheet" href="./vendor/uplot/1.6.32/uPlot.min.css">',
    '<style id="uplot-style">\n' + plotCss + '\n</style>', 'uPlot CSS');
  out = patchOnce(out, '<script src="./vendor/uplot/1.6.32/uPlot.iife.min.js"></script>',
    '<script id="uplot-runtime">\n' + plotSrc + '\n</script>', 'uPlot JS');

  /* P0 i18n：UMD、六语资源和预览覆盖全部内联，file:// 下零请求 */
  out = patchOnce(out, '<script src="./src/locales/resources.generated.js"></script>',
    '<script id="i18n-resources">\n' + localeSrc + '\n</script>', 'P0a 六语资源');
  out = patchOnce(out, '<script src="./vendor/i18next/27.2.7/i18next.min.js"></script>',
    '<script id="i18next-runtime">\n' + i18nextSrc + '\n</script>', 'P0b i18next UMD');
  out = patchOnce(out, '<script>window.__I18N_PREVIEW_OVERRIDES__ = null;</script>',
    '<script>window.__I18N_PREVIEW_OVERRIDES__ = ' + escapeJsonForHtml(JSON.stringify(PREVIEW_OVERRIDES)) + ';</script>', 'P0c 预览六语覆盖');

  /* P1 head 注入预览运行时（先于主模块的 fetch 包装安装，链式兼容） */
  out = patchOnce(out, '<link rel="icon" href="data:,">',
    '<link rel="icon" href="data:,">\n<script id="ge-preview-runtime">\n' + RUNTIME_JS + '</script>', 'P1 预览运行时');

  /* P2 主模块前注入内联资源（数据块 + three 全局化 + 四个真实 core 模块） */
  out = patchOnce(out, '<script type="module">', resources + '\n<script type="module">', 'P2 内联资源');

  /* P3 loadLibraries：CDN 镜像回退 → 内联全局兜底（禁用偷偷外联 + file:// 可加载） */
  out = patchOnce(out,
    '  if (!THREE) {\n    try {\n      THREE = await import(CFG.THREE_WEBGPU_MIRROR);\n      if (THREE && THREE.Scene) source = \'three.webgpu\';\n      else THREE = null;\n    } catch (err) { THREE = null; }\n  }\n  if (!THREE) {\n    try {\n      THREE = await import(CFG.THREE_MODULE_MIRROR);\n      if (THREE && THREE.Scene) source = \'three.module\';\n      else THREE = null;\n    } catch (err) { THREE = null; }\n  }',
    '  if (!THREE && window.THREE && window.THREE.Scene) {\n    /* 预览版：内联 WebGL 构建兜底（CDN 镜像回退已禁用，零外联） */\n    THREE = window.THREE;\n    source = \'three.module\';\n  }', 'P3a three CDN 兜底');
  out = patchOnce(out,
    '  if (!OrbitControls) {\n    try {\n      const m = await import(CFG.THREE_ADDONS_MIRROR + \'controls/OrbitControls.js\');\n      OrbitControls = m && m.OrbitControls ? m.OrbitControls : null;\n    } catch (err) { OrbitControls = null; }\n  }',
    '  if (!OrbitControls && window.__THREE_ADDONS__ && window.__THREE_ADDONS__.OrbitControls) {\n    /* 预览版：内联 addons 兜底（CDN 镜像回退已禁用，零外联） */\n    OrbitControls = window.__THREE_ADDONS__.OrbitControls;\n  }', 'P3b addons CDN 兜底');

  /* P4 上帝视角预览版禁用（按钮/分享直达/boot 恢复全部收敛于 setGodsEye） */
  out = patchOnce(out,
    'function setGodsEye(on) {\n  if (on === GE.active || (on && GE.loading)) return;',
    'function setGodsEye(on) {\n  if (on === GE.active || (on && GE.loading)) return;\n  if (window.__GE_PREVIEW__ && on && !GE.active) {\n    /* 预览版：上帝视角不可用（Cesium Workers 无法 file:// 零外联运行），诚实提示。\n       announce 仅达屏幕阅读器（GUI 验收 2026-11-18：视觉用户点开关零反馈），补视觉 toast */\n    const gePreviewMsg = T(\'preview.ge.disabled\', \'预览版不含上帝视角：完整上帝视角请运行主版本（node serve.mjs）\');\n    announce(gePreviewMsg);\n    if (typeof showToast === \'function\') showToast(gePreviewMsg, \'info\');\n    if (EL.tglGodsEye) EL.tglGodsEye.setAttribute(\'aria-checked\', \'false\');\n    return;\n  }', 'P4 GE 拦截');

  /* P5 预览标题/横幅/GE 提示已由 P0c 六语资源覆盖，不再补丁旧 I18N.en 字典 */

  /* P6 剥离 importmap（runner 阶段 8 留档 P3 待办）：预览版 three / auto-animate 已全局化内联，
     四条裸 specifier 导入（'three'/'three-webgl'/'three/addons/…'/'auto-animate'）均在 try/catch
     内并有内联兜底；保留 importmap 只会让 file:// 页面产生指向不存在路径的 CORS 网络噪声。
     按整块 <script type="importmap">…</script> 定位（条目增减不再漂移锚点），仍要求恰好 1 处。 */
  const importmapRe = /<script type="importmap">[\s\S]*?<\/script>\n?/g;
  const importmapHits = (out.match(importmapRe) || []).length;
  if (importmapHits !== 1) throw new Error(`[build] 补丁锚点非唯一（P6 importmap 剥离）：命中 ${importmapHits} 次`);
  out = out.replace(importmapRe, () => '<!-- [预览版] importmap 已剥离：three / auto-animate 全局化内联 + 裸 specifier 导入 try/catch 兜底（消除 file:// CORS 噪声） -->\n');

  /* 结构断言：CDN 回退链已消失、运行时/资源就位、importmap 已剥离、八项默认流程来自主源码且无产物补步 */
  if (out.includes('import(CFG.THREE')) throw new Error('[build] 结构断言失败：仍残留 CDN 镜像 import');
  if (out.includes('src="./src/locales/') || out.includes('src="./vendor/i18next/')) throw new Error('[build] 结构断言失败：i18n 资源未内联');
  if (out.includes('type="importmap"')) throw new Error('[build] 结构断言失败：importmap 未剥离');
  for (const marker of ['__GE_PREVIEW__', 'ge-preview-data', 'ge-preview-sdg', 'ge-preview-runtime',
    '__I18N_RESOURCES__', '__I18N_PREVIEW_OVERRIDES__', 'window.THREE = Object.assign', 'window.__PREVIEW_CORES__',
    'window.__AUTO_ANIMATE__', 'atlas-preview', 'relief-preview', 'preview-licenses', 'uplot-runtime']) {
    if (!out.includes(marker)) throw new Error('[build] 结构断言失败：缺少 ' + marker);
  }

  if (!out.includes('const MA_DEFAULT_STEPS = [')) throw new Error('[build] 结构断言失败：主源码缺少 MA_DEFAULT_STEPS 八项默认流程');
  if (out.includes('预览版补步')) throw new Error('[build] 结构断言失败：残留预览版补步补丁');

  /* HTML 按主源码换行风格还原（CRLF 工作区 → CRLF 产物）；README 为 ASCII/Markdown 模板，
     保持脚本一贯的 LF 输出，避免重建时与已提交产物产生仅换行差异的往返改动。
     --check 对两者都做双边归一比对，两种工作区均成立。 */
  return { html: toEol(out, EOL), readme: README_MD };
}

/* ---------- 主流程 ---------- */
function build() {
  console.log('[preview] 开始组装单文件离线预览版…');
  const t0 = Date.now();
  const { html, readme } = assemble();
  // Update only our own two outputs. Keep any user exports in the folder.
  mkdirSync(DEST, { recursive: true });
  writeFileSync(path.join(DEST, HTML_NAME), html);
  writeFileSync(path.join(DEST, 'README.md'), readme);
  const mb = (Buffer.byteLength(html) / 1048576).toFixed(2);
  console.log(`[preview] 产物：offline-preview/${HTML_NAME}（${mb} MB）+ README.md，用时 ${Date.now() - t0}ms`);
  console.log('[preview] 双击即可演示（file:// 零外联）；经本地服务器打开时自动透传真实服务器。');
}

function check() {
  const htmlPath = path.join(DEST, HTML_NAME);
  const readmePath = path.join(DEST, 'README.md');
  if (!existsSync(htmlPath) || !existsSync(readmePath)) {
    console.error('[preview] --check 失败：offline-preview/ 产物缺失，先运行 node work/build-standalone.mjs');
    process.exit(1);
  }
  const { html, readme } = assemble();
  let bad = 0;
  /* 比对前双边统一换行：除换行风格外仍全文逐字节比对（未降级为长度/哈希），
     因此 CRLF 与 LF 工作区都成立，且不会因 Git 换行转换误报漂移。 */
  if (!sameText(readFileSync(htmlPath, 'utf8'), html)) { console.error('  ✗ ' + HTML_NAME + ' 与主版本/样例漂移'); bad++; }
  else console.log('  ✓ ' + HTML_NAME + ' 与主版本/样例一致');
  if (!sameText(readFileSync(readmePath, 'utf8'), readme)) { console.error('  ✗ README.md 与模板漂移'); bad++; }
  else console.log('  ✓ README.md 与模板一致');
  if (bad) { console.error('[preview] --check 失败：' + bad + ' 处漂移，请重新运行 node work/build-standalone.mjs'); process.exit(1); }
  console.log('[preview] --check 通过：产物与主版本/模板逐字节一致');
}

try { if (CHECK) check(); else build(); }
catch (err) { console.error('[preview] 失败：' + ((err && err.message) || err)); process.exit(1); }
