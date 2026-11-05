// Map layers: the suitability heat layer (rendered client-side from the grid) and
// external base maps / reference overlays.
import L from 'leaflet';
import { FINE_Z } from './fine.js';
import { fineSuitability } from './model.js';

// Colour ramp for 0..1 scores: transparent -> yellow -> orange -> red -> purple.
const STOPS = [
  [0.0, [255, 255, 204, 0]],
  [0.08, [255, 255, 178, 40]],
  [0.2, [254, 217, 118, 120]],
  [0.35, [254, 178, 76, 160]],
  [0.5, [253, 141, 60, 185]],
  [0.65, [240, 59, 32, 205]],
  [0.8, [189, 0, 38, 220]],
  [1.0, [110, 1, 107, 235]],
];

export const RAMP = (() => {
  const lut = new Uint8ClampedArray(256 * 4);
  for (let k = 0; k < 256; k++) {
    const x = k / 255;
    let s = 0;
    while (s < STOPS.length - 2 && x > STOPS[s + 1][0]) s++;
    const [x0, c0] = STOPS[s];
    const [x1, c1] = STOPS[s + 1];
    const t = Math.min(1, Math.max(0, (x - x0) / (x1 - x0)));
    for (let ch = 0; ch < 4; ch++) lut[k * 4 + ch] = c0[ch] + (c1[ch] - c0[ch]) * t;
  }
  return lut;
})();

export const rampCss = (x) => {
  const k = Math.round(Math.min(1, Math.max(0, x)) * 255) * 4;
  return `rgb(${RAMP[k]},${RAMP[k + 1]},${RAMP[k + 2]})`;
};

/**
 * GridLayer drawing the suitability heat map.
 *  - below zoom 13: the per-cell score array (Float32Array, 0..1, ~500 m cells) with bilinear smoothing;
 *  - from zoom 13: every 12 m pixel is scored from its vegetation class (fine tiles) combined with
 *    bilinearly interpolated soil/terrain, observation and timing factors of the 500 m cells.
 * Projection-correct: each tile pixel is mapped back to lat/lon.
 */
