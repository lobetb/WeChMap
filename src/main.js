import 'leaflet/dist/leaflet.css';
import './styles.css';
import L from 'leaflet';
import SPECIES from './species.json';
import { Grid, findBoostField } from './grid.js';
import { fetchWeather, todayIndex, timingLattice, LATTICE, localWeather } from './weather.js';
import { habitatScore, weatherFactors, seasonWeight, evidenceFromObs, label, fineHostWeights, fineSuitability } from './model.js';
import { FineTiles, FINE_CLASS_NAMES, fineXY, fineLatLon } from './fine.js';
import { listFinds, saveFind, deleteFind, compressPhoto, exportGeoJSON, importGeoJSON } from './finds.js';
import { ScoreLayer, baseLayers, referenceOverlays, gbifLayer, rampCss } from './layers.js';
import { $, $$, esc, ICONS, Sheet, toast, fmtDate, distanceKm } from './ui.js';
import { REGION_RULES, SAFETY } from './texts.js';
import { isNative, saveTextFile, onBackButton } from './native.js';

const BASE = import.meta.env.BASE_URL;
const SP = Object.fromEntries(SPECIES.map((s) => [s.id, s]));
const PREFS_KEY = 'wechmap-prefs-v1';

const state = {
  species: 'all',
  mode: 'now', // 'now' | 'habitat'
  dayOffset: 0, // 0 = today, up to +7
  grid: null,
  wx: null,
  today: 0,
  finds: [],
  scores: null,
  argmax: null,
  me: null, // [lat, lon]
  placing: false,
  overlays: { gbif: false, soil: false, landcover: false, finds: true },
  base: 'Map',
};

// ------------------------------------------------------------------ prefs
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    if (p.species && (p.species === 'all' || SP[p.species])) state.species = p.species;
    if (p.mode) state.mode = p.mode;
    if (p.base) state.base = p.base;
    if (p.overlays) Object.assign(state.overlays, p.overlays);
    return p;
  } catch {
    return {};
  }
}
function savePrefs() {
  const c = map.getCenter();
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        species: state.species,
        mode: state.mode,
        base: state.base,
        overlays: state.overlays,
        view: [c.lat, c.lng, map.getZoom()],
      }),
    );
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------------ map
const prefs = loadPrefs();
const map = L.map('map', {
  zoomControl: false,
  minZoom: 7,
  maxBounds: [
    [48.8, 1.0],
    [52.3, 7.6],
  ],
  maxBoundsViscosity: 0.8,
  preferCanvas: true,
});
map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
if (prefs.view) map.setView([prefs.view[0], prefs.view[1]], prefs.view[2]);
else map.fitBounds([
  [49.5, 2.55],
  [51.5, 6.4],
]);
L.control.zoom({ position: 'topright' }).addTo(map);
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);

const BASES = baseLayers();
(BASES[state.base] || BASES.Map).addTo(map);
const REFS = referenceOverlays();
let gbifTiles = null;
const findsLayer = L.layerGroup().addTo(map);
let meMarker = null;
let meCircle = null;
let spotMarker = null;
let scoreLayer = null;
let outline = null;

const sheet = new Sheet($('#sheet'));

// ------------------------------------------------------------------ boot
async function boot() {
  buildChrome();
  setStatus('Loading habitat data…');
  try {
    [state.grid, state.fine] = await Promise.all([Grid.load(BASE, SPECIES), FineTiles.load(BASE)]);
  } catch (e) {
    console.error(e);
    setStatus(`Could not load habitat data (${e.message || e}). Check your connection and reload.`, 'error');
    return;
  }
  scoreLayer = new ScoreLayer(state.grid, { opacity: 0.8, className: 'score-layer' }).addTo(map);
  fetch(`${BASE}data/belgium.geojson`)
    .then((r) => r.json())
    .then((gj) => {
      outline = L.geoJSON(gj, {
        style: { color: '#3b2f2f', weight: 1.2, opacity: 0.6, fill: false, dashArray: '4 3' },
        interactive: false,
      }).addTo(map);
    })
    .catch(() => {});

  state.finds = await listFinds().catch(() => []);
  renderFinds();
  applyOverlays();
  recompute();
  setStatus('Fetching live weather…');
  await loadWeather();
}

async function loadWeather(force = false) {
  try {
    state.wx = await fetchWeather({ force });
    state.today = todayIndex(state.wx);
    const maxAhead = Math.min(7, state.wx.days.length - 1 - state.today);
    $('#day').max = String(maxAhead);
    if (state.wx.stale) setStatus('Offline — using weather from ' + new Date(state.wx.fetched).toLocaleString('en-GB'), 'warn');
    else setStatus(null);
  } catch (e) {
    console.warn(e);
    state.wx = null;
    setStatus('Live weather unavailable — "Now" uses the seasonal calendar only.', 'warn');
  }
  updateDayLabel();
  recompute();
  updateChipBadges();
}

function setStatus(msg, kind = 'info') {
  const el = $('#status');
  if (!msg) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.className = 'status ' + kind;
  el.textContent = msg;
}

// ------------------------------------------------------------------ chrome
function buildChrome() {
  $('#btnLocate').innerHTML = ICONS.locate;
  $('#btnSpots').innerHTML = ICONS.star;
  $('#btnAdd').innerHTML = ICONS.plus;
  $('#btnMenu').innerHTML = ICONS.menu;
  $('#btnInfo').innerHTML = ICONS.info;
  $('.sheet-close').innerHTML = ICONS.close;

  const chips = $('#chips');
  chips.innerHTML =
    `<button class="chip" data-sp="all"><span class="dot all"></span>All species</button>` +
    SPECIES.map(
      (s) =>
        `<button class="chip" data-sp="${s.id}"><span class="dot" style="background:${s.color}"></span>${esc(
          s.names.en,
        )}<span class="badge" data-badge="${s.id}"></span></button>`,
    ).join('');
  chips.addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    selectSpecies(b.dataset.sp);
  });
  markChip();

  $$('#mode button').forEach((b) =>
    b.addEventListener('click', () => {
      state.mode = b.dataset.mode;
      markMode();
      recompute();
      savePrefs();
    }),
  );
  markMode();

  $('#day').addEventListener('input', (e) => {
    state.dayOffset = +e.target.value;
    updateDayLabel();
    recompute();
  });

  $('#btnLocate').addEventListener('click', locate);
  $('#btnSpots').addEventListener('click', showTopSpots);
  $('#btnAdd').addEventListener('click', startPlacing);
  $('#btnMenu').addEventListener('click', showMenu);
  $('#btnInfo').addEventListener('click', () =>
    state.species === 'all' ? showSpeciesGuide() : showSpecies(SP[state.species]),
  );
  $('#placeCancel').addEventListener('click', stopPlacing);
  $('#placeHere').addEventListener('click', () => {
    const c = map.getCenter();
    stopPlacing();
    openFindForm({ lat: c.lat, lon: c.lng });
  });
  $('#placeGps').addEventListener('click', async () => {
    try {
      const p = await getPosition();
      stopPlacing();
      openFindForm({ lat: p[0], lon: p[1] });
    } catch (e) {
      toast('Location unavailable: ' + e.message);
    }
  });

  map.on('click', (e) => {
    if (state.placing) return;
    showSpot(e.latlng.lat, e.latlng.lng);
  });
  map.on('moveend', savePrefs);
  $('#legend').innerHTML = legendHtml();
  // keep the floating info panel (wide screens) above the bottom controls, whatever their height
  const controls = $('#controls');
  const setControlsH = () =>
    document.documentElement.style.setProperty('--controls-h', Math.ceil(controls.getBoundingClientRect().height) + 'px');
  if ('ResizeObserver' in window) new ResizeObserver(setControlsH).observe(controls);
  setControlsH();
  $('#status').addEventListener('click', () => ($('#status').hidden = true));
}

