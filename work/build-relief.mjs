/* ETOPO1 Ice Surface (grid registered, little-endian signed metres).
 * Amante & Eakins (2009), NOAA, https://doi.org/10.7289/V5C8276M .
 * Run --source <extracted .bin> to regenerate or --check without downloads.
 * A 1' source grid is integrated over each 8' cell. Edge nodes carry half
 * weight in each axis. This does not generate boundaries or risk estimates.
 */
import { openSync, readSync, readFileSync, writeFileSync, closeSync, fstatSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';

const RAW = '19ea64969e52bc980281772507b6a9e7aabb8963777c85f088d66db713652034', GRID = 'abdaff1197e4d3f5428f479251f0324c57b21feee536b2b0aed616b8e6df93a7';
const STEP = 8, WIDTH = 21600 / STEP, HEIGHT = 10800 / STEP;
const target = new URL('../data/relief/etopo1-8m.bin', import.meta.url);
const sha = () => createHash('sha256');

function resample(path) {
  const handle = openSync(path, 'r');
  const hash = sha();
  const stride = 21601 * 2;
  const strip = Buffer.allocUnsafe((STEP + 1) * stride);
  const out = Buffer.alloc(WIDTH * HEIGHT);
  try {
    assert.equal(fstatSync(handle).size, stride * 10801, 'Expected a 21601 × 10801 i2 grid');
    for (let y = 0; y < HEIGHT; y++) {
      const pos = y * STEP * stride;
      assert.equal(readSync(handle, strip, 0, strip.length, pos), strip.length);
      hash.update(y === 0 ? strip : strip.subarray(stride));
      for (let x = 0; x < WIDTH; x++) {
        let sum = 0;
        for (let j = 0; j <= STEP; j++) {
          const base = j * stride + x * STEP * 2;
          let row = strip.readInt16LE(base) + strip.readInt16LE(base + 2 * STEP);
          for (let i = 1; i < STEP; i++) row += 2 * strip.readInt16LE(base + 2 * i);
          sum += (j === 0 || j === STEP) ? row : 2 * row;
        }
        const m = sum / (4 * STEP * STEP);
        out[y * WIDTH + x] = 128 + Math.sign(m) * Math.round(Math.sqrt(Math.abs(m) / 0.7));
      }
    }
    assert.equal(hash.digest('hex'), RAW, 'NOAA input differs from the registered source');
  } finally {
    closeSync(handle);
  }
  return out;
}

function check(bytes) {
  assert.equal(bytes.length, WIDTH * HEIGHT);
  const height = (lat, lon) => {
    const x = Math.floor((lon + 180) / 360 * WIDTH);
    const y = Math.floor((90 - lat) / 180 * HEIGHT);
    const n = bytes[y * WIDTH + x] - 128;
    return 0.7 * n * Math.abs(n);
  };
  assert.ok(height(33, 88) > 4000, 'Tibetan Plateau');
  assert.ok(height(34.76, 113.65) > 0 && height(34.76, 113.65) < 350, 'Zhengzhou');
  assert.ok(height(-30, -145) < -2000, 'South Pacific');
  assert.ok(height(28, 124) < 0 && height(28, 124) > -350, 'East China Sea shelf');
  const hash = sha().update(bytes).digest('hex');
  assert.equal(hash, GRID, 'Unexpected ETOPO1 cell values');
  console.log('[relief] NOAA ETOPO1 · ' + WIDTH + ' × ' + HEIGHT + ' · SHA-256 ' + hash);
}

if (process.argv[2] === '--check') {
  check(gunzipSync(readFileSync(target), { maxOutputLength: WIDTH * HEIGHT }));
} else if (process.argv[2] === '--source' && process.argv[3]) {
  const bytes = resample(process.argv[3]);
  check(bytes);
  mkdirSync(new URL('.', target), { recursive: true });
  writeFileSync(target, gzipSync(bytes, { level: 9 }));
} else {
  throw new Error('Usage: node work/build-relief.mjs --check | --source <etopo1_ice_g_i2.bin>');
}
