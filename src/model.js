// Suitability model for the 10 target species.
//
// Score for a grid cell and a day = habitat suitability x timing.
//
//  habitat  (static, 0..1): host trees / vegetation, soil pH and texture, topography,
//           blended with GBIF observation density (evidence) and the user's own finds.
//  timing   (dynamic, 0..1): fruiting season, rain in the species' lag window, soil moisture,
//           soil temperature over the past week and recent frost.
//
// Everything here is pure and has no browser dependencies so it can be unit-tested with node.

export const clamp = (x, lo = 0, hi = 1) => (x < lo ? lo : x > hi ? hi : x);

/** Trapezoidal membership: 0 below a, ramps to 1 between b and c, back to 0 at d. */
export function trapezoid(x, [a, b, c, d]) {
  if (x == null || Number.isNaN(x)) return null;
  if (x <= a || x >= d) return 0;
  if (x >= b && x <= c) return 1;
  if (x < b) return (x - a) / (b - a);
  return (d - x) / (d - c);
}

/** Decode one cell of the uint8 grid into physical values. */
export function decodeCell(get) {
  const conifer = get('conifer');
  const ph = get('ph');
  const clay = get('clay');
  const sand = get('sand');
  const soc = get('soc');
  return {
    region: get('region'),
    tree: get('tree') / 100,
    conifer: conifer === 255 ? null : conifer / 100,
    grass: get('grass') / 100,
    shrub: get('shrub') / 100,
    crop: get('crop') / 100,
    built: get('built') / 100,
    wet: get('wet') / 100,
    edge: get('edge') / 100,
    elev: get('elev') * 3,
    slope: get('slope') / 5,
    tpi: get('tpi') - 128,
    ph: ph === 255 ? null : ph / 10,
    clay: clay === 255 ? null : clay,
    sand: sand === 255 ? null : sand,
    soc: soc === 255 ? null : soc,
  };
}

/**
 * Habitat suitability from land cover, soil and topography (no observations).
 * Returns { score, factors } with each factor in 0..1 (soft factors never reach 0).
 */
export function habitatScore(sp, c) {
  const h = sp.hosts;
  // When leaf type is unknown assume the Belgian average (~30 % conifers).
  const conShare = c.conifer == null ? 0.3 : c.conifer;
  const broad = c.tree * (1 - conShare);
  const con = c.tree * conShare;
  const open = clamp(c.grass + 0.5 * c.shrub);
  const raw =
    h.broadleaf * broad +
    h.conifer * con +
    h.grass * open +
    h.edge * c.edge * clamp(c.tree * 3) + // woodland edges, not hedgerows in open farmland
    h.built * Math.min(c.built, 0.5) * c.tree * 4 + // parks & gardens: built land *with* trees
    h.wet * c.wet * (c.tree > 0.05 ? 1 : 0.3);
  // Ramp: scattered trees / hedgerows (raw < 0.12) count for little, a cell ~2/3 covered
  // by good host is already optimal.
  let host = clamp((raw - 0.12) / 0.55);
  host = host * host * (3 - 2 * host); // smoothstep
  // heavily built-up or arable cells are poor whatever is left
  host *= 1 - 0.8 * clamp((c.built - 0.35) / 0.5);
  host *= 1 - 0.5 * clamp((c.crop - 0.5) / 0.5);
  host = clamp(host);

  let ph = 1;
  if (sp.ph && c.ph != null) ph = 0.15 + 0.85 * trapezoid(c.ph, sp.ph);
  else if (sp.ph) ph = 0.8; // unknown soil: mild uncertainty penalty
  else ph = 0.8; // wood-decay species: a suitable (dead/old) tree is not present everywhere in a wood

  let texture = 1;
  if (sp.clay && c.clay != null) texture = 0.4 + 0.6 * trapezoid(c.clay, sp.clay);

  // tpi < 0 = hollow / valley. sp.tpi -1: prefers valleys and moist hollows.
  let topo = 1;
  if (sp.tpi < 0) topo = clamp(0.85 - (c.tpi / 25) * -sp.tpi + 0.25 * c.wet, 0.55, 1);

  const score = host * ph * texture * topo;
  return { score, factors: { host, ph, texture, topo } };
}

/** Observation evidence 0..1 from the log-scaled GBIF density byte. */
export const evidenceFromObs = (b) => clamp(b / 230);

/** Blend modelled habitat with observation evidence (probabilistic OR). */
export function suitability(habitat, evidence, hasEvidence = true) {
  if (!hasEvidence) return habitat;
  return 1 - (1 - 0.85 * habitat) * (1 - 0.65 * evidence);
}

/** Smooth monthly season weight for a date (linear between mid-months). */
export function seasonWeight(sp, date) {
  const d = new Date(date);
  const year = d.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const doy = (d.getTime() - start) / 86400000; // 0..365
  const daysInYear = (Date.UTC(year + 1, 0, 1) - start) / 86400000;
  const m = (doy / daysInYear) * 12 - 0.5; // month index, centred mid-month
  const i0 = Math.floor(m);
  const t = m - i0;
  const w = sp.months;
  const a = w[(i0 + 12) % 12];
  const b = w[(i0 + 13) % 12];
  return a + (b - a) * t;
}