function markChip() {
  $$('#chips .chip').forEach((c) => c.classList.toggle('active', c.dataset.sp === state.species));
  const active = $(`#chips .chip[data-sp="${state.species}"]`);
  active?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
}

function markMode() {
  $$('#mode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
  $('#dayWrap').classList.toggle('disabled', state.mode !== 'now');
}

function selectSpecies(id) {
  state.species = id;
  markChip();
  recompute();
  applyOverlays();
  savePrefs();
}

function updateDayLabel() {
  const el = $('#dayLabel');
  if (!state.wx) {
    el.textContent = 'Today';
    return;
  }
  const d = state.wx.days[state.today + state.dayOffset];
  el.textContent = state.dayOffset === 0 ? 'Today' : state.dayOffset === 1 ? 'Tomorrow' : fmtDate(d);
}

function legendHtml() {
  const stops = Array.from({ length: 11 }, (_, i) => rampCss(i / 10)).join(',');
  return `<div class="ramp" style="background:linear-gradient(90deg,${stops})"></div><div class="ramp-labels"><span>Unlikely</span><span>Likely</span></div>`;
}

// "in season now" badges on chips: national median timing today
function updateChipBadges() {
  for (const sp of SPECIES) {
    const el = $(`[data-badge="${sp.id}"]`);
    if (!el) continue;
    const t = nationalTiming(sp);
    el.className = 'badge ' + (t >= 0.45 ? 'hot' : t >= 0.2 ? 'warm' : '');
    el.title = t >= 0.45 ? 'Fruiting conditions good' : t >= 0.2 ? 'Some chance' : 'Out of season';
  }
}

function nationalTiming(sp, dayOffset = 0) {
  if (!state.wx) return seasonWeight(sp, new Date()) * 0.75;
  const { vals } = timingLattice(sp, state.wx, state.today + dayOffset);
  // lattice points over Belgium (rough box)
  const inside = [];
  for (let i = 0; i < LATTICE.nlat; i++)
    for (let j = 0; j < LATTICE.nlon; j++) {
      const lat = LATTICE.lat0 + i * LATTICE.dlat;
      const lon = LATTICE.lon0 + j * LATTICE.dlon;
      if (lat > 49.5 && lat < 51.4 && lon > 2.6 && lon < 6.3) inside.push(vals[i * LATTICE.nlon + j]);
    }
  inside.sort((a, b) => a - b);
  return inside[Math.floor(inside.length / 2)] ?? 0;
}

// ------------------------------------------------------------------ scoring
function findBoost(sp) {
  return findBoostField(state.grid, state.finds, sp.id);
}

/** Per-cell timing (season x weather) for a species on the selected day. */
function timingField(sp) {
  const g = state.grid;
  const out = new Float32Array(g.n);
  if (!state.wx) {
    out.fill(seasonWeight(sp, new Date()) * 0.75);
    return out;
  }
  const { vals } = timingLattice(sp, state.wx, state.today + state.dayOffset);
  // bilinear interpolation, row by row (lat constant per row)
  for (let r = 0; r < g.rows; r++) {
    const lat = g.lat1 - (r + 0.5) * g.dlat;
    const fi = Math.min(Math.max((lat - LATTICE.lat0) / LATTICE.dlat, 0), LATTICE.nlat - 1.0001);
    const i = Math.floor(fi);
    const ti = fi - i;
    for (let c = 0; c < g.cols; c++) {
      const k = r * g.cols + c;
      if (!g.region[k]) continue;
      const lon = g.lon0 + (c + 0.5) * g.dlon;
      const fj = Math.min(Math.max((lon - LATTICE.lon0) / LATTICE.dlon, 0), LATTICE.nlon - 1.0001);
      const j = Math.floor(fj);
      const tj = fj - j;
      const a = vals[i * LATTICE.nlon + j];
      const b = vals[i * LATTICE.nlon + j + 1];
      const cc = vals[(i + 1) * LATTICE.nlon + j];
      const d = vals[(i + 1) * LATTICE.nlon + j + 1];
      out[k] = (a * (1 - tj) + b * tj) * (1 - ti) + (cc * (1 - tj) + d * tj) * ti;
    }
  }
  return out;
}

/** Coarse scores for one species, plus the per-cell factors the 12 m view needs. */
function speciesScores(sp) {
  const g = state.grid;
  const boost = findBoost(sp);
  const suit = g.suitability(sp, boost);
  const fine = { host: fineHostWeights(sp), soilTopo: g.soilTopo(sp), ev: g.evidence(sp), boost, timing: null };
  if (state.mode === 'habitat') return { scores: suit, fine };
  const t = timingField(sp);
  fine.timing = t;
  const out = new Float32Array(suit.length);
  for (let i = 0; i < suit.length; i++) out[i] = suit[i] * t[i];
  return { scores: out, fine };
}

function recompute() {
  if (!state.grid) return;
  const g = state.grid;
  if (state.species === 'all') {
    const best = new Float32Array(g.n);
    const arg = new Uint8Array(g.n);
    state.fineParams = [];
    SPECIES.forEach((sp, s) => {
      const { scores: sc, fine } = speciesScores(sp);
      state.fineParams.push(fine);
      for (let i = 0; i < g.n; i++)
        if (sc[i] > best[i]) {
          best[i] = sc[i];
          arg[i] = s;
        }
    });
    state.scores = best;
    state.argmax = arg;
  } else {
    const { scores, fine } = speciesScores(SP[state.species]);
    state.scores = scores;
    state.fineParams = [fine];
    state.argmax = null;
  }
  // "Now" scores are small numbers multiplied together; stretch for display so that
  // the best cells of the day reach the top of the colour ramp.
  scoreLayer.setScores(displayScale(state.scores), state.fine, state.fineParams);
  updateHint();
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Main fruiting months, e.g. "Aug–Nov" (handles seasons that wrap over New Year). */
function seasonRange(sp) {
  const on = sp.months.map((w) => w >= 0.5);
  let start = on.findIndex((v, i) => v && !on[(i + 11) % 12]);
  if (start < 0) return 'all year';
  let end = start;
  while (on[(end + 1) % 12] && (end + 1) % 12 !== start) end = (end + 1) % 12;
  return start === end ? MONTHS[start] : `${MONTHS[start]}–${MONTHS[end]}`;
}

/** Why a species scores low right now (season or the most limiting weather factor), or null. */
function lowConditionsReason(sp) {
  const t = nationalTiming(sp, state.dayOffset);
  if (t >= 0.2) return null;
  const date = state.wx ? state.wx.days[state.today + state.dayOffset] + 'T12:00:00Z' : new Date();
  if (seasonWeight(sp, date) < 0.3) return `out of season (best ${seasonRange(sp)})`;
  if (!state.wx) return 'end of its season';
  // weather at the centre of Belgium
  const k = Math.round((50.6 - LATTICE.lat0) / LATTICE.dlat) * LATTICE.nlon + Math.round((4.5 - LATTICE.lon0) / LATTICE.dlon);
  const wf = weatherFactors(sp, state.wx.points[k], state.today + state.dayOffset);
  const f = wf.factors;
  const worst = Object.entries(f).sort((a, b) => a[1] - b[1])[0][0];
  if (worst === 'temperature' && wf.soilT != null)
    return wf.soilT < sp.soilTemp[1]
      ? `soil too cold (${wf.soilT.toFixed(0)} °C, it prefers ${sp.soilTemp[1]}–${sp.soilTemp[2]} °C)`
      : `soil too warm (${wf.soilT.toFixed(0)} °C, it prefers ${sp.soilTemp[1]}–${sp.soilTemp[2]} °C)`;
  if (worst === 'rain') return `too little rain ${sp.rain.from}–${sp.rain.to} days ago (${Math.round(wf.rainMm ?? 0)} mm, needs ≈${sp.rain.optimum} mm)`;
  if (worst === 'moisture') return 'soils too dry';
  if (worst === 'frost') return `recent frosts (${wf.frostDays} nights)`;
  return 'end of its season';
}

function updateHint() {
  const el = $('#modeHint');
  if (state.mode === 'habitat') {
    el.textContent = 'Where it can grow (any time of year)';
    return;
  }
  const sp = state.species !== 'all' && SP[state.species];
  const why = sp && lowConditionsReason(sp);
  if (why) {
    el.innerHTML = `<b>Few ${esc(sp.names.en.toLowerCase())} expected now:</b> ${esc(why)}. <button class="link" id="toHabitat">Show where it grows</button>`;
    $('#toHabitat').addEventListener('click', () => {
      state.mode = 'habitat';
      markMode();
      recompute();
      savePrefs();
    });
    return;
  }
  el.textContent = state.wx ? 'Chance of finding it on the selected day' : 'Seasonal estimate (no live weather)';
}

function displayScale(scores) {
  // absolute scale (comparable between days and species), with a slight lift of the low end
  const out = new Float32Array(scores.length);
  for (let i = 0; i < scores.length; i++) out[i] = Math.pow(scores[i], 0.85);
  return out;
}

// ------------------------------------------------------------------ overlays
function applyOverlays() {
  for (const [name, layer] of Object.entries(REFS)) {
    const on = name.startsWith('Soil') ? state.overlays.soil : state.overlays.landcover;
    if (on && !map.hasLayer(layer)) layer.addTo(map);
    if (!on && map.hasLayer(layer)) map.removeLayer(layer);
  }
  if (state.overlays.finds && !map.hasLayer(findsLayer)) findsLayer.addTo(map);
  if (!state.overlays.finds && map.hasLayer(findsLayer)) map.removeLayer(findsLayer);
  if (gbifTiles) {
    map.removeLayer(gbifTiles);
    gbifTiles = null;
  }
  if (state.overlays.gbif && state.species !== 'all') {
    taxonKey(SP[state.species]).then((key) => {
      if (!key || !state.overlays.gbif || gbifTiles) return;
      gbifTiles = gbifLayer(key).addTo(map);
    });
  }
}

const keyCache = {};
async function taxonKey(sp) {
  const fromGrid = state.grid?.meta?.gbif?.[sp.id]?.taxonKey;
  if (fromGrid) return fromGrid;
  if (keyCache[sp.id]) return keyCache[sp.id];
  const ls = 'wechmap-taxon-' + sp.id;
  const cached = localStorage.getItem(ls);
  if (cached) return (keyCache[sp.id] = +cached);
  try {
    const m = await fetch(
      `https://api.gbif.org/v1/species/match?kingdom=Fungi&name=${encodeURIComponent(sp.gbif_name)}`,
    ).then((r) => r.json());
    const key = m.acceptedUsageKey || m.usageKey;
    if (key) localStorage.setItem(ls, String(key));
    return (keyCache[sp.id] = key);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ location
function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('not supported'));
    navigator.geolocation.getCurrentPosition(
      (p) => {
        state.me = [p.coords.latitude, p.coords.longitude];
        drawMe(p.coords.accuracy);
        resolve(state.me);
      },
      (e) => reject(e),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  });
}

function drawMe(acc) {
  if (!meMarker) {
    meMarker = L.circleMarker(state.me, {
      radius: 7,
      color: '#fff',
      weight: 2,
      fillColor: '#1a73e8',
      fillOpacity: 1,
      interactive: false,
    }).addTo(map);
    meCircle = L.circle(state.me, { radius: acc, color: '#1a73e8', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(map);
  } else {
    meMarker.setLatLng(state.me);
    meCircle.setLatLng(state.me).setRadius(acc);
  }
}

async function locate() {
  try {
    const p = await getPosition();
    map.flyTo(p, Math.max(map.getZoom(), 13));
  } catch (e) {
    toast('Location unavailable' + (e.message ? ': ' + e.message : ''));
  }
}

// ------------------------------------------------------------------ spot info
function rankAt(i, lat, lon, fineCls = null) {
  const g = state.grid;
  const c = g.cell(i);
  return SPECIES.map((sp) => {
    const hab = habitatScore(sp, c);
    const ev = g.hasGbif ? evidenceFromObs(g.obs(sp.id, i)) : 0;
    const boost = findBoost(sp);
    let suit = g.suitability(sp, boost)[i];
    let fineHost = null;
    if (fineCls) {
      // refine with the 12 m vegetation class of the exact spot
      fineHost = fineHostWeights(sp)[fineCls];
      const f = hab.factors;
      suit = fineSuitability(fineHost, f.ph * f.texture * f.topo, ev, g.hasGbif, boost ? boost[i] : 0);
    }
    let t = null;
    let wf = null;
    if (state.wx) {
      const tl = timingLattice(sp, state.wx, state.today + state.dayOffset);
      // interpolate timing at the point
      let s = 0;
      let ws = 0;
      const fi = Math.min(Math.max((lat - LATTICE.lat0) / LATTICE.dlat, 0), LATTICE.nlat - 1.0001);
      const fj = Math.min(Math.max((lon - LATTICE.lon0) / LATTICE.dlon, 0), LATTICE.nlon - 1.0001);
      const ii = Math.floor(fi);
      const jj = Math.floor(fj);
      const pts = [
        [ii, jj, (1 - (fi - ii)) * (1 - (fj - jj))],
        [ii, jj + 1, (1 - (fi - ii)) * (fj - jj)],
        [ii + 1, jj, (fi - ii) * (1 - (fj - jj))],
        [ii + 1, jj + 1, (fi - ii) * (fj - jj)],
      ];
      for (const [a, b, w] of pts) {
        s += tl.vals[a * LATTICE.nlon + b] * w;
        ws += w;
      }
      t = s / ws;
      const nearest = pts.reduce((m, p) => (p[2] > m[2] ? p : m));
      wf = weatherFactors(sp, state.wx.points[nearest[0] * LATTICE.nlon + nearest[1]], state.today + state.dayOffset);
    } else {
      t = seasonWeight(sp, new Date()) * 0.75;
    }
    const now = suit * t;
    return { sp, hab, ev, suit, t, wf, now, fineHost, score: state.mode === 'habitat' ? suit : now };
  }).sort((a, b) => b.score - a.score);
}

const pct = (x) => Math.round(x * 100);
const bar = (x, color) =>
  `<span class="bar"><span style="width:${Math.max(2, pct(Math.min(1, x)))}%;background:${color || rampCss(x)}"></span></span>`;

async function showSpot(lat, lon) {
  const g = state.grid;
  if (!g) return;
  const i = g.index(lat, lon);
  if (!g.inBelgium(i)) {
    toast('Outside Belgium — no habitat data here.');
    return;
  }
  const fineCls = state.fine ? await state.fine.classAt(lat, lon) : null;
  if (spotMarker) spotMarker.setLatLng([lat, lon]);
  else
    spotMarker = L.circleMarker([lat, lon], { radius: 9, color: '#111', weight: 2, fill: false, interactive: false }).addTo(
      map,
    );
  const c = g.cell(i);
  const ranks = rankAt(i, lat, lon, fineCls);
  const region = ['', 'Flanders', 'Wallonia', 'Brussels'][c.region];
  const wx = state.wx ? localWeather(state.wx, lat, lon, state.today + state.dayOffset) : null;
  const forest =
    c.tree < 0.05
      ? 'Open land'
      : `${pct(c.tree)}% trees` +
        (c.conifer == null ? '' : c.conifer > 0.6 ? ' · mostly conifers' : c.conifer < 0.25 ? ' · mostly broadleaf' : ' · mixed');
  const soil =
    c.ph != null
      ? `pH ${c.ph.toFixed(1)} · clay ${c.clay}% · sand ${c.sand}%`
      : '<span id="liveSoil" class="muted">loading from SoilGrids…</span>';
  const dist = state.me ? ` · ${distanceKm(state.me, [lat, lon]).toFixed(1)} km away` : '';
  const list = ranks
    .map(
      (r) => `
      <li class="rank" data-sp="${r.sp.id}">
        <span class="dot" style="background:${r.sp.color}"></span>
        <span class="rank-name">${esc(r.sp.names.en)}<small>${esc(r.sp.latin)}</small></span>
        ${bar(r.score)}
        <span class="rank-label">${label(r.score)}</span>
      </li>
      <li class="rank-detail" data-detail="${r.sp.id}" hidden>
        ${detailHtml(r)}
      </li>`,
    )
    .join('');
  const body = sheet.open(
    `
    <h2>${state.mode === 'habitat' ? 'Habitat at this spot' : 'Chances here · ' + esc($('#dayLabel').textContent)}</h2>
    <p class="muted">${lat.toFixed(5)}, ${lon.toFixed(5)} · ${region}${dist}</p>
    <div class="facts">
      ${fineCls ? `<div><b>Exact spot</b><span>${esc(FINE_CLASS_NAMES[fineCls])} <small class="muted">(12 m)</small></span></div>` : ''}
      <div><b>${fineCls ? 'Around (500 m)' : 'Vegetation'}</b><span>${forest}${c.grass > 0.2 ? ` · ${pct(c.grass)}% grassland` : ''}${
        c.edge > 0.3 ? ' · forest edges' : ''
      }</span></div>
      <div><b>Soil (topsoil)</b><span>${soil}</span></div>
      <div><b>Terrain</b><span>${c.elev} m${c.tpi < -6 ? ' · valley / hollow' : c.tpi > 8 ? ' · ridge / plateau' : ''}${
        c.slope > 6 ? ` · slope ${Math.round(c.slope)}°` : ''
      }</span></div>
      ${
        wx
          ? `<div><b>Weather</b><span>Rain 14 d: ${Math.round(wx.rain14)} mm · 30 d: ${Math.round(wx.rain30)} mm · soil ${
              wx.soilT7 != null ? wx.soilT7.toFixed(1) + ' °C' : '–'
            }${wx.soilM != null ? ` · moisture ${Math.round(wx.soilM * 100)}%` : ''}</span></div>`
          : ''
      }
    </div>
    <ol class="ranks">${list}</ol>
    <div class="actions">
      <button class="btn primary" id="spotAdd">${ICONS.plus} Add a find here</button>
      <a class="btn" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}">${ICONS.nav} Directions</a>
      <button class="btn" id="spotObs">${ICONS.list} Records nearby</button>
    </div>
    <div id="obsOut"></div>
    <p class="muted small">Tap a species for the reasoning behind its score.</p>
    ${regionNote(c.region)}
  `,
    { onClose: () => spotMarker && (map.removeLayer(spotMarker), (spotMarker = null)) },
  );
  body.querySelectorAll('.rank').forEach((li) =>
    li.addEventListener('click', () => {
      const d = body.querySelector(`[data-detail="${li.dataset.sp}"]`);
      d.hidden = !d.hidden;
    }),
  );
  body.querySelectorAll('[data-open-species]').forEach((b) =>
    b.addEventListener('click', () => showSpecies(SP[b.dataset.openSpecies])),
  );
  $('#spotAdd', body).addEventListener('click', () => openFindForm({ lat, lon, species: ranks[0].sp.id }));
  $('#spotObs', body).addEventListener('click', () => nearbyRecords(lat, lon, $('#obsOut', body)));
  if (c.ph == null) liveSoil(lat, lon);
}

function detailHtml(r) {
  const f = r.hab.factors;
  const rows = [];
  if (r.fineHost != null) rows.push(['Vegetation at this exact spot (12 m)', r.fineHost]);
  rows.push(
    [r.fineHost != null ? 'Host trees in the 500 m square' : 'Host vegetation', f.host],
    ['Soil pH', f.ph],
    ['Soil texture', f.texture],
    ['Topography', f.topo],
  );
  if (state.grid.hasGbif) rows.push(['Recorded nearby (GBIF)', r.ev]);
  rows.push(['Habitat overall', r.suit]);
  if (state.mode === 'now') {
    if (r.wf) {
      rows.push(['Season', seasonWeight(r.sp, state.wx.days[state.today + state.dayOffset] + 'T12:00:00Z')]);
      rows.push([`Rain ${r.sp.rain.from}–${r.sp.rain.to} days before (${Math.round(r.wf.rainMm ?? 0)} mm)`, r.wf.factors.rain]);
      rows.push(['Soil moisture', r.wf.factors.moisture]);
      rows.push([`Soil temperature (${r.wf.soilT != null ? r.wf.soilT.toFixed(1) + ' °C' : '–'})`, r.wf.factors.temperature]);
      if (r.wf.frostDays) rows.push([`Frost (${r.wf.frostDays} nights)`, r.wf.factors.frost]);
    }
    rows.push(['Timing overall', r.t]);
  }
  return `<table class="factors">${rows
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${bar(v, '#5b7f3a')}</td><td>${pct(v)}%</td></tr>`)
    .join('')}</table>
    <button class="link" data-open-species="${r.sp.id}">About ${esc(r.sp.names.en)} →</button>`;
}

function regionNote(region) {
  const r = REGION_RULES[region];
  return r ? `<details class="note"><summary>${ICONS.shield} Picking rules in ${r.name}</summary><p>${r.text}</p></details>` : '';
}

async function liveSoil(lat, lon) {
  const el = document.getElementById('liveSoil');
  try {
    const url = `https://rest.isric.org/soilgrids/v2.0/properties/query?lon=${lon.toFixed(5)}&lat=${lat.toFixed(
      5,
    )}&property=phh2o&property=clay&property=sand&depth=5-15cm&value=mean`;
    const d = await fetch(url).then((r) => r.json());
    const v = {};
    for (const l of d.properties.layers) v[l.name] = l.depths[0].values.mean / l.unit_measure.d_factor;
    if (el && v.phh2o != null)
      el.outerHTML = `pH ${v.phh2o.toFixed(1)} · clay ${Math.round(v.clay)}% · sand ${Math.round(v.sand)}% <small class="muted">(live SoilGrids)</small>`;
  } catch {
    if (el) el.textContent = 'unavailable';
  }
}

async function nearbyRecords(lat, lon, out) {
  out.innerHTML = '<p class="muted">Asking GBIF for records within 3 km…</p>';
  try {
    const rows = await Promise.all(
      SPECIES.map(async (sp) => {
        const key = await taxonKey(sp);
        if (!key) return [sp, null];
        const u = `https://api.gbif.org/v1/occurrence/search?taxonKey=${key}&geoDistance=${lat.toFixed(4)},${lon.toFixed(
          4,
        )},3km&limit=0`;
        const d = await fetch(u).then((r) => r.json());
        return [sp, d.count];
      }),
    );
    rows.sort((a, b) => (b[1] ?? -1) - (a[1] ?? -1));
    out.innerHTML = `<table class="factors">${rows
      .map(([sp, n]) => `<tr><td>${esc(sp.names.en)}</td><td>${n == null ? '–' : n}</td></tr>`)
      .join('')}</table><p class="muted small">Public observations (mostly waarnemingen.be / observations.be) within 3 km, all years.</p>`;
  } catch {
    out.innerHTML = '<p class="muted">GBIF is unreachable right now.</p>';
  }
}

// ------------------------------------------------------------------ top spots
/** Move a top spot from its 500 m cell centre to the cell's best 12 m pixel for the species. */
async function snapToFine(q, sp) {
  const g = state.grid;
  if (!state.fine) return;
  const r = Math.floor(q.i / g.cols);
  const c = q.i % g.cols;
  const [X0, Y0] = fineXY(g.lat1 - r * g.dlat, g.lon0 + c * g.dlon);
  const [X1, Y1] = fineXY(g.lat1 - (r + 1) * g.dlat, g.lon0 + (c + 1) * g.dlon);
  const host = fineHostWeights(sp);
  const [cx, cy] = [(X0 + X1) / 2, (Y0 + Y1) / 2];
  let best = null;
  const tiles = new Map();
  for (let Y = Math.floor(Y0); Y < Y1; Y++) {
    for (let X = Math.floor(X0); X < X1; X++) {
      const key = Math.floor(X / 256) + '/' + Math.floor(Y / 256);
      if (!tiles.has(key)) tiles.set(key, await state.fine.tile(Math.floor(X / 256), Math.floor(Y / 256)));
      const t = tiles.get(key);
      if (!t) continue;
      const cls = t[(Y % 256) * 256 + (X % 256)];
      const h = host[cls];
      if (!h) continue;
      const d = (X - cx) ** 2 + (Y - cy) ** 2;
      if (!best || h > best.h || (h === best.h && d < best.d)) best = { h, d, X, Y, cls };
    }
  }
  if (best) {
    q.p = fineLatLon(best.X + 0.5, best.Y + 0.5);
    q.cls = best.cls;
  }
}

async function showTopSpots() {
  const g = state.grid;
  if (!g || !state.scores) return;
  const b = map.getBounds();
  const S = state.scores;
  const cand = [];
  for (let i = 0; i < g.n; i++) {
    if (!g.region[i] || S[i] <= 0.01) continue;
    const [lat, lon] = g.center(i);
    if (!b.contains([lat, lon])) continue;
    cand.push(i);
  }
  cand.sort((a, b2) => S[b2] - S[a]);
  const picked = [];
  const minKm = Math.max(1, (b.getNorthEast().lat - b.getSouthWest().lat) * 111 * 0.08);
  for (const i of cand) {
    const p = g.center(i);
    if (picked.some((q) => distanceKm(q.p, p) < minKm)) continue;
    picked.push({ i, p, s: S[i] });
    if (picked.length >= 10) break;
  }
  if (!picked.length) {
    sheet.open(`<h2>Top spots in view</h2><p>No promising cells in the current view${
      state.mode === 'now' ? ' for the selected day. Try the "Habitat" mode or another species.' : '.'
    }</p>`);
    return;
  }
  const what = state.species === 'all' ? 'all species' : SP[state.species].names.en;
  await Promise.all(picked.map((q) => snapToFine(q, state.argmax ? SPECIES[state.argmax[q.i]] : SP[state.species])));
  const body = sheet.open(
    `<h2>Top spots in view · ${esc(what)}</h2>
     <p class="muted">${state.mode === 'now' ? esc($('#dayLabel').textContent) + ' · ' : ''}best ~500 m areas in the visible map, each pinned to its most suitable 12 m spot. Zoom in to search more locally.</p>
     <ol class="spots">${picked
       .map((q, n) => {
         const c = g.cell(q.i);
         const sp = state.argmax ? SPECIES[state.argmax[q.i]] : SP[state.species];
         const d = state.me ? `${distanceKm(state.me, q.p).toFixed(1)} km` : '';
         const veg = q.cls
           ? FINE_CLASS_NAMES[q.cls]
           : c.tree < 0.05 ? 'open land' : c.conifer == null ? 'woodland' : c.conifer > 0.6 ? 'conifer wood' : c.conifer < 0.25 ? 'broadleaf wood' : 'mixed wood';
         return `<li data-n="${n}"><span class="num">${n + 1}</span><span class="spot-main"><b>${label(q.s)}</b> ${
           state.species === 'all' ? '· ' + esc(sp.names.en) : ''
         }<small>${veg}${c.ph != null ? ' · pH ' + c.ph.toFixed(1) : ''} · ${c.elev} m</small></span>${bar(
           Math.pow(q.s, 0.85),
         )}<span class="muted small">${d}</span></li>`;
       })
       .join('')}</ol>`,
  );
  body.querySelectorAll('.spots li').forEach((li) =>
    li.addEventListener('click', () => {
      const [lat, lon] = picked[+li.dataset.n].p;
      map.flyTo([lat, lon], Math.max(map.getZoom(), 15));
      setTimeout(() => showSpot(lat, lon), 600);
    }),
  );
}

// ------------------------------------------------------------------ finds
function findIcon(f) {
  const color = SP[f.species]?.color || '#555';
  return L.divIcon({
    className: 'find-icon',
    html: `<span style="color:${color}">${ICONS.mushroom}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 26],
  });
}

