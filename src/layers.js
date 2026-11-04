// Map layers: the suitability heat layer (rendered client-side from the grid) and
// external base maps / reference overlays.
import L from 'leaflet';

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
 * GridLayer drawing a per-cell score array (Float32Array, 0..1) with bilinear smoothing.
 * Projection-correct: each tile pixel is mapped back to lat/lon.
 */
export const ScoreLayer = L.GridLayer.extend({
  options: { tileSize: 256, opacity: 0.85, updateWhenZooming: false, maxNativeZoom: 18, zIndex: 300 },

  initialize(grid, options) {
    L.setOptions(this, options);
    this.grid = grid;
    this.scores = null;
    this.mask = grid.region;
    const b = grid.bounds;
    this.options.bounds = L.latLngBounds(b[0], b[1]);
  },

  setScores(scores) {
    this.scores = scores;
    this.redraw();
  },

  createTile(coords) {
    const tile = document.createElement('canvas');
    const size = this.getTileSize();
    tile.width = size.x;
    tile.height = size.y;
    if (!this.scores) return tile;
    const g = this.grid;
    const ctx = tile.getContext('2d');
    const img = ctx.createImageData(size.x, size.y);
    const px = img.data;
    const nw = coords.scaleBy(size);
    const map = this._map;
    const z = coords.z;
    // separable projection: column -> lon, row -> lat
    const colF = new Float32Array(size.x);
    for (let x = 0; x < size.x; x++) {
      const ll = map.unproject([nw.x + x + 0.5, nw.y], z);
      colF[x] = (ll.lng - g.lon0) / g.dlon - 0.5;
    }
    const rowF = new Float32Array(size.y);
    for (let y = 0; y < size.y; y++) {
      const ll = map.unproject([nw.x, nw.y + y + 0.5], z);
      rowF[y] = (g.lat1 - ll.lat) / g.dlat - 0.5;
    }
    const S = this.scores;
    const M = this.mask;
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
        // bilinear over valid neighbours only (keeps the border crisp)
        let s = 0;
        let w = 0;
        const v00 = val(r0, c0);
        const v01 = val(r0, c0 + 1);
        const v10 = val(r0 + 1, c0);
        const v11 = val(r0 + 1, c0 + 1);
        // the pixel must lie in a Belgian cell itself
        const own = val(Math.round(rf), Math.round(cf));
        if (own < 0) continue;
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
    return tile;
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
