import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { buildCountryCodes, generateResources, GENERATED_REL, LANGUAGES, loadLocales, placeholders, validateIndexReferences, validateLocales } from './locales-core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const umd = readFileSync(path.join(ROOT, 'vendor/i18next/27.2.7/i18next.min.js'), 'utf8');
const bundle = readFileSync(path.join(ROOT, GENERATED_REL), 'utf8');
const bootstrap = html.match(/<script id="i18n-bootstrap">([\s\S]*?)<\/script>/)?.[1];
assert.ok(bootstrap, '缺少 i18n-bootstrap');

function sandbox({ saved = null, languages = ['en-US'], withUmd = true, withResources = true, storageThrows = false } = {}) {
  const attributes = {};
  const storage = {
    getItem() { if (storageThrows) throw new Error('storage blocked'); return saved; },
    setItem() { if (storageThrows) throw new Error('storage blocked'); }
  };
  const context = {
    console,
    setTimeout() { return 1; },
    navigator: { language: languages[0], languages },
    localStorage: storage,
    document: { documentElement: { setAttribute(name, value) { attributes[name] = value; }, removeAttribute(name) { delete attributes[name]; } }, querySelector() { return null; } }
  };
  context.window = context;
  context.self = context;
  vm.createContext(context);
  if (withUmd) vm.runInContext(umd, context, { filename: 'i18next.min.js' });
  if (withResources) vm.runInContext(bundle, context, { filename: 'resources.generated.js' });
  vm.runInContext(bootstrap, context, { filename: 'i18n-bootstrap.js' });
  return { context, attributes };
}

test('六语言资源键、占位符、页面引用与生成物一致', () => {
  const resources = loadLocales(ROOT);
  const keys = validateLocales(resources);
  assert.ok(keys.length >= 1000);
  assert.deepEqual(Object.keys(resources), LANGUAGES);
  const references = validateIndexReferences(ROOT, resources);
  assert.ok(references.length > 0);
  assert.equal(readFileSync(path.join(ROOT, GENERATED_REL), 'utf8'), generateResources(resources, buildCountryCodes(ROOT)));
  assert.doesNotMatch(bundle, /<\/script|<!--/i);
  for (const language of LANGUAGES) {
    for (const [key, value] of Object.entries(resources[language])) {
      assert.deepEqual(placeholders(value), placeholders(resources.en[key]), `${language}:${key}`);
      assert.doesNotMatch(value, /%(?:1|2)/);
    }
  }
});

test('真实 UMD 与 bootstrap 支持六语、插值和 RTL', async () => {
  const { context, attributes } = sandbox({ saved: 'ar-EG', languages: ['en-US'] });
  assert.equal(context.__EARTH_INITIAL_LANG__, 'ar');
  assert.equal(attributes.lang, 'ar');
  assert.equal(attributes.dir, 'rtl');
  assert.equal(context.__I18N_STATUS__, 'ready');
  assert.equal(context.__earthI18nMeta.normalizeLanguage('fr-CA'), 'fr');
  assert.equal(context.__earthI18nMeta.normalizeLanguage('invalid'), '');
  assert.equal(context.__earthI18nMeta.direction('ar'), 'rtl');
  assert.equal(context.__earthI18nMeta.direction('es'), 'ltr');
  for (const language of LANGUAGES) {
    await context.i18next.changeLanguage(language);
    assert.equal(context.i18next.language, language);
    assert.ok(context.i18next.t('app.title').length > 0);
  }
});

test('浏览器语言检测、非法保存值与存储异常安全回退', () => {
  assert.equal(sandbox({ saved: 'xx', languages: ['fr-CA', 'en-US'] }).context.__EARTH_INITIAL_LANG__, 'fr');
  assert.equal(sandbox({ saved: null, languages: ['de-DE'] }).context.__EARTH_INITIAL_LANG__, 'en');
  const blocked = sandbox({ saved: null, languages: ['zh-CN'], storageThrows: true });
  assert.equal(blocked.context.__EARTH_INITIAL_LANG__, 'zh');
  assert.equal(blocked.context.__I18N_STATUS__, 'ready');
});

test('缺失键按当前语言 → en → zh 回退', async () => {
  const { context } = sandbox();
  context.i18next.addResourceBundle('ar', 'translation', { 'test.onlyAr': 'عربي', 'test.onlyEn': '' });
  context.i18next.addResourceBundle('en', 'translation', { 'test.fallback': 'English fallback' });
  context.i18next.addResourceBundle('zh', 'translation', { 'test.zhOnly': '中文兜底' });
  await context.i18next.changeLanguage('ar');
  assert.equal(context.i18next.t('test.fallback'), 'English fallback');
  assert.equal(context.i18next.t('test.zhOnly'), '中文兜底');
});

test('UMD 或资源缺失时进入稳定失败状态而不抛异常', () => {
  const noUmd = sandbox({ withUmd: false });
  assert.equal(noUmd.context.__I18N_STATUS__, 'I18N_INIT_FAILED');
  assert.equal(noUmd.attributes.lang, 'en');
  const noResources = sandbox({ withResources: false });
  assert.equal(noResources.context.__I18N_STATUS__, 'I18N_INIT_FAILED');
});

test('展示城市国家映射唯一且 ISO2 合法', () => {
  const map = buildCountryCodes(ROOT);
  assert.equal(Object.keys(map).length, 196);
  for (const [id, iso2] of Object.entries(map)) assert.match(iso2, /^[A-Z]{2}$/, id);
});

test('MA 六语建议与 Planner/Verifier 保留工具及 JSON 契约', () => {
  const resources = loadLocales(ROOT);
  const tools = ['climate_heat', 'climate_air', 'climate_flood', 'climate_cyclones', 'climate_earthquakes', 'climate_wildfire', 'climate_disasters', 'climate_sdg'];
  const plannerKeys = ['city', 'city_id', 'need_user', 'question', 'steps', 'tool', 'args', 'why'];
  const verifierKeys = ['risk_level', 'summary', 'findings', 'title', 'detail', 'sufficient', 'missing'];
  const cardPlaceholders = ['hazard', 'badge', 'mode', 'value', 'note', 'missing', 'threshold', 'source', 'time', 'captured'];
  for (const language of LANGUAGES) {
    const planner = resources[language]['prompt.ma.planner'];
    const verifier = resources[language]['prompt.ma.verifier'];
    for (const tool of tools) assert.ok(planner.includes(tool), `${language}: planner 缺少 ${tool}`);
    for (const key of plannerKeys) assert.ok(planner.includes('"' + key + '"'), `${language}: planner 缺少 ${key}`);
    for (const key of verifierKeys) assert.ok(verifier.includes('"' + key + '"'), `${language}: verifier 缺少 ${key}`);
    for (const tool of tools.slice(0, 7)) {
      for (const risk of ['low', 'moderate', 'high', 'severe']) {
        const key = 'ma.advice.' + tool.replace(/^climate_/, '') + '.' + risk;
        assert.ok(resources[language][key]?.trim(), `${language}: 缺少 ${key}`);
      }
    }
    assert.deepEqual(placeholders(resources[language]['ma.brief.card']), [...cardPlaceholders].sort(), `${language}: 简报卡片占位符`);
  }
});