function renderFinds() {
  findsLayer.clearLayers();
  for (const f of state.finds) {
    L.marker([f.lat, f.lon], { icon: findIcon(f), title: SP[f.species]?.names.en || f.otherName || 'Find' })
      .on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        showFind(f);
      })
      .addTo(findsLayer);
  }
}

function findName(f) {
  return SP[f.species]?.names.en || f.otherName || 'Unknown mushroom';
}

function showFind(f) {
  const photoUrl = f.photo ? URL.createObjectURL(f.photo) : null;
  const body = sheet.open(
    `<h2><span class="dot" style="background:${SP[f.species]?.color || '#555'}"></span> ${esc(findName(f))}</h2>
     <p class="muted">${esc(fmtDate(f.date))} · ${f.lat.toFixed(5)}, ${f.lon.toFixed(5)}${
       f.quantity ? ' · ' + esc(f.quantity) : ''
     }</p>
     ${photoUrl ? `<img class="photo" src="${photoUrl}" alt="Photo of the find">` : ''}
     ${f.comment ? `<p class="comment">${esc(f.comment).replace(/\n/g, '<br>')}</p>` : '<p class="muted">No comment.</p>'}
     <div class="actions">
       <button class="btn" id="fEdit">${ICONS.edit} Edit</button>
       <a class="btn" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${f.lat},${f.lon}">${ICONS.nav} Directions</a>
       <button class="btn danger" id="fDel">${ICONS.trash} Delete</button>
     </div>`,
    { onClose: () => photoUrl && URL.revokeObjectURL(photoUrl) },
  );
  $('#fEdit', body).addEventListener('click', () => openFindForm(f));
  $('#fDel', body).addEventListener('click', async () => {
    if (!confirm('Delete this find?')) return;
    await deleteFind(f.id);
    await refreshFinds();
    sheet.close();
    toast('Find deleted');
  });
}

