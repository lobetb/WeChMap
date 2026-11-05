// Loads the static habitat grid (public/data/grid.bin + grid.json) and exposes
// per-cell accessors and cached per-species habitat suitability arrays.
import { decodeCell, habitatScore, evidenceFromObs, suitability, soilTopoFactor } from './model.js';

async function gunzipIfNeeded(buf) {
  const bytes = new Uint8Array(buf);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes; // already decoded by the server
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export class Grid {
  constructor(meta, data, species) {
    this.meta = meta;
    this.data = data;
    this.species = species;
    const g = meta.grid;
    Object.assign(this, { lon0: g.lon0, lat1: g.lat1, dlon: g.dlon, dlat: g.dlat, cols: g.cols, rows: g.rows });
    this.n = this.cols * this.rows;
    this.layerIndex = Object.fromEntries(meta.layers.map((l, i) => [l.name, i]));
    this.region = this.layer('region');
    this.hasGbif = !!meta.available?.gbif || Object.keys(meta.gbif || {}).length > 0;
    this.hasSoil = !!meta.available?.soil;
    this._habitat = new Map();
    this._suit = new Map();
  }

  static async load(baseUrl, species) {
    const [meta, buf] = await Promise.all([
      fetch(`${baseUrl}data/grid.json`).then((r) => {
        if (!r.ok) throw new Error(`grid.json: HTTP ${r.status}`);
        return r.json();
      }),
      fetch(`${baseUrl}data/grid.bin`).then((r) => {
        if (!r.ok) throw new Error(`grid.bin: HTTP ${r.status}`);
        return r.arrayBuffer();
      }),
    ]);
    const data = await gunzipIfNeeded(buf);
    const expected = meta.layers.length * meta.grid.cols * meta.grid.rows;
    if (data.length !== expected) throw new Error(`grid size ${data.length} != ${expected}`);
    return new Grid(meta, data, species);
  }

  layer(name) {
    const i = this.layerIndex[name];
    if (i == null) return null;
    return this.data.subarray(i * this.n, (i + 1) * this.n);
  }

  get bounds() {
    return [
      [this.lat1 - this.rows * this.dlat, this.lon0],
      [this.lat1, this.lon0 + this.cols * this.dlon],
    ];
  }

  /** Fractional (row, col) of a lat/lon, cell centres at integer + 0.5. */
  rc(lat, lon) {
    return [(this.lat1 - lat) / this.dlat, (lon - this.lon0) / this.dlon];
  }

  index(lat, lon) {
    const [r, c] = this.rc(lat, lon);
    const ri = Math.floor(r);
    const ci = Math.floor(c);
    if (ri < 0 || ci < 0 || ri >= this.rows || ci >= this.cols) return -1;
    return ri * this.cols + ci;
  }

  center(i) {
    const r = Math.floor(i / this.cols);
    const c = i % this.cols;
    return [this.lat1 - (r + 0.5) * this.dlat, this.lon0 + (c + 0.5) * this.dlon];
  }

  inBelgium(i) {
    return i >= 0 && this.region[i] > 0;
  }

  cell(i) {
    return decodeCell((name) => {
      const l = this.layer(name);
      return l ? l[i] : name === 'conifer' || ['ph', 'clay', 'sand', 'soc'].includes(name) ? 255 : 0;
    });
  }

  obs(speciesId, i) {
    const l = this.layer('obs_' + speciesId);
    return l ? l[i] : 0;
  }

  /** Modelled habitat (no observations) for every cell, cached. */
  habitat(sp) {
    if (this._habitat.has(sp.id)) return this._habitat.get(sp.id);
    const out = new Float32Array(this.n);
    const L = {};
    for (const name of Object.keys(this.layerIndex)) L[name] = this.layer(name);
    for (let i = 0; i < this.n; i++) {
      if (!this.region[i]) continue;
      const c = decodeCell((name) => (L[name] ? L[name][i] : 255));
      out[i] = habitatScore(sp, c).score;
    }
    this._habitat.set(sp.id, out);
    return out;
  }

  /** Per-cell soil x terrain factor (used to refine scores at 12 m), cached. */
  soilTopo(sp) {
    const key = 'st:' + sp.id;
    if (this._habitat.has(key)) return this._habitat.get(key);
    const out = new Float32Array(this.n);
    const L = {};
    for (const name of Object.keys(this.layerIndex)) L[name] = this.layer(name);
    for (let i = 0; i < this.n; i++) {
      if (!this.region[i]) continue;
      out[i] = soilTopoFactor(sp, decodeCell((name) => (L[name] ? L[name][i] : 255)));
    }
    this._habitat.set(key, out);
    return out;
  }

  /** Per-cell observation evidence 0..1 (null when the build has no GBIF data), cached. */
  evidence(sp) {
    const obs = this.layer('obs_' + sp.id);
    if (!this.hasGbif || !obs) return null;
    const key = 'ev:' + sp.id;
    if (this._habitat.has(key)) return this._habitat.get(key);
    const out = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) out[i] = evidenceFromObs(obs[i]);
    this._habitat.set(key, out);
    return out;
  }

  /**
   * Habitat suitability blended with GBIF evidence and personal finds.
   * `findBoost` is an optional Float32Array (0..1) from the user's own finds.
   */
  suitability(sp, findBoost) {
    const key = sp.id + (findBoost ? ':' + findBoost.version : '');
    if (this._suit.has(key)) return this._suit.get(key);
    for (const k of this._suit.keys()) if (k.startsWith(sp.id + ':') || k === sp.id) this._suit.delete(k);
    const hab = this.habitat(sp);
    const obs = this.layer('obs_' + sp.id);
    const has = this.hasGbif && !!obs;
    const out = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) {
      if (!this.region[i]) continue;
      let s = suitability(hab[i], has ? evidenceFromObs(obs[i]) : 0, has);
      if (findBoost && findBoost[i] > 0) s = 1 - (1 - s) * (1 - findBoost[i]);
      out[i] = s;
    }
    this._suit.set(key, out);
    return out;
  }
}

/** Build a 0..1 boost field around the user's finds of one species (gaussian, sigma ~700 m). */
export function findBoostField(grid, finds, speciesId) {
  const mine = finds.filter((f) => f.species === speciesId);
  if (!mine.length) return null;
  const out = new Float32Array(grid.n);
  const sigmaKm = 0.7;
  const R = 3; // cells
  for (const f of mine) {
    const [r, c] = grid.rc(f.lat, f.lon);
    const r0 = Math.floor(r);
    const c0 = Math.floor(c);
    for (let dr = -R; dr <= R; dr++) {
      for (let dc = -R; dc <= R; dc++) {
        const rr = r0 + dr;
        const cc = c0 + dc;
        if (rr < 0 || cc < 0 || rr >= grid.rows || cc >= grid.cols) continue;
        const dyKm = (rr + 0.5 - r) * grid.dlat * 111.32;
        const dxKm = (cc + 0.5 - c) * grid.dlon * 111.32 * Math.cos((f.lat * Math.PI) / 180);
        const w = 0.8 * Math.exp(-(dxKm * dxKm + dyKm * dyKm) / (2 * sigmaKm * sigmaKm));
        const i = rr * grid.cols + cc;
        out[i] = 1 - (1 - out[i]) * (1 - w);
      }
    }
  }
  out.version = hash(mine.map((f) => `${f.id}@${f.lat},${f.lon}`).join('|'));
  return out;
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
