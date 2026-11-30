#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCountryCodes, generateResources, GENERATED_REL, loadLocales, validateLocales, validateIndexReferences } from './locales-core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resources = loadLocales(ROOT);
const keys = validateLocales(resources);
const references = validateIndexReferences(ROOT, resources);
const countryCodes = buildCountryCodes(ROOT);
const output = generateResources(resources, countryCodes);
const file = path.join(ROOT, GENERATED_REL);
const check = process.argv.includes('--check');
if (check) {
  if (readFileSync(file, 'utf8') !== output) {
    console.error('[locales] 生成产物漂移，请运行 npm run locales:build');
    process.exit(1);
  }
  console.log(`[locales] 检查通过：6 种语言 / ${keys.length} 键 / ${references.length} 个页面引用 / ${Object.keys(countryCodes).length} 个国家映射`);
} else {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, output);
  console.log(`[locales] 已生成 ${GENERATED_REL}：6 种语言 / ${keys.length} 键 / ${Object.keys(countryCodes).length} 个国家映射`);
}
