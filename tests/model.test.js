import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  trapezoid,
  habitatScore,
  suitability,
  seasonWeight,
  weatherFactors,
  timing,
  evidenceFromObs,
} from '../src/model.js';
import { toDaily, latticeWeights, latticePoints, LATTICE } from '../src/weather.js';

const SPECIES = JSON.parse(readFileSync(new URL('../src/species.json', import.meta.url)));
const SP = Object.fromEntries(SPECIES.map((s) => [s.id, s]));

const cell = (o) => ({
  region: 2, tree: 0, conifer: null, grass: 0, shrub: 0, crop: 0, built: 0, wet: 0, edge: 0,
  elev: 300, slope: 3, tpi: 0, ph: 5, clay: 15, sand: 40, soc: 30, ...o,
});

test('species file: 10 species with complete parameters', () => {
  assert.equal(SPECIES.length, 10);
  for (const s of SPECIES) {
    assert.equal(s.months.length, 12, s.id);
    assert.ok(s.soilTemp[0] < s.soilTemp[1] && s.soilTemp[1] <= s.soilTemp[2] && s.soilTemp[2] < s.soilTemp[3], s.id);
    if (s.ph) assert.ok(s.ph[0] < s.ph[1] && s.ph[1] <= s.ph[2] && s.ph[2] < s.ph[3], s.id);
    assert.ok(s.lookalikes.length > 0, s.id);
    assert.ok(s.names.en && s.names.fr && s.names.nl, s.id);
    assert.ok(Math.max(...s.months) === 1, s.id);
  }
});

test('trapezoid', () => {
  const t = [0, 10, 20, 30];
  assert.equal(trapezoid(-1, t), 0);
  assert.equal(trapezoid(5, t), 0.5);
  assert.equal(trapezoid(15, t), 1);
  assert.equal(trapezoid(25, t), 0.5);
  assert.equal(trapezoid(31, t), 0);
  assert.equal(trapezoid(null, t), null);
});

test('habitat: cep likes acidic forest, not fields or calcareous grassland', () => {
  const sp = SP.boletus_edulis;
  const forest = habitatScore(sp, cell({ tree: 0.9, conifer: 0.3, ph: 4.6 })).score;
  const field = habitatScore(sp, cell({ crop: 0.9, ph: 7 })).score;
  const calcGrass = habitatScore(sp, cell({ grass: 0.9, ph: 7.8 })).score;
  assert.ok(forest > 0.7, `forest ${forest}`);
  assert.ok(field < 0.05, `field ${field}`);
  assert.ok(calcGrass < 0.05, `grass ${calcGrass}`);
});

test('habitat: bay bolete prefers conifers, horn of plenty prefers broadleaf on richer soil', () => {
  const pine = cell({ tree: 0.9, conifer: 0.95, ph: 4.0, clay: 5 });
  const beechCalc = cell({ tree: 0.9, conifer: 0.05, ph: 6.8, clay: 30, tpi: -8 });
  assert.ok(habitatScore(SP.imleria_badia, pine).score > habitatScore(SP.imleria_badia, beechCalc).score);
  assert.ok(
    habitatScore(SP.craterellus_cornucopioides, beechCalc).score > habitatScore(SP.craterellus_cornucopioides, pine).score,
  );
});

test('habitat: parasol likes forest edges and grassland, morel likes calcareous valleys', () => {
  const edge = cell({ tree: 0.4, conifer: 0.2, grass: 0.4, edge: 0.8, ph: 6 });
  const deep = cell({ tree: 1, conifer: 0.9, edge: 0, ph: 4 });
  assert.ok(habitatScore(SP.macrolepiota_procera, edge).score > habitatScore(SP.macrolepiota_procera, deep).score);
  const valley = cell({ tree: 0.5, conifer: 0.05, wet: 0.1, edge: 0.4, ph: 7.4, tpi: -12 });
  const acidPlateau = cell({ tree: 0.8, conifer: 0.8, ph: 4.0, tpi: 10 });
  assert.ok(habitatScore(SP.morchella_esculenta, valley).score > 3 * habitatScore(SP.morchella_esculenta, acidPlateau).score);
});

test('wood-decay species ignore soil pH', () => {
  const a = habitatScore(SP.pleurotus_ostreatus, cell({ tree: 0.8, conifer: 0.1, ph: 4 })).score;
  const b = habitatScore(SP.pleurotus_ostreatus, cell({ tree: 0.8, conifer: 0.1, ph: 8 })).score;
  assert.equal(a, b);
});

