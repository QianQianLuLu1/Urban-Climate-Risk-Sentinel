import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const LANGUAGES = ['ar', 'zh', 'en', 'fr', 'ru', 'es'];
export const LOCALE_DIR = path.join('src', 'locales');
export const GENERATED_REL = `${LOCALE_DIR}/resources.generated.js`;

const COUNTRY_OVERRIDES = {
  '安道尔': 'AD',
  '中非': 'CF',
  '多米尼加': 'DO',
  '埃及': 'EG',
  '几内亚比绍': 'GW',
  '伊朗': 'IR',
  '瑙鲁': 'NR',
  '俄罗斯': 'RU',
  '斯洛伐克': 'SK',
  '索马里': 'SO',
  '阿联酋': 'AE',
  '也门': 'YE',
  '捷克': 'CZ',
  '科特迪瓦': 'CI',
  '刚果（布）': 'CG',
  '刚果（金）': 'CD',
  '朝鲜': 'KP',
  '韩国': 'KR',
  '老挝': 'LA',
  '叙利亚': 'SY',
  '坦桑尼亚': 'TZ',
  '委内瑞拉': 'VE',
  '玻利维亚': 'BO',
  '文莱': 'BN',
  '佛得角': 'CV',
  '斯威士兰': 'SZ',
  '北马其顿': 'MK',
  '东帝汶': 'TL',
  '巴勒斯坦': 'PS',
};

