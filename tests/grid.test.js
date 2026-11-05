// Sanity checks on the committed habitat grid against well-known Belgian places.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Grid } from '../src/grid.js';
import { habitatScore } from '../src/model.js';

const meta = JSON.parse(readFileSync(new URL('../public/data/grid.json', import.meta.url)));
const data = gunzipSync(readFileSync(new URL('../public/data/grid.bin.gz', import.meta.url)));
const species = JSON.parse(readFileSync(new URL('../src/species.json', import.meta.url)));
const grid = new Grid(meta, new Uint8Array(data), species);
const SP = Object.fromEntries(species.map((s) => [s.id, s]));

/** mean of a decoded property over a (2r+1)^2 window */
function around(lat, lon, key, r = 2) {
  const [rf, cf] = grid.rc(lat, lon);
  const vals = [];
  for (let dr = -r; dr <= r; dr++)
    for (let dc = -r; dc <= r; dc++) {
      const i = (Math.floor(rf) + dr) * grid.cols + Math.floor(cf) + dc;
      const v = grid.cell(i)[key];
      if (v != null) vals.push(v);
    }
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

test('grid has the expected shape and layers', () => {
  assert.equal(data.length, meta.layers.length * meta.grid.cols * meta.grid.rows);
  for (const n of ['region', 'tree', 'conifer', 'ph', 'elev', ...species.map((s) => 'obs_' + s.id)])
    assert.ok(n in grid.layerIndex, n);
  const inside = grid.region.reduce((a, v) => a + (v > 0), 0);
  // Belgium = 30 689 km², cells ≈ 0.295 km²
  assert.ok(inside > 95000 && inside < 115000, `cells ${inside}`);
});

test('regions are where they should be', () => {
  assert.equal(grid.cell(grid.index(51.05, 3.72)).region, 1); // Ghent
  assert.equal(grid.cell(grid.index(50.47, 4.87)).region, 2); // Namur
  assert.equal(grid.cell(grid.index(50.846, 4.352)).region, 3); // Brussels
  assert.equal(grid.index(52.4, 4.9), -1); // Amsterdam: outside grid
});

test('leaf type: Sonian Forest is broadleaf, Hertogenwald is coniferous', () => {
  assert.ok(around(50.765, 4.43, 'tree') > 0.8);
  assert.ok(around(50.765, 4.43, 'conifer') < 0.2);
  assert.ok(around(50.6, 6.08, 'conifer') > 0.55);
});

test('elevation: coast low, Hautes Fagnes high', () => {
  assert.ok(around(51.2, 2.9, 'elev') < 20);
  assert.ok(around(50.5, 6.09, 'elev') > 550);
});

test('habitat ranks forests above farmland and cities', () => {
  const at = (sp, lat, lon) => grid.habitat(SP[sp])[grid.index(lat, lon)];
  assert.ok(at('boletus_edulis', 50.6, 6.08) > 3 * at('boletus_edulis', 50.6, 5.0)); // Hertogenwald vs Hesbaye fields
  // host-tree preference (independent of soil): bay bolete favours the spruce forest
  const host = (sp, lat, lon) => {
    const [rf, cf] = grid.rc(lat, lon);
    let s = 0;
    for (let dr = -2; dr <= 2; dr++)
      for (let dc = -2; dc <= 2; dc++)
        s += habitatScore(SP[sp], grid.cell((Math.floor(rf) + dr) * grid.cols + Math.floor(cf) + dc)).factors.host;
    return s / 25;
  };
  const ratio = (lat, lon) => host('imleria_badia', lat, lon) / host('craterellus_cornucopioides', lat, lon);
  assert.ok(ratio(50.6, 6.08) > ratio(50.765, 4.43)); // Hertogenwald spruce vs Sonian beech
  assert.ok(at('cantharellus_cibarius', 50.846, 4.352) < 0.1); // Brussels centre
});
