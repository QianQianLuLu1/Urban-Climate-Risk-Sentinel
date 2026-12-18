# vendor/ —— 本地化第三方依赖（随项目分发）

> 本文件由 `node work/fetch-vendor.mjs` 自动生成；基线校验：`node work/fetch-vendor.mjs --check`（零网络，逐文件 SHA-256 复核）。
> 供应链基线：`vendor-lock.json`（390 个文件 / 23.2 MB / 生成于 2026-12-16T08:49:47.449Z）。
> 主版本的 CDN 仅为页面端次要镜像（锁定同版本，见 index.html importmap 与 CFG *_MIRROR 常量）；单文件预览版禁用 CDN 回退。分发与运行以本目录为准。
> i18next、auto-animate 与 uPlot 仅使用官方 npm registry tarball（无 CDN、无运行时依赖）；下载时校验 registry SRI，并锁定 tarball SHA-256。

| 库 | 版本 | 许可 | 文件数 | 体积 | 关键文件 | 关键文件 SHA-256 |
|---|---|---|---|---|---|---|
| three | 0.185.0 | MIT | 5 | 4.1 MB | `vendor/three/0.185.0/build/three.webgpu.js` | `eb77cbb7759853dd9cd8661c38795ff4fcd0182a8852f942f687b9954f87d5eb` |
| cesium | 1.124.0 | Apache-2.0 | 376 | 19.0 MB | `vendor/cesium/1.124.0/Build/Cesium/Cesium.js` | `7520b29545f5803c1f690650545d84d1bf5c25ce3c47ca65a43059604cdf1f58` |
| satellite.js | 6.0.2 | MIT | 1 | 0.0 MB | `vendor/satellite.js/6.0.2/dist/satellite.min.js` | `14488fc910920924e6616f07f950ba307586e08fbb837407d8fe04c939b2059f` |
| pbf | 3.3.0 | MIT | 1 | 0.0 MB | `vendor/pbf/3.3.0/dist/pbf.min.js` | `40c329360c17867bfc3901325083e5b4e906575fa19819d7b4722acd31378588` |
| i18next | 27.2.7 | MIT | 2 | 0.0 MB | `vendor/i18next/27.2.7/i18next.min.js` | `12022d5053a765f1fc6fdd0ee290343cf23097b8998b94c05fa9e17856337a6e` |
| auto-animate | 0.10.2 | MIT | 2 | 0.0 MB | `vendor/auto-animate/0.10.2/index.min.js` | `26d8f8fd2c9c57674f60d2fb5cfcdc745c7eb9d674332dc7d4d1fa97219b0e1b` |
| uplot | 1.6.32 | MIT | 3 | 0.1 MB | `vendor/uplot/1.6.32/uPlot.iife.min.js` | `19c8d4c6ad88929a79f4ae49d6f7161566dfd0ba3d15cc495e974f787eb78f1f` |

## 来源

- three 0.185.0：https://cdn.jsdelivr.net/npm/three@0.185.0/（LICENSE 来自 https://unpkg.com/three@0.185.0/LICENSE ，其余为 build/three.webgpu.js、build/three.module.js、examples/jsm/controls/OrbitControls.js 及其相对依赖，自动发现）
- Cesium 1.124.0：npm tarball（https://registry.npmjs.org/cesium/-/cesium-1.124.0.tgz，兜底镜像 registry.npmmirror.com），仅解出 `package/Build/Cesium`（含 Workers/Assets/ThirdParty）
- satellite.js 6.0.2：https://cdn.jsdelivr.net/npm/satellite.js@6.0.2/dist/satellite.min.js
- pbf 3.3.0：https://cdn.jsdelivr.net/npm/pbf@3.3.0/dist/pbf.min.js
- i18next 27.2.7：MIT，无运行时依赖；官方 npm tarball https://registry.npmjs.org/i18next/-/i18next-27.2.7.tgz，仅解出 `package/dist/umd/i18next.min.js` 与 `package/LICENSE` 到 `vendor/i18next/27.2.7/`
- auto-animate 0.10.2（@formkit/auto-animate）：MIT，无运行时依赖；官方 npm tarball https://registry.npmjs.org/@formkit/auto-animate/-/auto-animate-0.10.2.tgz，仅解出 `package/index.min.js`（ESM，导出 autoAnimate / getTransitionSizes）与 `package/LICENSE` 到 `vendor/auto-animate/0.10.2/`

- uPlot 1.6.32：MIT，https://registry.npmjs.org/uplot/-/uplot-1.6.32.tgz，提取 IIFE、CSS、LICENSE，主版本从本地载入，单文件预览内联。

## Tarball 完整性校验

`vendor-lock.json` 的 `tarballs` 固定 registry integrity（SRI）与 tarball SHA-256；表中各包每次下载均校验 SRI，已有 SHA-256 基线时亦须一致。

| 包 | 官方来源 | registry integrity | tarball SHA-256 | bytes |
|---|---|---|---|---|
| auto-animate@0.10.2 | `https://registry.npmjs.org/@formkit/auto-animate/-/auto-animate-0.10.2.tgz` | `sha512-t2Z3y8b/zB3wPWwgpc6JDVm4q0ezb5vfe2mqfUrQJ7XziZY8iYuhocQ7eJdTzowRePihrNbZ/DNJoFa6Yi5blg==` | `efe18dc7877ecbe1e62c63fc3bcd237458d695eb20567188d7611c5be11c96e9` | 17982 |
| i18next@27.2.7 | `https://registry.npmjs.org/i18next/-/i18next-27.2.7.tgz` | `sha512-q3XlM8YSo6Nmomd+MQ4JPGJGvhgHwfCRXNeFrM8l0F4TuIuoJBqhCxQrdGDHNMjObRuw5O0ReuU968ZeMVlfnw==` | `8c656080bbf0f05d47de348f308068d19eccf82798761779a90109ad5e2cafe5` | 150156 |
| uplot@1.6.32 | `https://registry.npmjs.org/uplot/-/uplot-1.6.32.tgz` | `sha512-KIMVnG68zvu5XXUbC4LQEPnhwOxBuLyW1AHtpm6IKTXImkbLgkMy+jabjLgSLMasNuGGzQm/ep3tOkyTxpiQIw==` | `4b8a8191e425658e3ea8c8c1314b0fc679c861ee3a1af2b20c7b16ba50b5133d` | 164279 |

## 重建命令

```bash
node work/fetch-vendor.mjs           # 落地（幂等，已存在且校验通过则跳过）
node work/fetch-vendor.mjs --check   # 零网络复核
node work/fetch-vendor.mjs --force   # 整包重下
```
