/* 构建期快照生成器：下载 SDG 指标 → 落盘 data/climate/sdg-indicators-v1.json（版本化本地快照）。
   /api/climate/sdg 运行时只读该快照，零上游依赖——离线或境外网络故障不影响工具可用。
   数据源（免密钥官方开放数据，登记于 DATA_SOURCES.md 第九节）：
   - World Bank Open Data API（主源，CC BY 4.0）：8 个气候/暴露/背景指标，mrnev=1 每指标一次拉全球最新值；
     中文名取 /v2/zh/country 本地化接口。
   - UN Stats SDG API（best effort）：SDG 13.1.1 / 11.5.1 灾害死亡失踪与受灾人数系列；
     任一步骤失败仅记录到 manifest.notes，不阻塞快照生成。
   用法：node work/fetch-climate-data.mjs [--check]
     --check  仅校验现有快照存在且含合法 manifest（不联网），exit 0/1。 */
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'data', 'climate', 'sdg-indicators-v1.json');
const VERSION = 'v1';
const TIMEOUT_MS = 30_000;

/* World Bank 指标集（气候风险相关背景/暴露指标）。
   注：EN.ATM.CO2E.PC / EN.ATM.GHGT.KT.CE 已被 WDI 弃用（2026-10-05 实测 mrnev 无数据），
   CO₂/GHG 改用 EDGAR 口径新码 EN.GHG.* */
const WB_INDICATORS = [
  { code: 'EN.GHG.CO2.PC.CE.AR5', name_zh: 'CO₂人均排放', unit: '吨/人' },
  { code: 'EN.GHG.ALL.MT.CE.AR5', name_zh: '温室气体总排放', unit: 'Mt CO₂当量' },
  { code: 'EN.ATM.PM25.MC.M3', name_zh: 'PM2.5 年均暴露', unit: 'µg/m³' },
  { code: 'EG.FEC.RNEW.ZS', name_zh: '可再生能源消费占比', unit: '%' },
  { code: 'EG.USE.PCAP.KG.OE', name_zh: '人均一次能源消耗', unit: 'kg 石油当量' },
  { code: 'NY.GDP.PCAP.PP.CD', name_zh: '人均GDP（PPP）', unit: '国际元' },
  { code: 'SP.POP.TOTL', name_zh: '总人口', unit: '人' },
  { code: 'SP.URB.TOTL.IN.ZS', name_zh: '城镇人口占比', unit: '%' }
];

/* UN Stats SDG 系列码（goal 13/11 交叉指标，2026-10-05 实测 Series/List 确认） */
const UN_SERIES = [
  { code: 'VC_DSR_MORT', name_zh: '灾害死亡与失踪人数', unit: '人', indicator: '13.1.1/11.5.1' },
  { code: 'VC_DSR_AFFCT', name_zh: '灾害受灾人数', unit: '人', indicator: '13.1.1/11.5.1' }
];

const SNAPSHOT_SOURCES = [
  { name: 'World Bank Open Data API', license: 'CC BY 4.0', url: 'https://api.worldbank.org/v2/' },
  { name: 'UN SDG Indicators Database（UN Stats SDG API）', license: '联合国开放数据', url: 'https://unstats.un.org/sdgapi/' }
];

/* UN areaDesc → WB 英文名的常见差异别名（归一化后比对；未命中项计入 notes.un_unmatched，不猜测） */
const NAME_ALIAS = {
  'united states of america': 'USA',
  'united kingdom of great britain and northern ireland': 'GBR',
  'republic of korea': 'KOR',
  "democratic people's republic of korea": 'PRK',
  'russian federation': 'RUS',
  'iran (islamic republic of)': 'IRN',
  'bolivia (plurinational state of)': 'BOL',
  'venezuela (bolivarian republic of)': 'VEN',
  'viet nam': 'VNM',
  "lao people's democratic republic": 'LAO',
  'türkiye': 'TUR',
  'turkey': 'TUR',
  'syrian arab republic': 'SYR',
  'united republic of tanzania': 'TZA',
  'democratic republic of the congo': 'COD',
  'congo': 'COG',
  'ivory coast': 'CIV',
  'côte d’ivoire': 'CIV',
  'cabo verde': 'CPV',
  'czechia': 'CZE',
  'hong kong sar': 'HKG',
  'china, hong kong sar': 'HKG',
  'china, macao sar': 'MAC',
  'taiwan, province of china': 'TWN',
  'micronesia (federated states of)': 'FSM'
};

