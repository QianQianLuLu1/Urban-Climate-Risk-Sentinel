# SELF-OWNED.md —— 保留自研清单

本文件回答一个反复被追问的问题：这套代码里哪些部分是**必须自己留着**的，哪些部分只是"看起来像轮子"。

判据只有一条：**换成成熟开源实现后，会不会破坏已对外承诺的可复现性**——包括离线逐字节快照、`x-*-cache` 三态语义、单文件预览产物、Edge 与 Node 双运行时同源。破坏任意一项，就必须自持；不破坏，就该换成开源（`work/gui/` 补 Playwright 依赖就是"该换就换"的样例）。

清单外的一切（面板动效、相机、渲染管线）都是普通前端代码，不在保护范围。

---

## 1. 灾害 → 图层 → 风险口径的适配层

- 证据：`index.html`（`GE_LAYER_DEFS` 图层注册表与 `GE_LOADERS` 分发、`maHazard` 灾种映射、风险卡排序）、`supabase/functions/climate/core.mjs`（`DISCLAIMER`、`handleClimateRoute`）
- 自研内容：灾害事件（GDACS 六类：地震、热带气旋、洪水、野火、干旱、火山，另含地震、气旋、火灾等独立图层）到图层的映射、风险值口径、图例阈值，以及"不构成官方防灾指令"的免责标识。
- 为什么不能外迁：风险值、图例颜色、面板措辞三者必须同源，才知道"这个红色代表什么"。任何开源 Geo 库给的是几何与样式，给不了"我们的阈值"；外迁会立刻产生"后端算 0.72、前端画成黄色"的口径分叉。

## 2. 城市 × 指标矩阵

- 证据见 `index.html` 中的 `CITIES`、`atlas-core` 和 `data/china/places-v1.json`、`data/samples/manifest.json`。
- 精选八城保留原有样例键，新增地点复用 cn-division 名录和 GeoNames、Wikidata 的代表点。项目维护稳定标识、别名消歧、坐标精度及北京的跨范围身份。
- 城市标识同时用于本地档案、风险信标和样例查询。更换数据集时需要验证旧标识可追溯，未覆盖的城市保留缺口。

## 3. 多源数据归一与重采样

- 证据：`supabase/functions/climate/core.mjs`（`createClimateContext`）、`work/fixtures/backend-upstream.mjs`、`data/samples/upstream/`（open-meteo / air-quality / flood / USGS / GDACS / NHC / CelesTrak / ER-API / Frankfurter）
- 自研内容包括公开数据适配、单位和时间基准。`work/build-events.mjs` 分开请求 ERA5 与 ECMWF IFS，将逐小时序列对齐到 UTC，缺测保持空值。JMA 定点和官方记录保留原时刻。时序绘制复用 uPlot，交互共用 Three.js 与原项目的天文时钟。
- 为什么不能外迁：归一规则与 fixture 快照是成对提交的。规则一改，`check-climate --no-integration` 全红；而通用 ETL 框架不提供"输入快照即回归基线"的能力。

## 4. 离线降级与样例快照链

- 证据：`supabase/functions/shared/samples.mjs`（`createSampleReplay`）、`serve.mjs`（`--offline`、`modeCacheKey`、`x-ge-data-mode`）、`data/samples/manifest.json`、`data/climate/sdg-indicators-v1.json`
- 自研内容：按"URL + 查询参数"做 key 化重放、保留原始采集时间、`sample:` 与 `live:` 缓存分区。
- 为什么不能外迁：通用 mock 库（MSW / nock）按请求匹配返回固定响应，无法保证"保留采集时间"和"文末演示标记度"，也没有 `x-ge-data-mode` 这套对外可观测的降级信号。

## 5. 缓存 / 单飞 / stale 全链

- 证据：`supabase/functions/shared/async-utils.mjs`、`serve.mjs`（TLE / Launch Library 2 / 路线三处调用）、`vendor/VENDORS.md`
- 自研内容：`createTtlCache` 的三态返回（`HIT` / `MISS` / `STALE-ERROR`）、单飞刷新、2×TTL stale 窗口、模式分区；`createSerialQueue` 的最小间隔节流与错误隔离。
- 为什么不能外迁：三态是**对外 HTTP 头承诺**（`x-tle-cache` / `x-launches-cache` / `x-route-cache`），通用 TTL 库只返回"命中/未命中"，且普遍不允许自定义 stale 窗口；换成 LRU + 手写回退，等于把刚收敛掉的三份重复逻辑再拆回去。

