#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildCountryCodes, generateResources, GENERATED_REL, loadLocales, validateIndexReferences, validateLocales } from './locales-core.mjs';
import { sameText } from './eol.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  const resources = loadLocales(ROOT);
  const keys = validateLocales(resources);
  validateIndexReferences(ROOT, resources);
  const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const autonyms = { ar: 'العربية', zh: '中文', en: 'English', fr: 'Français', ru: 'Русский', es: 'Español' };
  for (const [language, label] of Object.entries(autonyms)) {
    const count = html.split(`<option value="${language}">${label}</option>`).length - 1;
    if (count !== 1) throw new Error(`语言选择器缺少或不唯一 ${language} autonym（应仅在设置面板出现 1 次，实际 ${count} 次）`);
  }
  if (html.includes('id="btnLang"')) throw new Error('旧二态语言按钮仍未移除');
  const resourceAt = html.indexOf('src="./src/locales/resources.generated.js"');
  const vendorAt = html.indexOf('src="./vendor/i18next/27.2.7/i18next.min.js"');
  const bootstrapAt = html.indexOf('<script id="i18n-bootstrap">');
  if (!(resourceAt > 0 && vendorAt > resourceAt && bootstrapAt > vendorAt)) throw new Error('i18n 脚本顺序必须为 resources → i18next UMD → bootstrap');
  if (/i18next-http-backend|i18next-browser-languagedetector/.test(html)) throw new Error('不应引入 HTTP backend 或浏览器语言检测包');
  const generated = path.join(ROOT, GENERATED_REL);
  if (!existsSync(generated)) throw new Error('缺少 resources.generated.js，请运行 npm run locales:build');
  const countryCodes = buildCountryCodes(ROOT);
  for (const language of ['ar', 'zh', 'en', 'fr', 'ru', 'es']) {
    const names = new Intl.DisplayNames([language], { type: 'region' });
    for (const [id, iso2] of Object.entries(countryCodes)) if (!names.of(iso2)) throw new Error(`${language} 无法显示国家名：${id}/${iso2}`);
  }
  const expected = generateResources(resources, countryCodes);
  /* 比对前双边统一换行：生成物以 LF 拼写，工作区检出为 CRLF，仅换行差异不得判为漂移 */
  if (!sameText(readFileSync(generated, 'utf8'), expected)) throw new Error('resources.generated.js 与 JSON 不一致');
  const vendor = path.join(ROOT, 'vendor/i18next/27.2.7/i18next.min.js');
  if (!existsSync(vendor)) throw new Error('缺少本地 i18next UMD，请运行 npm run fetch:vendor');
  const syntax = spawnSync(process.execPath, ['--check', generated], { encoding: 'utf8' });
  if (syntax.status !== 0) throw new Error(syntax.stderr || 'resources.generated.js 语法错误');
  console.log(`[locales] 通过：6 种语言 / ${keys.length} 键 / 占位符一致 / 页面引用完整 / 国家映射完整 / 生成物无漂移`);
} catch (error) {
  console.error(`[locales] 失败：${error.message}`);
  process.exit(1);
}