test('suitability blends evidence monotonically and stays in 0..1', () => {
  for (const h of [0, 0.3, 1])
    for (const e of [0, 0.5, 1]) {
      const s = suitability(h, e);
      assert.ok(s >= 0 && s <= 1);
      assert.ok(suitability(h, Math.min(1, e + 0.1)) >= s);
    }
  assert.equal(suitability(0.4, 0, false), 0.4);
  assert.equal(evidenceFromObs(0), 0);
  assert.equal(evidenceFromObs(254), 1);
});

test('season: morel in April, oyster in December, cep in September', () => {
  assert.ok(seasonWeight(SP.morchella_esculenta, '2026-04-15T12:00:00Z') > 0.9);
  assert.ok(seasonWeight(SP.morchella_esculenta, '2026-10-15T12:00:00Z') === 0);
  assert.ok(seasonWeight(SP.pleurotus_ostreatus, '2026-12-15T12:00:00Z') > 0.9);
  assert.ok(seasonWeight(SP.boletus_edulis, '2026-09-20T12:00:00Z') > 0.95);
  assert.ok(seasonWeight(SP.boletus_edulis, '2026-02-01T12:00:00Z') === 0);
  // wraps across the year end smoothly
  const a = seasonWeight(SP.lepista_nuda, '2026-12-31T12:00:00Z');
  const b = seasonWeight(SP.lepista_nuda, '2027-01-01T12:00:00Z');
  assert.ok(Math.abs(a - b) < 0.05);
});

function wxSeries(n, { rain = 0, soilT = 14, soilM = 0.3, tmin = 8 } = {}) {
  return {
    precip: Array(n).fill(rain),
    tmin: Array(n).fill(tmin),
    soilT: Array(n).fill(soilT),
    soilM: Array(n).fill(soilM),
  };
}

test('weather: wet & warm beats dry; frost hurts frost-sensitive species only', () => {
  const sp = SP.boletus_edulis;
  const wet = weatherFactors(sp, wxSeries(40, { rain: 4 }), 35);
  const dry = weatherFactors(sp, wxSeries(40, { rain: 0, soilM: 0.08 }), 35);
  assert.ok(wet.score > 0.8, `wet ${wet.score}`);
  assert.ok(dry.score < 0.1, `dry ${dry.score}`);
  assert.ok(Math.abs(wet.rainMm - 4 * (sp.rain.to - sp.rain.from + 1)) < 1e-9);

  const frosty = wxSeries(40, { rain: 3, soilT: 5, tmin: -4 });
  const cep = weatherFactors(SP.boletus_edulis, frosty, 35);
  const oyster = weatherFactors(SP.pleurotus_ostreatus, frosty, 35);
  assert.ok(oyster.factors.frost === 1);
  assert.ok(cep.factors.frost < 0.3);
  assert.ok(oyster.score > cep.score);
});

test('timing combines season and weather', () => {
  assert.equal(timing(0, 1), 0);
  assert.equal(timing(1, 1), 1);
  assert.ok(timing(1, 0) > 0 && timing(1, 0) < 0.3);
});

test('weather: Open-Meteo response is aggregated to daily means', () => {
  const days = ['2026-11-01', '2026-11-02'];
  const hourly = { time: [], soil_temperature_6cm: [], soil_moisture_3_to_9cm: [] };
  for (const d of days)
    for (let h = 0; h < 24; h++) {
      hourly.time.push(`${d}T${String(h).padStart(2, '0')}:00`);
      hourly.soil_temperature_6cm.push(d.endsWith('01') ? 10 : 12);
      hourly.soil_moisture_3_to_9cm.push(0.3);
    }
  const out = toDaily({
    daily: { time: days, precipitation_sum: [1.23, 0], temperature_2m_min: [2, 3], temperature_2m_max: [9, 10] },
    hourly,
  });
  assert.deepEqual(out.soilT, [10, 12]);
  assert.deepEqual(out.soilM, [0.3, 0.3]);
  assert.deepEqual(out.precip, [1.2, 0]);
});

test('weather lattice covers Belgium and interpolation weights sum to 1', () => {
  const pts = latticePoints();
  assert.equal(pts.length, LATTICE.nlat * LATTICE.nlon);
  const lats = pts.map((p) => p[0]);
  const lons = pts.map((p) => p[1]);
  assert.ok(Math.min(...lats) <= 49.5 && Math.max(...lats) >= 51.5);
  assert.ok(Math.min(...lons) <= 2.55 && Math.max(...lons) >= 6.4);
  for (const [lat, lon] of [[50.85, 4.35], [49.5, 5.8], [51.5, 2.5]]) {
    const w = latticeWeights(lat, lon).reduce((s, [, x]) => s + x, 0);
    assert.ok(Math.abs(w - 1) < 1e-9);
  }
});