async function refreshFinds() {
  state.finds = await listFinds();
  renderFinds();
  recompute();
}

function startPlacing() {
  sheet.close();
  state.placing = true;
  document.body.classList.add('placing');
}
function stopPlacing() {
  state.placing = false;
  document.body.classList.remove('placing');
}

function openFindForm(f) {
  const isEdit = !!f.id;
  const today = new Date().toISOString().slice(0, 10);
  const sel = f.species || (state.species !== 'all' ? state.species : SPECIES[0].id);
  const body = sheet.open(
    `<h2>${isEdit ? 'Edit find' : 'New find'}</h2>
     <form id="findForm" class="form">
       <label>Species
         <select name="species">
           ${SPECIES.map((s) => `<option value="${s.id}" ${s.id === sel ? 'selected' : ''}>${esc(s.names.en)} — ${esc(s.latin)}</option>`).join('')}
           <option value="other" ${sel === 'other' ? 'selected' : ''}>Other species…</option>
         </select>
       </label>
       <label class="other" ${sel === 'other' ? '' : 'hidden'}>Name
         <input name="otherName" maxlength="120" value="${esc(f.otherName || '')}" placeholder="e.g. Amethyst deceiver">
       </label>
       <div class="row">
         <label>Date <input type="date" name="date" value="${esc(f.date || today)}" max="${today}"></label>
         <label>Quantity <input name="quantity" maxlength="40" value="${esc(f.quantity || '')}" placeholder="e.g. 12, ~500 g"></label>
       </div>
       <label>Comment
         <textarea name="comment" rows="4" maxlength="4000" placeholder="Habitat, host tree, condition, access…">${esc(f.comment || '')}</textarea>
       </label>
       <label>Photo <input type="file" name="photo" accept="image/*" capture="environment"></label>
       ${f.photo ? '<label class="inline"><input type="checkbox" name="removePhoto"> Remove existing photo</label>' : ''}
       <p class="muted small">${f.lat.toFixed(5)}, ${f.lon.toFixed(5)} · stored only on this device.</p>
       <div class="actions">
         <button class="btn primary" type="submit">Save</button>
         <button class="btn" type="button" id="fCancel">Cancel</button>
       </div>
     </form>`,
    { tall: true },
  );
  const form = $('#findForm', body);
  form.species.addEventListener('change', () => ($('.other', form).hidden = form.species.value !== 'other'));
  $('#fCancel', body).addEventListener('click', () => sheet.close());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    let photo = f.photo || null;
    if (form.removePhoto?.checked) photo = null;
    const file = form.photo.files[0];
    if (file) {
      try {
        photo = await compressPhoto(file);
      } catch {
        photo = file;
      }
    }
    const rec = await saveFind({
      ...f,
      species: form.species.value,
      otherName: form.species.value === 'other' ? form.otherName.value.trim() : '',
      date: form.date.value || today,
      quantity: form.quantity.value.trim(),
      comment: form.comment.value.trim(),
      photo,
    });
    await refreshFinds();
    toast(isEdit ? 'Find updated' : 'Find saved');
    showFind(rec);
  });
}

