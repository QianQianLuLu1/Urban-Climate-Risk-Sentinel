/* Optional, offline source audit against the EXACT snapshots in data/china.
 * See data/ATLAS.md for the file list. No changes to the curated directory. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import assert from 'node:assert/strict';

const input = process.argv[2];
if (!input) throw new Error('Usage: node work/check-place-sources.mjs <directory-with-pc.json-and-GeoNames-archives>');
const { places, regions, sources } = JSON.parse(readFileSync(new URL('../data/china/places-v1.json', import.meta.url)));
function verified(name) {
  const bytes = readFileSync(join(input,name));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sources.sha256[name],
    name + ' source snapshot has changed. Review differences before updating any coordinates.');
  return bytes;
}

// These four digest-pinned GeoNames archives have exactly two deflated files,
// a data descriptor and an uncommented central directory. Never extract paths.
function gazetteer(area) {
  const zip = verified(area + '.zip');
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt16LE(zip.length - 12), 2);
  let pos = zip.readUInt32LE(zip.length - 6);
  for (let i = 0; i < 2; i++) {
    assert.equal(zip.readUInt32LE(pos),0x02014b50);
    const nameLength = zip.readUInt16LE(pos + 28);
    if (zip.toString('utf8',pos + 46,pos + 46 + nameLength) === area + '.txt') {
      assert.equal(zip.readUInt16LE(pos + 10),8);
      const local = zip.readUInt32LE(pos + 42);
      assert.equal(zip.readUInt32LE(local),0x04034b50);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const text = inflateRawSync(zip.subarray(start,start + zip.readUInt32LE(pos + 20)), { maxOutputLength:150_000_000 });
      assert.equal(text.length, zip.readUInt32LE(pos + 24));
      return text;
    }
    pos += 46 + nameLength + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
  }
  throw new Error('Missing GeoNames dump ' + area);
}

const codes = [];
for (const province of JSON.parse(verified('pc.json'))) {
  const code = String(province.c);
  if (['71','81','82'].includes(code)) continue;
  assert.equal(regions.find(x=>x.code === code)?.zh,province.n);
  if (['11','12','31','50'].includes(code)) codes.push([code+'0000',province.n]);
  else for (const child of province.ch) codes.push([String(child.c).padEnd(6,'0'),child.n]);
}
assert.deepEqual(places.filter(p=>/^\d{6}$/.test(p.code)).map(p=>[p.code,p.zh]),codes);

const expected = new Map(places.filter(p=>/^\d+$/.test(p.ref)).map(p=>[p.ref,p]));
const total = expected.size;
for (const area of ['CN','HK','MO','TW']) {
  const bytes = gazetteer(area);
  let cursor = 0;
  while (cursor < bytes.length) {
    const tab = bytes.indexOf(9, cursor);
    const lf = bytes.indexOf(10, cursor);
    const end = lf === -1 ? bytes.length : lf;
    if (tab > cursor && tab < end) {
      const id = bytes.toString('ascii',cursor,tab);
      const point = expected.get(id);
      if (point) {
        const fields = bytes.toString('utf8',cursor,end).split('\t');
        const zone = ({71:'TW',81:'HK',82:'MO'})[point.code.slice(0,2)] || 'CN';
        assert.equal(area,zone,point.zh);
        assert.ok(Math.abs(point.lat - Number(fields[4])) <= 0.000050001,point.zh);
        assert.ok(Math.abs(point.lon - Number(fields[5])) <= 0.000050001,point.zh);
        expected.delete(id);
      }
    }
    cursor = end + 1;
  }
}
assert.equal(expected.size,0,'Missing GeoNames IDs: ' + [...expected.keys()].join(' '));
console.log('[places] ' + codes.length + ' names and codes from cn-division, ' + total + ' WGS84 points from GeoNames');
