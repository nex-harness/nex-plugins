// Soft delete: files/folders are moved under the hidden `.trash/` directory
// (ignored by listTree/scanFiles, so it neither shows up in the vault nor syncs).

import { basename, fs, joinPath, kv, sanitizeFileName } from './fs.js';
import { timestampSlug } from './dom.js';

export const TRASH_DIR = '.trash';
const TRASH_KEY = 'notes.trash.v1';

let cache = null;

function normalize(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e) => e && typeof e === 'object' && e.trashPath && e.originalPath)
    .map((e) => ({
      id: String(e.id || e.trashPath),
      trashPath: String(e.trashPath),
      originalPath: String(e.originalPath),
      name: String(e.name || basename(e.originalPath)),
      kind: String(e.kind || 'file'),
      deletedAt: Number(e.deletedAt) || 0,
    }));
}

export async function loadTrash() {
  let raw = null;
  try {
    raw = await kv.get(TRASH_KEY);
  } catch (err) {
    console.warn('[notes] failed to load trash ledger', err);
  }
  cache = normalize(raw);
  return cache;
}

export function listTrash() {
  return cache || [];
}

async function persist() {
  try {
    await kv.set(TRASH_KEY, cache || []);
  } catch (err) {
    console.warn('[notes] failed to persist trash ledger', err);
  }
}

export async function moveToTrash(scopePath, kind = 'file') {
  const stamp = timestampSlug();
  const safeName = sanitizeFileName(basename(scopePath)) || 'item';
  let trashPath = joinPath(TRASH_DIR, `${stamp}-${safeName}`);
  let n = 2;
  const existing = new Set((cache || []).map((e) => e.trashPath));
  while (existing.has(trashPath)) {
    trashPath = joinPath(TRASH_DIR, `${stamp}-${n}-${safeName}`);
    n += 1;
  }
  await fs.rename(scopePath, trashPath);
  const entry = {
    id: `trash_${stamp}_${Math.random().toString(36).slice(2, 8)}`,
    trashPath,
    originalPath: scopePath,
    name: basename(scopePath),
    kind,
    deletedAt: Date.now(),
  };
  if (!cache) await loadTrash();
  cache.unshift(entry);
  await persist();
  return entry;
}

export async function restoreTrashEntry(id) {
  if (!cache) await loadTrash();
  const entry = cache.find((e) => e.id === id);
  if (!entry) throw new Error('回收站条目不存在');
  let target = entry.originalPath;
  try {
    const files = await fs.scanFiles();
    const taken = new Set((files || []).map((f) => f.path.toLowerCase()));
    if (taken.has(target.toLowerCase())) {
      const dir = target.includes('/') ? target.slice(0, target.lastIndexOf('/')) : '';
      const name = basename(target);
      const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
      const stem = ext ? name.slice(0, -ext.length) : name;
      let n = 2;
      let candidate = joinPath(dir, `${stem} (restored)${ext}`);
      while (taken.has(candidate.toLowerCase())) {
        candidate = joinPath(dir, `${stem} (restored ${n})${ext}`);
        n += 1;
      }
      target = candidate;
    }
  } catch (_) {
    /* fall back to the original path */
  }
  await fs.rename(entry.trashPath, target);
  cache = cache.filter((e) => e.id !== id);
  await persist();
  return { path: target };
}

export async function purgeTrashEntry(id) {
  if (!cache) await loadTrash();
  const entry = cache.find((e) => e.id === id);
  if (!entry) return;
  try {
    await fs.remove(entry.trashPath);
  } catch (err) {
    console.warn('[notes] failed to purge trash entry', err);
  }
  cache = cache.filter((e) => e.id !== id);
  await persist();
}

export async function emptyTrash() {
  if (!cache) await loadTrash();
  const entries = cache.slice();
  for (const entry of entries) {
    try {
      await fs.remove(entry.trashPath);
    } catch (err) {
      console.warn('[notes] failed to purge trash entry', err);
    }
  }
  cache = [];
  await persist();
}
