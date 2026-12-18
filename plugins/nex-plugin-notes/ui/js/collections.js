// Favorites + recently opened notes (stored in host KV).

import { kv } from './fs.js';

const RECENT_KEY = 'notes.recent.v1';
const FAVORITES_KEY = 'notes.favorites.v1';

let recentPaths = [];
let favoritePaths = [];
let saveTimer = null;

export async function loadCollections() {
  try {
    const r = await kv.get(RECENT_KEY);
    if (Array.isArray(r)) recentPaths = r.map(String).filter(Boolean).slice(0, 30);
  } catch (_) { /* ignore */ }
  try {
    const f = await kv.get(FAVORITES_KEY);
    if (Array.isArray(f)) favoritePaths = f.map(String).filter(Boolean).slice(0, 100);
  } catch (_) { /* ignore */ }
}

function persist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void kv.set(RECENT_KEY, recentPaths).catch(() => {});
    void kv.set(FAVORITES_KEY, favoritePaths).catch(() => {});
  }, 300);
}

export function getRecentPaths() {
  return recentPaths.slice();
}

export function getFavoritePaths() {
  return favoritePaths.slice();
}

export function isFavorite(path) {
  return !!path && favoritePaths.includes(path);
}

export function touchRecent(path) {
  if (!path) return;
  recentPaths = [path, ...recentPaths.filter((p) => p !== path)].slice(0, 20);
  persist();
}

export async function toggleFavorite(path) {
  if (!path) return false;
  if (favoritePaths.includes(path)) {
    favoritePaths = favoritePaths.filter((p) => p !== path);
  } else {
    favoritePaths = [path, ...favoritePaths].slice(0, 100);
  }
  persist();
  return favoritePaths.includes(path);
}

/** Drop deleted paths (exact match, or prefix match for folders). */
export function forgetPath(scopePath, isDir) {
  const hit = (p) => p === scopePath || (isDir && p.startsWith(scopePath + '/'));
  recentPaths = recentPaths.filter((p) => !hit(p));
  favoritePaths = favoritePaths.filter((p) => !hit(p));
  persist();
}