function showFindsList() {
  const body = sheet.open(
    `<h2>My finds (${state.finds.length})</h2>
     ${
       state.finds.length
         ? `<ul class="finds">${state.finds
             .map(
               (f) => `<li data-id="${f.id}"><span class="dot" style="background:${SP[f.species]?.color || '#555'}"></span>
               <span><b>${esc(findName(f))}</b><small>${esc(fmtDate(f.date))}${f.comment ? ' · ' + esc(f.comment.slice(0, 60)) : ''}</small></span></li>`,
             )
             .join('')}</ul>`
         : '<p class="muted">No finds yet. Use the + button to record one — at your GPS position or anywhere on the map.</p>'
     }
     <div class="actions">
       <button class="btn" id="exp">${ICONS.download} Export</button>
       <button class="btn" id="expP">${ICONS.download} Export with photos</button>
       <label class="btn">${ICONS.upload} Import<input type="file" id="imp" accept=".geojson,.json,application/geo+json,application/json" hidden></label>
     </div>
     <p class="muted small">Finds are saved on this device only. Export regularly (GeoJSON, opens in QGIS, Google My Maps, etc.) to back up or move them to another phone.</p>`,
    { tall: true },
  );
  body.querySelectorAll('.finds li').forEach((li) =>
    li.addEventListener('click', () => {
      const f = state.finds.find((x) => x.id === li.dataset.id);
      map.flyTo([f.lat, f.lon], Math.max(map.getZoom(), 15));
      showFind(f);
    }),
  );
  const doExport = async (photos) => {
    const gj = await exportGeoJSON(state.finds, { photos, speciesById: SP });
    try {
      await saveTextFile(`wechmap-finds-${new Date().toISOString().slice(0, 10)}.geojson`, JSON.stringify(gj, null, 1));
    } catch (err) {
      if (!/cancel/i.test(String(err?.message))) toast('Export failed: ' + (err?.message || err));
    }
  };
  $('#exp', body).addEventListener('click', () => doExport(false));
  $('#expP', body).addEventListener('click', () => doExport(true));
  $('#imp', body).addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const n = await importGeoJSON(JSON.parse(await file.text()), SPECIES);
      await refreshFinds();
      toast(`Imported ${n} finds`);
      showFindsList();
    } catch (err) {
      toast('Import failed: ' + err.message);
    }
  });
}

