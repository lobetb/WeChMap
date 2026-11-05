// 12 m vegetation classes, stored as Web Mercator zoom-13 grayscale PNG tiles (class = value / 16).
// Used from zoom 13 upwards to refine the 500 m habitat score down to individual woods, edges and meadows.

export const FINE_Z = 13;

export const FINE_CLASS_NAMES = [
  'outside Belgium',
  'broadleaf forest',
  'conifer forest',
  'broadleaf forest edge',
  'conifer forest edge',
  'grassland',
  'grassland near trees',
  'heath / shrubland',
  'cropland',
  'built-up',
  'water',
  'wetland',
  'bare ground / moss',
];

export class FineTiles {
  constructor(baseUrl, index) {
    this.base = baseUrl;
    this.index = index;
    this.cache = new Map(); // key -> Promise<Uint8Array|null>
    this.max = 160; // ~10 MB of decoded tiles
  }

  static async load(baseUrl) {
    try {
      const r = await fetch(`${baseUrl}fine/index.json`);
      if (!r.ok) return null;
      return new FineTiles(baseUrl, await r.json());
    } catch {
      return null;
    }
  }

  has(tx, ty) {
    const { x0, y0, nx, ny, has } = this.index;
    const i = tx - x0;
    const j = ty - y0;
    if (i < 0 || j < 0 || i >= nx || j >= ny) return false;
    return has[j * nx + i] === '1';
  }

  /** Decoded classes (Uint8Array 256*256) of a zoom-13 tile, or null if none. */
  tile(tx, ty) {
    const key = tx + '/' + ty;
    if (this.cache.has(key)) {
      const p = this.cache.get(key);
      this.cache.delete(key); // LRU: move to the end
      this.cache.set(key, p);
      return p;
    }
    const p = this.has(tx, ty) ? this._fetch(tx, ty) : Promise.resolve(null);
    this.cache.set(key, p);
    if (this.cache.size > this.max) this.cache.delete(this.cache.keys().next().value);
    return p;
  }

  async _fetch(tx, ty) {
    try {
      const res = await fetch(`${this.base}fine/${FINE_Z}/${tx}/${ty}.png`);
      if (!res.ok) return null;
      const bmp = await createImageBitmap(await res.blob());
      const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const px = ctx.getImageData(0, 0, 256, 256).data;
      const out = new Uint8Array(256 * 256);
      for (let i = 0; i < out.length; i++) out[i] = Math.round(px[i * 4] / 16);
      return out;
    } catch {
      return null;
    }
  }

  /** Class at a lat/lon (async), or null when unknown. */
  async classAt(lat, lon) {
    const n = 2 ** FINE_Z;
    const X = ((lon + 180) / 360) * n * 256;
    const r = (lat * Math.PI) / 180;
    const Y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n * 256;
    const t = await this.tile(Math.floor(X / 256), Math.floor(Y / 256));
    if (!t) return null;
    return t[Math.floor(Y % 256) * 256 + Math.floor(X % 256)];
  }
}

/** Global zoom-13 pixel coordinates of a lat/lon. */
export function fineXY(lat, lon) {
  const n = 2 ** FINE_Z * 256;
  const r = (lat * Math.PI) / 180;
  return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
}

/** Inverse of fineXY. */
export function fineLatLon(X, Y) {
  const n = 2 ** FINE_Z * 256;
  const lon = (X / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * Y) / n))) * 180) / Math.PI;
  return [lat, lon];
}