function normName(s) {
  return String(s || '')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url.split('?')[0]);
  return res.json();
}

async function fetchWbCountries() {
  /* 真实国家 = region.id !== 'NA'（剔除 aggregates）；中文名取 zh 本地化接口 */
  const [en, zh] = await Promise.all([
    getJson('https://api.worldbank.org/v2/country?format=json&per_page=400'),
    getJson('https://api.worldbank.org/v2/zh/country?format=json&per_page=400')
  ]);
  const zhById = new Map(((zh[1] || [])).map((c) => [c.id, c.name]));
  const list = ((en[1] || [])).filter((c) => c.region && c.region.id !== 'NA').map((c) => ({
    iso3: c.id, iso2: c.iso2Code || '', name_en: c.name || '', name_zh: zhById.get(c.id) || ''
  }));
  if (!list.length) throw new Error('World Bank country list empty');
  return list;
}

async function fetchWbIndicator(code) {
  /* mrnev=1：每国最新非空值，一次请求覆盖全部国家 */
  const data = await getJson(`https://api.worldbank.org/v2/country/all/indicator/${code}?format=json&mrnev=1&per_page=400`);
  const rows = Array.isArray(data) ? (data[1] || []) : [];
  const out = new Map();
  for (const r of rows) {
    if (!r || !r.countryiso3code || r.value === null || r.value === undefined) continue;
    const v = Number(r.value);
    if (!Number.isFinite(v)) continue;
    out.set(r.countryiso3code, { value: Math.round(v * 1000) / 1000, year: Number(r.date) || null });
  }
  if (!out.size) throw new Error(`indicator ${code} returned no data`);
  return out;
}

async function fetchUnSeries(series) {
  /* 全量分页（pageSize=1000，页数上限 20 防失控），按 geoAreaCode 取最新年份非空值。
     行字段（2026-10-05 实测）：geoAreaCode / geoAreaName / timePeriodStart / value */
  const base = `https://unstats.un.org/sdgapi/v1/sdg/Series/Data?seriesCode=${series.code}&pageSize=1000`;
  const first = await getJson(base);
  const pages = Math.min(first.totalPages || 1, 20);
  let rows = Array.isArray(first.data) ? first.data : [];
  for (let p = 2; p <= pages; p++) {
    const d = await getJson(base + '&pageNumber=' + p);
    rows = rows.concat(Array.isArray(d.data) ? d.data : []);
  }
  const latest = new Map();
  for (const r of rows) {
    if (!r || r.value === null || r.value === undefined) continue;
    const v = Number(r.value);
    if (!Number.isFinite(v)) continue;
    const key = String(r.geoAreaCode ?? '');
    const yr = Number(r.timePeriodStart) || Number(r.timePeriodEnd) || 0;
    const prev = latest.get(key);
    if (!prev || yr > prev.year) {
      latest.set(key, { areaDesc: r.geoAreaName || '', areaCode: key, year: yr, value: Math.round(v * 1000) / 1000 });
    }
  }
  return [...latest.values()];
}