// ------------------------------------------------------------------ menu & info
function showMenu() {
  const ov = state.overlays;
  const body = sheet.open(
    `<h2>Menu</h2>
     <div class="menu">
       <button class="btn block" id="mFinds">${ICONS.list} My finds (${state.finds.length})</button>
       <button class="btn block" id="mGuide">${ICONS.book} Species guide & calendar</button>
       <button class="btn block" id="mSafety">${ICONS.shield} Safety & picking rules</button>
       <button class="btn block" id="mAbout">${ICONS.info} How it works & data sources</button>
       <button class="btn block" id="mWx">${ICONS.refresh} Refresh weather</button>
     </div>
     <h3>${ICONS.layers} Map</h3>
     <div class="seg wide" id="baseSeg">${Object.keys(BASES)
       .map((k) => `<button data-base="${k}" class="${k === state.base ? 'active' : ''}">${k}</button>`)
       .join('')}</div>
     <label class="toggle"><input type="checkbox" data-ov="finds" ${ov.finds ? 'checked' : ''}> My finds</label>
     <label class="toggle"><input type="checkbox" data-ov="gbif" ${ov.gbif ? 'checked' : ''}> Public observations of the selected species (GBIF)</label>
     <label class="toggle"><input type="checkbox" data-ov="soil" ${ov.soil ? 'checked' : ''}> Soil pH (SoilGrids)</label>
     <label class="toggle"><input type="checkbox" data-ov="landcover" ${ov.landcover ? 'checked' : ''}> Land cover (ESA WorldCover)</label>
     <label class="toggle"><input type="range" id="opacity" min="0.2" max="1" step="0.05" value="${scoreLayer?.options.opacity ?? 0.8}"> Heat-map opacity</label>`,
    { tall: true },
  );
  $('#mFinds', body).addEventListener('click', showFindsList);
  $('#mGuide', body).addEventListener('click', showSpeciesGuide);
  $('#mSafety', body).addEventListener('click', showSafety);
  $('#mAbout', body).addEventListener('click', showAbout);
  $('#mWx', body).addEventListener('click', async () => {
    toast('Refreshing weather…');
    await loadWeather(true);
    toast(state.wx && !state.wx.stale ? 'Weather updated' : 'Weather unavailable');
  });
  body.querySelectorAll('[data-base]').forEach((b) =>
    b.addEventListener('click', () => {
      map.removeLayer(BASES[state.base]);
      state.base = b.dataset.base;
      BASES[state.base].addTo(map);
      body.querySelectorAll('[data-base]').forEach((x) => x.classList.toggle('active', x === b));
      savePrefs();
    }),
  );
  body.querySelectorAll('[data-ov]').forEach((cb) =>
    cb.addEventListener('change', () => {
      state.overlays[cb.dataset.ov] = cb.checked;
      if (cb.dataset.ov === 'gbif' && cb.checked && state.species === 'all')
        toast('Pick a species to see its public observations');
      applyOverlays();
      savePrefs();
    }),
  );
  $('#opacity', body).addEventListener('input', (e) => scoreLayer.setOpacity(+e.target.value));
}

