// Personal finds log, stored on the device in IndexedDB (works offline).
// A find: { id, lat, lon, species, otherName, date, comment, quantity, photo (Blob|null), created, updated }

const DB_NAME = 'wechmap';
const STORE = 'finds';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const out = fn(store);
    t.oncomplete = () => resolve(out?.result ?? out);
    t.onerror = () => reject(t.error);
  });
}

export const newId = () =>
  (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export async function listFinds() {
  const all = await tx('readonly', (s) => s.getAll());
  return all.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.created - a.created);
}

export async function saveFind(f) {
  const now = Date.now();
  const rec = { ...f, id: f.id || newId(), created: f.created || now, updated: now };
  await tx('readwrite', (s) => s.put(rec));
  return rec;
}

export async function deleteFind(id) {
  await tx('readwrite', (s) => s.delete(id));
}

/** Downscale a photo to max 1280 px JPEG to keep storage small. */
export async function compressPhoto(file, max = 1280) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
}

const blobToDataUrl = (blob) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });

/** Export all finds as a GeoJSON FeatureCollection (photos optional, as data URLs). */
export async function exportGeoJSON(finds, { photos = false, speciesById = {} } = {}) {
  const features = [];
  for (const f of finds) {
    const { lat, lon, photo, ...props } = f;
    if (speciesById[f.species]) props.speciesLatin = speciesById[f.species].latin;
    if (photos && photo) props.photo = await blobToDataUrl(photo);
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: props });
  }
  return { type: 'FeatureCollection', name: 'WeChMap finds', exported: new Date().toISOString(), features };
}

/** Import finds from GeoJSON (our export, or any Point features with a name/comment). */
export async function importGeoJSON(json, speciesList) {
  const byLatin = Object.fromEntries(speciesList.map((s) => [s.latin.toLowerCase(), s.id]));
  const ids = new Set(speciesList.map((s) => s.id));
  let n = 0;
  for (const feat of json.features || []) {
    if (feat?.geometry?.type !== 'Point') continue;
    const [lon, lat] = feat.geometry.coordinates;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const p = feat.properties || {};
    let species = ids.has(p.species) ? p.species : byLatin[(p.speciesLatin || p.species || '').toLowerCase()];
    let photo = null;
    if (typeof p.photo === 'string' && p.photo.startsWith('data:')) photo = await (await fetch(p.photo)).blob();
    await saveFind({
      id: p.id,
      lat,
      lon,
      species: species || 'other',
      otherName: species ? '' : p.otherName || p.species || p.name || '',
      date: p.date || new Date().toISOString().slice(0, 10),
      comment: p.comment || p.description || '',
      quantity: p.quantity || '',
      photo,
      created: p.created,
    });
    n++;
  }
  return n;
}