async function main() {
  console.log('[fetch-climate] 生成 SDG 快照 → ' + OUT);
  const countries = await fetchWbCountries();
  console.log(`  World Bank 国家（非聚合）: ${countries.length}`);
  const byIso3 = new Map(countries.map((c) => [c.iso3, c]));
  const byNormEn = new Map(countries.map((c) => [normName(c.name_en), c.iso3]));

  /* World Bank 指标（单指标失败仅告警跳过，不阻塞快照） */
  const wb = new Map(); // iso3 -> { code: {value, year} }
  const wbSkipped = [];
  for (const ind of WB_INDICATORS) {
    try {
      const rows = await fetchWbIndicator(ind.code);
      let n = 0;
      for (const [iso3, cell] of rows) {
        if (!byIso3.has(iso3)) continue;
        if (!wb.has(iso3)) wb.set(iso3, {});
        wb.get(iso3)[ind.code] = cell;
        n += 1;
      }
      console.log(`  WB ${ind.code}: ${n} 国`);
    } catch (err) {
      wbSkipped.push(ind.code + ': ' + String(err && err.message || err).slice(0, 100));
      console.log(`  WB ${ind.code} 跳过：${err.message}`);
    }
  }

  /* UN Stats 灾害系列（best effort） */
  const notes = { un_stats: '', un_unmatched: 0, ...(wbSkipped.length ? { wb_skipped: wbSkipped } : {}) };
  const un = new Map(); // iso3 -> [ {series, year, value, name_zh, unit} ]
  try {
    for (const series of UN_SERIES) {
      const rows = await fetchUnSeries(series);
      let matched = 0;
      for (const r of rows) {
        const alias = NAME_ALIAS[normName(r.areaDesc)];
        const iso3 = (alias && byIso3.has(alias) ? alias : null) || byNormEn.get(normName(r.areaDesc)) || null;
        if (!iso3) { notes.un_unmatched += 1; continue; }
        if (!un.has(iso3)) un.set(iso3, []);
        /* 同系列同国取最新年份 */
        const arr = un.get(iso3);
        const prev = arr.find((x) => x.series === series.code);
        if (!prev || r.year > prev.year) {
          if (prev) arr.splice(arr.indexOf(prev), 1);
          arr.push({ series: series.code, name_zh: series.name_zh, unit: series.unit, indicator: series.indicator, year: r.year, value: r.value });
        }
        matched += 1;
      }
      console.log(`  UN ${series.code}: ${rows.length} 区域, 匹配 ${matched}`);
    }
    notes.un_stats = `ok（${UN_SERIES.length} 系列；${notes.un_unmatched} 个区域名未匹配已跳过）`;
  } catch (err) {
    notes.un_stats = `skipped: ${String(err && err.message || err).slice(0, 160)}`;
    console.log('  UN Stats 跳过：' + notes.un_stats);
  }

  const indicators_meta = WB_INDICATORS.map((m) => ({ ...m, provider: 'world-bank' }));
  const snapshot = {
    version: VERSION,
    generated_at: new Date().toISOString(),
    notes,
    sources: SNAPSHOT_SOURCES,
    indicators_meta,
    countries: countries.map((c) => ({
      ...c,
      indicators: wb.get(c.iso3) || {},
      un_sdgs: un.get(c.iso3) || []
    }))
  };

  await mkdir(join(ROOT, 'data', 'climate'), { recursive: true });
  await writeFile(OUT, JSON.stringify(snapshot, null, 2), 'utf8');
  const kb = Math.round(Buffer.byteLength(JSON.stringify(snapshot)) / 1024);
  console.log(`[fetch-climate] 完成：${snapshot.countries.length} 国 / ${kb} KB / 版本 ${VERSION} / ${snapshot.generated_at}`);
}

async function runCheck() {
  try {
    const snap = JSON.parse(await readFile(OUT, 'utf8'));
    if (!snap.version || !snap.generated_at || !Array.isArray(snap.countries) || !snap.countries.length) {
      console.error('[fetch-climate --check] 快照结构不完整: ' + OUT);
      process.exitCode = 1;
      return;
    }
    console.log(`[fetch-climate --check] OK：版本 ${snap.version} / ${snap.countries.length} 国 / generated_at ${snap.generated_at}`);
  } catch (err) {
    console.error('[fetch-climate --check] 快照缺失或不可解析: ' + OUT + ' → ' + err.message);
    process.exitCode = 1;
  }
}

const args = new Set(process.argv.slice(2));
if (args.has('--check')) {
  await runCheck();
} else {
  main().catch((err) => {
    console.error('[fetch-climate] 失败:', err);
    process.exitCode = 1;
  });
}