function seasonBars(sp) {
  const m = 'JFMAMJJASOND';
  const now = new Date().getMonth();
  return `<div class="season">${sp.months
    .map(
      (w, i) =>
        `<span class="${i === now ? 'now' : ''}" title="${w}"><i style="height:${Math.max(4, w * 100)}%;background:${sp.color}"></i><em>${m[i]}</em></span>`,
    )
    .join('')}</div>`;
}

function showSpeciesGuide() {
  const rows = SPECIES.map((sp) => ({ sp, t: nationalTiming(sp) })).sort((a, b) => b.t - a.t);
  const body = sheet.open(
    `<h2>Species guide</h2>
     <p class="muted">Sorted by how favourable conditions are across Belgium ${state.wx ? 'today (season + weather)' : 'this month'}.</p>
     <ul class="guide">${rows
       .map(
         ({ sp, t }) => `<li data-sp="${sp.id}">
          <span class="dot" style="background:${sp.color}"></span>
          <span class="g-name"><b>${esc(sp.names.en)}</b><small><i>${esc(sp.latin)}</i> · ${esc(sp.names.fr)} · ${esc(sp.names.nl)}</small></span>
          ${seasonBars(sp)}
          <span class="g-now ${t >= 0.45 ? 'hot' : t >= 0.2 ? 'warm' : ''}">${t >= 0.45 ? 'Now!' : t >= 0.2 ? 'Possible' : 'Off'}</span>
        </li>`,
       )
       .join('')}</ul>`,
    { tall: true },
  );
  body.querySelectorAll('.guide li').forEach((li) => li.addEventListener('click', () => showSpecies(SP[li.dataset.sp])));
}