/**
 * Weather-derived timing factor for one species at one weather location.
 * `wx` holds daily arrays aligned on wx.days (ISO dates):
 *   precip (mm), tmin (°C), soilT (°C, daily mean 6 cm), soilM (m³/m³, daily mean 3-9 cm)
 * `dayIndex` is the index in wx.days of the target day.
 */
export function weatherFactors(sp, wx, dayIndex) {
  const sum = (arr, from, to) => {
    let s = 0;
    let n = 0;
    for (let i = Math.max(0, from); i <= Math.min(arr.length - 1, to); i++) {
      if (arr[i] != null) {
        s += arr[i];
        n++;
      }
    }
    return n ? s : null;
  };
  const mean = (arr, from, to) => {
    let s = 0;
    let n = 0;
    for (let i = Math.max(0, from); i <= Math.min(arr.length - 1, to); i++) {
      if (arr[i] != null) {
        s += arr[i];
        n++;
      }
    }
    return n ? s / n : null;
  };
  const r = sp.rain;
  const rainMm = sum(wx.precip, dayIndex - r.to, dayIndex - r.from);
  const o = r.optimum;
  const rainF = rainMm == null ? 0.6 : 0.08 + 0.92 * trapezoid(rainMm, [o * 0.15, o * 0.8, o * 4, o * 8]);

  const sm = mean(wx.soilM, dayIndex - 2, dayIndex);
  const moistF = sm == null ? 0.6 : 0.1 + 0.9 * trapezoid(sm, [0.1, 0.24, 0.48, 0.62]);
  const wet = 0.6 * rainF + 0.4 * moistF;

  const soilT = mean(wx.soilT, dayIndex - 6, dayIndex);
  const tempF = soilT == null ? 0.6 : 0.05 + 0.95 * trapezoid(soilT, sp.soilTemp);

  let frostDays = 0;
  for (let i = Math.max(0, dayIndex - 7); i <= dayIndex; i++) if (wx.tmin[i] != null && wx.tmin[i] < -1) frostDays++;
  const frostF = 1 - (1 - sp.frostTolerance) * clamp(frostDays / 3);

  return {
    score: wet * tempF * frostF,
    rainMm,
    soilM: sm,
    soilT,
    frostDays,
    factors: { rain: rainF, moisture: moistF, temperature: tempF, frost: frostF },
  };
}

/** Combine season and weather into the timing factor. */
export function timing(season, weather) {
  return season * (0.2 + 0.8 * weather);
}

/** Qualitative label for a 0..1 score. */
export function label(score) {
  if (score >= 0.6) return 'Excellent';
  if (score >= 0.4) return 'Good';
  if (score >= 0.22) return 'Fair';
  if (score >= 0.1) return 'Low';
  return 'Very low';
}

// ------------------------------------------------------------------ 12 m refinement
// Fine vegetation classes (see src/fine.js): 1 broadleaf, 2 conifer, 3 broadleaf edge, 4 conifer edge,
// 5 grassland, 6 grassland near trees, 7 heath/shrub, 8 cropland, 9 built-up, 10 water, 11 wetland, 12 bare.

/** How well a single 12 m pixel of a given class suits a species' host requirements (0..1). */
export function fineHostWeights(sp) {
  const h = sp.hosts;
  const w = new Float32Array(13);
  w[1] = h.broadleaf;
  w[2] = h.conifer;
  w[3] = Math.max(h.broadleaf, h.edge);
  w[4] = Math.max(h.conifer, h.edge);
  w[5] = h.grass;
  w[6] = Math.max(h.grass, 0.8 * h.edge);
  w[7] = Math.max(0.5 * h.grass, 0.4 * h.conifer);
  w[8] = 0;
  w[9] = h.built;
  w[10] = 0;
  w[11] = h.wet;
  w[12] = 0;
  return w;
}

/** Non-host part of the habitat score of a 500 m cell: soil pH x texture x topography. */
export function soilTopoFactor(sp, c) {
  const f = habitatScore(sp, c).factors;
  return f.ph * f.texture * f.topo;
}

/**
 * Suitability of one 12 m pixel: its own host value combined with the 500 m cell's soil/terrain,
 * observation evidence (only where the pixel is plausible habitat) and the boost from own finds.
 */
export function fineSuitability(host, soilTopo, evidence, hasEvidence, boost = 0) {
  const hab = host * soilTopo;
  let s = hasEvidence ? 1 - (1 - 0.85 * hab) * (1 - 0.65 * evidence * Math.min(1, host * 1.5)) : hab;
  if (boost > 0) s = 1 - (1 - s) * (1 - boost);
  return s;
}
