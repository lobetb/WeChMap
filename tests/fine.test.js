// Checks the 12 m vegetation tiles against well-known places, and the fine-scale scoring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { fineXY, FINE_Z } from '../src/fine.js';
import { fineHostWeights, fineSuitability } from '../src/model.js';

const ROOT = new URL('../public/fine/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('index.json', ROOT)));
const SPECIES = JSON.parse(readFileSync(new URL('../src/species.json', import.meta.url)));
const SP = Object.fromEntries(SPECIES.map((s) => [s.id, s]));

/** Minimal decoder for the 8-bit grayscale, non-interlaced PNGs written by the build script. */
function decodeGrayPng(buf) {
  let pos = 8;
  let w = 0;
  let h = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      assert.equal(data[8], 8);
      assert.equal(data[9], 0);
    } else if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (w + 1)];
    for (let x = 0; x < w; x++) {
      const v = raw[y * (w + 1) + 1 + x];
      const a = x ? out[y * w + x - 1] : 0;
      const b = y ? out[(y - 1) * w + x] : 0;
      const c = x && y ? out[(y - 1) * w + x - 1] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * w + x] = (v + p) & 255;
    }
  }
  return out;
}

/** Share of each class within ~r pixels of a lat/lon. */
function classesAround(lat, lon, r = 20) {
  const [X, Y] = fineXY(lat, lon);
  const tx = Math.floor(X / 256);
  const ty = Math.floor(Y / 256);
  const t = decodeGrayPng(readFileSync(new URL(`${FINE_Z}/${tx}/${ty}.png`, ROOT)));
  const cnt = new Array(13).fill(0);
  const px = Math.floor(X % 256);
  const py = Math.floor(Y % 256);
  for (let y = Math.max(0, py - r); y < Math.min(256, py + r); y++)
    for (let x = Math.max(0, px - r); x < Math.min(256, px + r); x++) cnt[Math.round(t[y * 256 + x] / 16)]++;
  const n = cnt.reduce((a, b) => a + b, 0);
  return cnt.map((c) => c / n);
}

test('fine tile index matches the files on disk', () => {
  assert.equal(index.z, FINE_Z);
  let n = 0;
  for (let j = 0; j < index.ny; j++)
    for (let i = 0; i < index.nx; i++)
      if (index.has[j * index.nx + i] === '1') {
        n++;
        if (n % 97 === 0) assert.ok(existsSync(new URL(`${FINE_Z}/${index.x0 + i}/${index.y0 + j}.png`, ROOT)));
      }
  assert.ok(n > 2500 && n < 4500, `${n} tiles`);
});

test('12 m classes: Sonian Forest broadleaf, Hertogenwald conifer, Hesbaye cropland', () => {
  const sonian = classesAround(50.765, 4.43);
  assert.ok(sonian[1] + sonian[3] > 0.7, `sonian broadleaf ${sonian[1] + sonian[3]}`);
  const hertogenwald = classesAround(50.62, 6.15, 40);
  const con = hertogenwald[2] + hertogenwald[4];
  assert.ok(con > 0.55 && con > 2 * (hertogenwald[1] + hertogenwald[3]), `hertogenwald conifer ${con}`);
  const hesbaye = classesAround(50.6, 5.0);
  assert.ok(hesbaye[8] > 0.5, `hesbaye crop ${hesbaye[8]}`);
});

test('fine scoring: cropland and water never score, forest edge suits the parasol', () => {
  for (const sp of SPECIES) {
    const w = fineHostWeights(sp);
    assert.equal(w[8], 0, sp.id);
    assert.equal(w[10], 0, sp.id);
  }
  const p = fineHostWeights(SP.macrolepiota_procera);
  assert.ok(p[3] > p[1] && p[6] > p[5]);
  assert.equal(fineSuitability(0, 1, 1, true), 0); // no habitat -> evidence alone does not colour a field
  assert.ok(fineSuitability(1, 0.8, 0.5, true) > fineSuitability(1, 0.8, 0, true));
  assert.ok(fineSuitability(0.5, 0.8, 0, false, 0.6) > fineSuitability(0.5, 0.8, 0, false));
});