function showSpecies(sp) {
  const gb = state.grid?.meta?.gbif?.[sp.id];
  const risk = { deadly: 'Deadly', toxic: 'Toxic', caution: 'Caution', inedible: 'Inedible', edible: 'Edible' };
  const body = sheet.open(
    `<h2><span class="dot" style="background:${sp.color}"></span> ${esc(sp.names.en)}</h2>
     <p class="muted"><i>${esc(sp.latin)}</i> · FR: ${esc(sp.names.fr)} · NL: ${esc(sp.names.nl)}</p>
     ${seasonBars(sp)}
     <h3>Habitat</h3><p>${esc(sp.habitat)}</p>
     <h3>Tips</h3><p>${esc(sp.tips)}</p>
     <h3>Ideal conditions used by the model</h3>
     <ul class="params">
       ${sp.ph ? `<li>Soil pH ${sp.ph[1]}–${sp.ph[2]} (tolerated ${sp.ph[0]}–${sp.ph[3]})</li>` : '<li>Grows on wood — soil pH not used</li>'}
       <li>Soil temperature ${sp.soilTemp[1]}–${sp.soilTemp[2]} °C over the past week</li>
       <li>≈${sp.rain.optimum} mm of rain ${sp.rain.from}–${sp.rain.to} days before</li>
       <li>Frost tolerance: ${sp.frostTolerance >= 0.7 ? 'high' : sp.frostTolerance >= 0.35 ? 'moderate' : 'low'}</li>
     </ul>
     <h3>${ICONS.shield} Dangerous look-alikes</h3>
     <ul class="lookalikes">${sp.lookalikes
       .map((l) => `<li><span class="risk ${l.risk}">${risk[l.risk] || l.risk}</span> <b>${esc(l.name)}</b><br>${esc(l.note)}</li>`)
       .join('')}</ul>
     ${gb ? `<p class="muted small">${gb.records.toLocaleString('en-GB')} georeferenced Belgian records on GBIF used in the model.</p>` : ''}
     <div class="actions">
       <button class="btn primary" id="showOnMap">Show on map</button>
       <a class="btn" target="_blank" rel="noopener" href="https://www.gbif.org/species/search?q=${encodeURIComponent(sp.latin)}">GBIF</a>
       <a class="btn" target="_blank" rel="noopener" href="https://waarnemingen.be/search/?q=${encodeURIComponent(sp.latin)}">Waarnemingen.be</a>
     </div>`,
    { tall: true },
  );
  $('#showOnMap', body).addEventListener('click', () => {
    selectSpecies(sp.id);
    sheet.close();
  });
}

function showSafety() {
  sheet.open(
    `<h2>${ICONS.shield} Safety & picking rules</h2>
     ${SAFETY}
     ${Object.values(REGION_RULES)
       .map((r) => `<h3>${r.name}</h3><p>${r.text}</p>`)
       .join('')}`,
    { tall: true },
  );
}

function showAbout() {
  const m = state.grid?.meta || {};
  const src = Object.values(m.sources || {})
    .map((s) => `<li>${esc(s)}</li>`)
    .join('');
  sheet.open(
    `<h2>How it works</h2>
     <p>For every ~500 m cell of Belgium and each species the app computes:</p>
     <ol>
       <li><b>Habitat</b> — host trees (broadleaf / conifer share from satellite), grassland and forest edges,
       topsoil pH and texture, terrain (valleys / slopes). This is blended with the density of public
       observations of the species${state.grid?.hasGbif ? '' : ' (not available in this build)'} and boosted around your own finds.</li>
       <li><b>Timing</b> — the fruiting season plus live weather from Open-Meteo: rain in the species'
       lag window (typically 1–3 weeks before), current soil moisture, mean soil temperature of the last
       7 days and recent frost. Use the day slider to look up to a week ahead with the forecast.</li>
     </ol>
     <p><b>Now</b> = habitat × timing. <b>Habitat</b> mode shows where a species can grow at any time of year.</p>
     <p>The colour scale is relative: it is a guide to where to start looking, not a guarantee. Weather
     is interpolated from a ~30 km lattice, so local microclimate (north slopes, wet hollows) matters.</p>
     <h3>Data sources</h3>
     <ul class="small">${src}
       <li>Weather & soil moisture/temperature: Open-Meteo.com (CC BY 4.0), live</li>
       <li>Base maps: © OpenStreetMap contributors, OpenTopoMap, Esri</li>
     </ul>
     <p class="muted small">Habitat grid built ${esc(m.built || '?')}${m.enriched ? ', observations & soil updated ' + esc(m.enriched.slice(0, 10)) : ''}.</p>`,
    { tall: true },
  );
}

// ------------------------------------------------------------------ PWA
onBackButton(() => {
  if (state.placing) {
    stopPlacing();
    return true;
  }
  if (sheet.isOpen) {
    sheet.close();
    return true;
  }
  return false;
});

// The Android app ships its files inside the APK, so the service worker is only for the web version.
if ('serviceWorker' in navigator && import.meta.env.PROD && !isNative) {
  window.addEventListener('load', () => navigator.serviceWorker.register(`${BASE}sw.js`).catch(() => {}));
}

boot();