const normalizeName = (value) => String(value || '')
  .normalize('NFKC')
  .toLowerCase()
  .replace(/[\s·・.'’\-_()（）]/g, '');

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
}

function inlineJson(html, id) {
  const marker = `<script id="${id}"`;
  const start = html.indexOf(marker);
  if (start < 0) throw new Error(`index.html 缺少 ${id}`);
  const open = html.indexOf('>', start);
  const close = html.indexOf('</script>', open);
  if (open < 0 || close < 0) throw new Error(`index.html 的 ${id} 标签不完整`);
  return JSON.parse(html.slice(open + 1, close));
}

export function placeholders(value) {
  return [...String(value).matchAll(/{{\s*([\w.]+)\s*}}/g)].map((match) => match[1]).sort();
}

export function loadLocales(root) {
  const resources = {};
  for (const language of LANGUAGES) {
    const file = path.join(root, LOCALE_DIR, `${language}.json`);
    if (!existsSync(file)) throw new Error(`缺少语言资源：${path.relative(root, file)}`);
    const data = readJson(file);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${language}.json 顶层必须是对象`);
    for (const [key, value] of Object.entries(data)) {
      if (typeof value !== 'string' || !value.trim()) throw new Error(`${language}.json: ${key} 必须是非空字符串`);
      if (/%(?:1|2)/.test(value)) throw new Error(`${language}.json: ${key} 仍使用 %1/%2 插值`);
    }
    resources[language] = data;
  }
  return resources;
}

export function validateLocales(resources) {
  const expected = Object.keys(resources.en || {}).sort();
  if (!expected.length) throw new Error('en.json 不能为空');
  for (const language of LANGUAGES) {
    const keys = Object.keys(resources[language] || {}).sort();
    const missing = expected.filter((key) => !keys.includes(key));
    const extra = keys.filter((key) => !expected.includes(key));
    if (missing.length || extra.length) {
      throw new Error(`${language}.json 键集合不一致：缺少 ${missing.slice(0, 12).join(', ') || '无'}；多出 ${extra.slice(0, 12).join(', ') || '无'}`);
    }
    for (const key of expected) {
      const actual = placeholders(resources[language][key]);
      const reference = placeholders(resources.en[key]);
      if (JSON.stringify(actual) !== JSON.stringify(reference)) {
        throw new Error(`${language}.json: ${key} 占位符不一致，应为 ${reference.join(', ') || '无'}，实际为 ${actual.join(', ') || '无'}`);
      }
    }
  }
  return expected;
}

export function buildCountryCodes(root) {
  const html = readFileSync(path.join(root, 'index.html'), 'utf8');
  const capitals = inlineJson(html, 'data-capitals').cities;
  const featured = inlineJson(html, 'data-cities').cities;
  const snapshot = readJson(path.join(root, 'data', 'climate', 'sdg-indicators-v1.json'));
  if (!Array.isArray(capitals) || capitals.length !== 193) throw new Error(`data-capitals 应为 193 城，实际 ${capitals?.length}`);
  if (!Array.isArray(featured) || featured.length !== 8) throw new Error(`data-cities 应为 8 城，实际 ${featured?.length}`);
  const ids = new Map();
  const byName = new Map();
  const addName = (name, iso2) => {
    const key = normalizeName(name);
    if (!key) return;
    if (!byName.has(key)) byName.set(key, new Set());
    byName.get(key).add(iso2);
  };
  for (const country of snapshot.countries) {
    if (!/^[A-Z]{2}$/.test(country.iso2)) throw new Error(`SDG 快照 ISO2 非法：${country.iso2}`);
    addName(country.name_en, country.iso2);
    addName(country.name_zh, country.iso2);
  }
  const map = {};
  const unresolved = [];
  for (const city of [...featured, ...capitals]) {
    if (!city.id) throw new Error('城市 id 缺失');
    const override = COUNTRY_OVERRIDES[city.country];
    const matches = override ? new Set([override]) : (byName.get(normalizeName(city.country)) || new Set());
    if (matches.size !== 1) unresolved.push(`${city.id}:${city.country}:${[...matches].join('/') || '无匹配'}`);
    else {
      const iso2 = [...matches][0];
      if (ids.has(city.id) && ids.get(city.id) !== iso2) throw new Error(`城市 id 重复且国家冲突：${city.id}`);
      ids.set(city.id, iso2);
      map[city.id] = iso2;
    }
  }
  if (unresolved.length) throw new Error(`首都国家 ISO2 无法唯一匹配，请添加显式审核覆盖：\n${unresolved.join('\n')}`);
  return Object.fromEntries(Object.entries(map).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function safeJson(value) {
  return JSON.stringify(value, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function generateResources(resources, countryCodes) {
  const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const ordered = {};
  for (const language of LANGUAGES) {
    ordered[language] = { translation: Object.fromEntries(Object.entries(resources[language]).sort(([a], [b]) => byKey(a, b))) };
  }
  const source = `/* 由 work/build-locales.mjs 生成，请勿手改。 */\nwindow.__I18N_RESOURCES__ = ${safeJson(ordered)};\nwindow.__I18N_COUNTRY_CODES__ = ${safeJson(countryCodes)};\n`;
  if (/<\/script|<!--/i.test(source)) throw new Error('生成的资源包含不可安全内联的序列');
  return source;
}

export function validateIndexReferences(root, resources) {
  const html = readFileSync(path.join(root, 'index.html'), 'utf8');
  const keys = new Set();
  for (const match of html.matchAll(/data-i18n(?:-aria|-ph|-title|-description|-aria-role)?="([^"]+)"/g)) keys.add(match[1]);
  for (const match of html.matchAll(/\bT\(\s*['"]([^'"]+)['"]/g)) if (!match[1].endsWith('.')) keys.add(match[1]);
  for (const match of html.matchAll(/(?:window\.)?i18next\.t\(\s*['"]([^'"]+)['"]/g)) if (!match[1].endsWith('.')) keys.add(match[1]);
  for (const match of html.matchAll(/(?:labelKey|hintKey|loadingKey|noteKey|translationKey)\s*[:=]\s*['"]([^'"]+)['"]/g)) keys.add(match[1]);
  for (const match of html.matchAll(/['"`]((?:ge|ma|common|errors|a11y|risk|hz|prompt|editorial|weather|rates|settings|sdg|list|detail|home|hero|entry|banner|opt|view|time|orbit)\.[A-Za-z0-9_.]+)['"`]/g)) {
    if (!match[1].endsWith('.')) keys.add(match[1]);
  }
  const missing = [...keys].filter((key) => !(key in resources.en)).sort();
  if (missing.length) throw new Error(`index.html 引用了缺失的语言键：\n${missing.join('\n')}`);
  const dynamicPrefixes = [...new Set([...html.matchAll(/\bT\(\s*['"]([^'"]+\.)['"]\s*\+/g)].map((match) => match[1]))];
  const missingPrefixes = dynamicPrefixes.filter((prefix) => !Object.keys(resources.en).some((key) => key.startsWith(prefix)));
  if (missingPrefixes.length) throw new Error(`动态语言键前缀缺少资源：${missingPrefixes.join(', ')}`);
  return [...keys].sort();
}
