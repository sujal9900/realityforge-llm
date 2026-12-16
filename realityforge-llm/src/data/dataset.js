// dataset.js — stores labelled surface crops on the phone and exports them as a ZIP.
//
// Storage: IndexedDB, the browser's built-in database. Unlike normal variables it survives
// page reloads, so you can collect over several sessions and rooms before exporting.
import { zipSync, strToU8 } from 'fflate';

// The material classes. 'other' = surfaces that fit none of these (helps the model say "unknown").
export const LABELS = ['wood', 'fabric', 'tile_stone', 'metal', 'plastic', 'glass', 'other'];

const DB_NAME = 'realityforge';
const STORE = 'samples';

// Open (or create) the database. Returns a Promise<IDBDatabase>.
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {                 // runs only the first time
      req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Small helper: run one operation on the store and wait for it.
async function withStore(mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(result.result ?? result);
    tx.onerror = () => reject(tx.error);
  });
}

// sample = { label, room, blob (JPEG), meta: {...} }
export function addSample(sample) {
  return withStore('readwrite', s => s.add({ ...sample, time: new Date().toISOString() }));
}

export function getAllSamples() {
  return withStore('readonly', s => s.getAll());
}

export function clearSamples() {
  return withStore('readwrite', s => s.clear());
}

// Returns { wood: 12, fabric: 3, ... }
export async function countByLabel() {
  const counts = Object.fromEntries(LABELS.map(l => [l, 0]));
  for (const s of await getAllSamples()) counts[s.label] = (counts[s.label] || 0) + 1;
  return counts;
}

// Builds a ZIP:  images/<label>/<id>.jpg  +  metadata.csv  and starts a download.
export async function exportZip() {
  const samples = await getAllSamples();
  if (samples.length === 0) throw new Error('No samples yet.');

  const files = {};
  // source = 'manual' (you chose the label) or 'llm' (the LLM chose it: check these by eye!)
  const rows = ['id,file,label,room,time,orientation,distance_m,crop_px,image_w,image_h,source,llm_confidence'];
  for (const s of samples) {
    const path = `images/${s.label}/${String(s.id).padStart(5, '0')}.jpg`;
    files[path] = new Uint8Array(await s.blob.arrayBuffer());
    const m = s.meta || {};
    rows.push([s.id, path, s.label, csv(s.room), s.time, m.orientation, m.distance?.toFixed(3),
               m.cropPx, m.imageWidth, m.imageHeight, m.source || 'manual', m.llmConfidence ?? ''].join(','));
  }
  files['metadata.csv'] = strToU8(rows.join('\n'));

  // level 0 = store without compressing: JPEGs are already compressed.
  const zip = zipSync(files, { level: 0 });
  const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `realityforge_dataset_${new Date().toISOString().slice(0, 10)}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return samples.length;
}

// Quote text for CSV if it contains commas or quotes.
function csv(text = '') {
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