export const ScoreLayer = L.GridLayer.extend({
  options: { tileSize: 256, opacity: 0.85, updateWhenZooming: false, maxNativeZoom: 18, zIndex: 300 },

  initialize(grid, options) {
    L.setOptions(this, options);
    this.grid = grid;
    this.scores = null;
    this.fine = null;
    this.fineParams = null;
    const b = grid.bounds;
    this.options.bounds = L.latLngBounds(b[0], b[1]);
  },

  /** scores: display-ready coarse scores; fineParams: per-species factors for the 12 m view. */
  setScores(scores, fine, fineParams) {
    this.scores = scores;
    this.fine = fine;
    this.fineParams = fineParams;
    this.redraw();
  },

  createTile(coords, done) {
    const tile = document.createElement('canvas');
    const size = this.getTileSize();
    tile.width = size.x;
    tile.height = size.y;
    if (!this.scores) {
      setTimeout(() => done(null, tile));
      return tile;
    }
    if (coords.z >= FINE_Z && this.fine && this.fineParams) {
      const sh = coords.z - FINE_Z;
      const ptx = coords.x >> sh;
      const pty = coords.y >> sh;
      const params = this.fineParams;
      this.fine.tile(ptx, pty).then((cls) => {
        if (params !== this.fineParams) return done(null, tile); // outdated, a redraw follows
        if (cls) this._drawFine(tile, coords, cls, ptx, pty, params);
        else this._drawCoarse(tile, coords);
        done(null, tile);
      });
      return tile;
    }
    this._drawCoarse(tile, coords);
    setTimeout(() => done(null, tile));
    return tile;
  },

  _rowsCols(coords, size) {
    const g = this.grid;
    const nw = coords.scaleBy(size);
    const map = this._map;
    const z = coords.z;
    const colF = new Float32Array(size.x);
    for (let x = 0; x < size.x; x++) colF[x] = (map.unproject([nw.x + x + 0.5, nw.y], z).lng - g.lon0) / g.dlon - 0.5;
    const rowF = new Float32Array(size.y);
    for (let y = 0; y < size.y; y++) rowF[y] = (g.lat1 - map.unproject([nw.x, nw.y + y + 0.5], z).lat) / g.dlat - 0.5;
    return [rowF, colF];
  },

  _drawCoarse(tile, coords) {
    const size = this.getTileSize();
    const g = this.grid;
    const ctx = tile.getContext('2d');
    const img = ctx.createImageData(size.x, size.y);
    const px = img.data;
    const [rowF, colF] = this._rowsCols(coords, size);
    const S = this.scores;
    const M = g.region;
    const cols = g.cols;
    const rows = g.rows;
    const val = (r, c) => {
      if (r < 0 || c < 0 || r >= rows || c >= cols) return -1;
      const i = r * cols + c;
      return M[i] ? S[i] : -1;
    };
    let any = false;
    for (let y = 0; y < size.y; y++) {
      const rf = rowF[y];
      if (rf < -1 || rf > rows) continue;
      const r0 = Math.floor(rf);
      const tr = rf - r0;
      for (let x = 0; x < size.x; x++) {
        const cf = colF[x];
        if (cf < -1 || cf > cols) continue;
        const c0 = Math.floor(cf);
        const tc = cf - c0;
        if (val(Math.round(rf), Math.round(cf)) < 0) continue; // pixel must lie in a Belgian cell
        let s = 0;
        let w = 0;
        const v00 = val(r0, c0);
        const v01 = val(r0, c0 + 1);
        const v10 = val(r0 + 1, c0);
        const v11 = val(r0 + 1, c0 + 1);
        if (v00 >= 0) { s += v00 * (1 - tr) * (1 - tc); w += (1 - tr) * (1 - tc); }
        if (v01 >= 0) { s += v01 * (1 - tr) * tc; w += (1 - tr) * tc; }
        if (v10 >= 0) { s += v10 * tr * (1 - tc); w += tr * (1 - tc); }
        if (v11 >= 0) { s += v11 * tr * tc; w += tr * tc; }
        if (!w) continue;
        const k = Math.round(Math.min(1, s / w) * 255) * 4;
        const o = (y * size.x + x) * 4;
        px[o] = RAMP[k];
        px[o + 1] = RAMP[k + 1];
        px[o + 2] = RAMP[k + 2];
        px[o + 3] = RAMP[k + 3];
        any = true;
      }
    }
    if (any) ctx.putImageData(img, 0, 0);
  },

  _drawFine(tile, coords, cls, ptx, pty, params) {
    const size = this.getTileSize();
    const g = this.grid;
    const ctx = tile.getContext('2d');
    const img = ctx.createImageData(size.x, size.y);
    const px = img.data;
    const [rowF, colF] = this._rowsCols(coords, size);
    const scale = 2 ** (coords.z - FINE_Z);
    const M = g.region;
    const cols = g.cols;
    const rows = g.rows;
    // classes that no selected species can use are left transparent
    const maxHost = new Float32Array(13);
    for (const p of params) for (let c = 0; c < 13; c++) maxHost[c] = Math.max(maxHost[c], p.host[c]);
    const idx = [0, 0, 0, 0];
    const wt = [0, 0, 0, 0];
    let any = false;
    for (let y = 0; y < size.y; y++) {
      const fy = Math.floor((coords.y * size.y + y + 0.5) / scale) - pty * 256;
      const rf = rowF[y];
      const r0 = Math.floor(rf);
      const tr = rf - r0;
      for (let x = 0; x < size.x; x++) {
        const fx = Math.floor((coords.x * size.x + x + 0.5) / scale) - ptx * 256;
        const c = cls[fy * 256 + fx];
        if (!c || maxHost[c] <= 0) continue;
        const cf = colF[x];
        const c0 = Math.floor(cf);
        const tc = cf - c0;
        // bilinear weights over valid (Belgian) cells
        let n = 0;
        let wsum = 0;
        for (let k = 0; k < 4; k++) {
          const rr = r0 + (k >> 1);
          const cc = c0 + (k & 1);
          if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
          const i = rr * cols + cc;
          if (!M[i]) continue;
          const w = (k >> 1 ? tr : 1 - tr) * (k & 1 ? tc : 1 - tc);
          idx[n] = i;
          wt[n] = w;
          wsum += w;
          n++;
        }
        if (!n || wsum <= 0) continue;
        let best = 0;
        for (const p of params) {
          const h = p.host[c];
          if (h <= 0) continue;
          let st = 0;
          let ev = 0;
          let t = 0;
          let b = 0;
          for (let k = 0; k < n; k++) {
            const i = idx[k];
            const w = wt[k] / wsum;
            st += p.soilTopo[i] * w;
            if (p.ev) ev += p.ev[i] * w;
            if (p.timing) t += p.timing[i] * w;
            if (p.boost) b += p.boost[i] * w;
          }
          let s = fineSuitability(h, st, ev, !!p.ev, b);
          if (p.timing) s *= t;
          if (s > best) best = s;
        }
        if (best <= 0) continue;
        const k = Math.round(Math.min(1, Math.pow(best, 0.85)) * 255) * 4;
        const o = (y * size.x + x) * 4;
        px[o] = RAMP[k];
        px[o + 1] = RAMP[k + 1];
        px[o + 2] = RAMP[k + 2];
        px[o + 3] = RAMP[k + 3];
        any = true;
      }
    }
    if (any) ctx.putImageData(img, 0, 0);
  },
});

export function baseLayers() {
  return {
    Map: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }),
    Topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
      maxZoom: 17,
      subdomains: 'abc',
      attribution:
        'Map data &copy; OpenStreetMap contributors, SRTM | Style &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
    }),
    Satellite: L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' },
    ),
  };
}

/** Reference overlays served live by public OGC services. */
export function referenceOverlays() {
  return {
    'Soil pH (SoilGrids)': L.tileLayer.wms('https://maps.isric.org/mapserv?map=/map/phh2o.map', {
      layers: 'phh2o_5-15cm_mean',
      format: 'image/png',
      transparent: true,
      opacity: 0.6,
      attribution: 'Soil: <a href="https://soilgrids.org">ISRIC SoilGrids</a> (CC BY 4.0)',
    }),
    'Land cover (WorldCover)': L.tileLayer.wms('https://services.terrascope.be/wms/v2', {
      layers: 'WORLDCOVER_2021_MAP',
      format: 'image/png',
      transparent: true,
      opacity: 0.6,
      attribution: 'Land cover: ESA WorldCover 2021 via VITO Terrascope (CC BY 4.0)',
    }),
  };
}

/** GBIF occurrence density tiles for a taxon in Belgium. */
export function gbifLayer(taxonKey) {
  return L.tileLayer(
    `https://api.gbif.org/v2/map/occurrence/density/{z}/{x}/{y}@1x.png?srs=EPSG:3857&taxonKey=${taxonKey}&country=BE&bin=hex&hexPerTile=48&style=classic.poly`,
    { maxZoom: 18, opacity: 0.85, zIndex: 400, attribution: 'Observations: <a href="https://www.gbif.org">GBIF.org</a>' },
  );
}
