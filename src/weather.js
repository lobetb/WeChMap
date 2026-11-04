// Live weather from Open-Meteo (free, no key, CORS-enabled) on a coarse lattice over Belgium.
// Past 35 days + 8 forecast days of: daily precipitation, min temperature,
// and hourly soil temperature (6 cm) / soil moisture (3-9 cm) aggregated to daily means.
import { weatherFactors, seasonWeight, timing } from './model.js';

export const LATTICE = {
  lat0: 49.45, // southern row
  dlat: 0.3,
  nlat: 8,
  lon0: 2.5, // western column
  dlon: 0.5,
  nlon: 9,
};

const CACHE_KEY = 'wechmap-weather-v1';
const TTL_MS = 3 * 3600 * 1000;
const PAST_DAYS = 35;
const FORECAST_DAYS = 8;

export function latticePoints() {
  const pts = [];
  for (let i = 0; i < LATTICE.nlat; i++) {
    for (let j = 0; j < LATTICE.nlon; j++) {
      pts.push([+(LATTICE.lat0 + i * LATTICE.dlat).toFixed(3), +(LATTICE.lon0 + j * LATTICE.dlon).toFixed(3)]);
    }
  }
  return pts;
}

function readCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    return c && c.points && c.days ? c : null;
  } catch {
    return null;
  }
}

function writeCache(c) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(c));
  } catch {
    /* storage full or unavailable: ignore */
  }
}

/** Convert one Open-Meteo location response into our compact daily structure. */
export function toDaily(loc) {
  const days = loc.daily.time;
  const idx = Object.fromEntries(days.map((d, i) => [d, i]));
  const n = days.length;
  const sT = new Array(n).fill(0);
  const sTn = new Array(n).fill(0);
  const sM = new Array(n).fill(0);
  const sMn = new Array(n).fill(0);
  const h = loc.hourly || { time: [] };
  for (let k = 0; k < h.time.length; k++) {
    const i = idx[h.time[k].slice(0, 10)];
    if (i == null) continue;
    const t = h.soil_temperature_6cm?.[k];
    const m = h.soil_moisture_3_to_9cm?.[k];
    if (t != null) {
      sT[i] += t;
      sTn[i]++;
    }
    if (m != null) {
      sM[i] += m;
      sMn[i]++;
    }
  }
  const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
  return {
    precip: loc.daily.precipitation_sum.map(r1),
    tmin: loc.daily.temperature_2m_min.map(r1),
    tmax: loc.daily.temperature_2m_max.map(r1),
    soilT: sT.map((s, i) => (sTn[i] ? r1(s / sTn[i]) : null)),
    soilM: sM.map((s, i) => (sMn[i] ? Math.round((s / sMn[i]) * 1000) / 1000 : null)),
    days,
  };
}

export async function fetchWeather({ force = false } = {}) {
  const cached = readCache();
  if (!force && cached && Date.now() - cached.fetched < TTL_MS) return { ...cached, stale: false };
  const pts = latticePoints();
  const params = new URLSearchParams({
    latitude: pts.map((p) => p[0]).join(','),
    longitude: pts.map((p) => p[1]).join(','),
    daily: 'precipitation_sum,temperature_2m_min,temperature_2m_max',
    hourly: 'soil_temperature_6cm,soil_moisture_3_to_9cm',
    past_days: String(PAST_DAYS),
    forecast_days: String(FORECAST_DAYS),
    timezone: 'Europe/Brussels',
  });
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
    let json = await res.json();
    if (!Array.isArray(json)) json = [json];
    const daily = json.map(toDaily);
    const out = { fetched: Date.now(), days: daily[0].days, points: daily.map(({ days, ...rest }) => rest) };
    writeCache(out);
    return { ...out, stale: false };
  } catch (e) {
    if (cached) return { ...cached, stale: true, error: String(e) };
    throw e;
  }
}

/** Index of today (Europe/Brussels) in the weather day list. */
export function todayIndex(wx, now = new Date()) {
  const iso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(now);
  const i = wx.days.indexOf(iso);
  return i >= 0 ? i : Math.min(PAST_DAYS, wx.days.length - 1);
}

/**
 * Timing factor (season x weather) for one species and day at every lattice point.
 * Returns Float32Array(nlat*nlon) plus per-point detail for the info panel.
 */
export function timingLattice(sp, wx, dayIndex) {
  const date = wx.days[dayIndex];
  const season = seasonWeight(sp, date + 'T12:00:00Z');
  const vals = new Float32Array(wx.points.length);
  const detail = [];
  for (let p = 0; p < wx.points.length; p++) {
    const f = weatherFactors(sp, wx.points[p], dayIndex);
    vals[p] = timing(season, f.score);
    detail.push(f);
  }
  return { vals, season, detail, date };
}

/** Bilinear interpolation weights on the lattice for a lat/lon. */
export function latticeWeights(lat, lon) {
  const fi = Math.min(Math.max((lat - LATTICE.lat0) / LATTICE.dlat, 0), LATTICE.nlat - 1.0001);
  const fj = Math.min(Math.max((lon - LATTICE.lon0) / LATTICE.dlon, 0), LATTICE.nlon - 1.0001);
  const i = Math.floor(fi);
  const j = Math.floor(fj);
  const ti = fi - i;
  const tj = fj - j;
  const idx = (a, b) => a * LATTICE.nlon + b;
  return [
    [idx(i, j), (1 - ti) * (1 - tj)],
    [idx(i, j + 1), (1 - ti) * tj],
    [idx(i + 1, j), ti * (1 - tj)],
    [idx(i + 1, j + 1), ti * tj],
  ];
}

export function interpolate(vals, lat, lon) {
  let s = 0;
  for (const [k, w] of latticeWeights(lat, lon)) s += vals[k] * w;
  return s;
}

/** Nearest lattice point index (for showing local weather numbers). */
export function nearestPoint(lat, lon) {
  const i = Math.round(Math.min(Math.max((lat - LATTICE.lat0) / LATTICE.dlat, 0), LATTICE.nlat - 1));
  const j = Math.round(Math.min(Math.max((lon - LATTICE.lon0) / LATTICE.dlon, 0), LATTICE.nlon - 1));
  return i * LATTICE.nlon + j;
}

/** Interpolated daily weather summary at a location (for the spot panel). */
export function localWeather(wx, lat, lon, dayIndex) {
  const ws = latticeWeights(lat, lon);
  const val = (key, d) => {
    let s = 0;
    let wsum = 0;
    for (const [k, w] of ws) {
      const v = wx.points[k][key][d];
      if (v != null) {
        s += v * w;
        wsum += w;
      }
    }
    return wsum ? s / wsum : null;
  };
  let rain14 = 0;
  for (let d = Math.max(0, dayIndex - 13); d <= dayIndex; d++) rain14 += val('precip', d) || 0;
  let rain30 = 0;
  for (let d = Math.max(0, dayIndex - 29); d <= dayIndex; d++) rain30 += val('precip', d) || 0;
  let soilT = 0;
  let n = 0;
  for (let d = Math.max(0, dayIndex - 6); d <= dayIndex; d++) {
    const v = val('soilT', d);
    if (v != null) {
      soilT += v;
      n++;
    }
  }
  return {
    rain14,
    rain30,
    soilT7: n ? soilT / n : null,
    soilM: val('soilM', dayIndex),
    tmin: val('tmin', dayIndex),
    tmax: val('tmax', dayIndex),
  };
}