## 6. LLM 编排与转录语义

- 证据：`supabase/functions/llm/core.mjs`（`handleLlmRoute`、`__test`）、`work/check-llm.mjs`
- 自研内容：请求编排、密钥剥离（demo 模式返回 `ek_demo` 而非真实密钥）、转录结果的时间与样例标记。
- 为什么不能外迁：密钥剥离是安全边界，不是功能。用第三方 SDK 的原生 demo 模式，既无法保证"日志里永不出现真实 key"，也无法给出 `x-llm-mode` 这类可断言信号。

## 7. 中文本地化与边界合规

- 证据：`src/locales/{zh,en,es,fr,ru,ar}.json` + `src/locales/resources.generated.js`、`work/build-locales.mjs`、`work/check-locales.mjs`、`work/fix-china-boundary.mjs`
- 自研内容：6 语 1584 键的键集一致性、地图国界与措辞的合规口径。
- 为什么不能外迁：i18next 本身是 vendor 依赖（该用就用），但**词条与边界文案是合规资产**。换成社区翻译包，等于把"某地区怎么称呼、边界怎么画"的决定权交出去。

## 8. 单文件预览装配器

- 证据：`work/build-standalone.mjs`、`offline-preview/城市气候风险哨兵-离线预览.html`、`offline-preview/README.md`、`work/check-offline.mjs`（C 节）
- 装配器处理 importmap、本地脚本、样例与 SDG 快照，也内联 uPlot、地名、事件包、地形和第三方许可。生成物可从 `file://` 打开。
- 为什么不能外迁：Vite / esbuild 会重排模块图与 chunk 边界，锚点补丁失去落点，"CDN 回退必须禁用"这条断言也就无从验证。装配器的价值不在打包，而在**产物可被 `--check` 逐字节复核**。

## 9. 验收层（检查脚本 + GUI runner）

- 证据：`work/check-*.mjs`、`work/fixtures/backend-upstream.mjs`、`work/gui-check.mjs`、`work/gui-atlas.mjs`、`work/ui-audit.mjs`、`work/ui-audit-orbit.mjs`、`npm run verify`
- 自研内容：子进程真起服务、逐字节产物复核、`x-*-cache` 头断言、浏览器截图基线与 `--target/--grep` 选择器。
- 为什么不能外迁：这些断言的价值来自"跑真服务器 + 比对真字节"。Jest / Vitest 提供 runner，但不提供这套夹具；换框架只会得到更漂亮的报告和更弱的证据。

## 10. Edge Function 契约（双运行时同源）

- 证据：`supabase/functions/{climate,llm,rates,weather}/core.mjs` 与同名 `index.ts`、`climate/` 与 `weather/` 的 `README.md`、`serve.mjs`（本地复用同一批 `core.mjs`）、`Dockerfile`
- 自研内容：`core.mjs` 只依赖 Web 标准 API，Node 与 Deno 同源加载；CORS、mock、demo 语义由 `index.ts` 薄壳统一。
- 为什么不能外迁：换成 Edge 框架（Hono / itty-router）会把 handler 绑到具体运行时，本地 `serve.mjs` 与线上函数就不再是同一份逻辑，"本地通过 = 线上正确"的假设失效。

---

## 什么情况下应该"换掉自研"

反例同样是标准的一部分——下列情形出现时，自持就是负债，应换成成熟开源实现并在 `AGENTS.md` 的依赖分层表登记：

1. 代码解决的是**通用问题**（TTL 缓存、队列、测试 runner、打包），且换掉后**不破坏任何对外承诺**。GUI runner 缺 Playwright 依赖就属此类，已按"补依赖"而非"重造"处置。
2. 自研部分没有**任何**断言或基线守护——说明它其实没人依赖，留着只会腐烂。
3. 上游已提供**等价且更严格**的能力（例如官方镜像站、官方完整性校验），自研只是重复实现。

维护约定：本文件与 `vendor/VENDORS.md`、`AGENTS.md` 的依赖分层表三处必须同步更新；新增自研模块若未进本清单，视为未完成交付。
