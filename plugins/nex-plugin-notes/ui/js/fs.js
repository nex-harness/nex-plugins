// Scope-scoped filesystem + KV access. All paths are relative to the plugin
// fs scope ("notes" -> <Nex data dir>/plugin_data/notes).

import { rpc } from './rpc.js';

export const SCOPE = 'notes';

export const fs = {
  listTree: () => rpc('fs.listTree', { scope: SCOPE }),
  scanFiles: () => rpc('fs.scanFiles', { scope: SCOPE }),
  read: (path) => rpc('fs.readFile', { scope: SCOPE, path }),
  write: (path, content) => rpc('fs.writeFile', { scope: SCOPE, path, content }),
  createFolder: (path) => rpc('fs.createFolder', { scope: SCOPE, path }),
  remove: (path) => rpc('fs.deletePath', { scope: SCOPE, path }),
  rename: (oldPath, newPath) =>
    rpc('fs.renamePath', { scope: SCOPE, old_path: oldPath, new_path: newPath }),
  search: (query) => rpc('fs.search', { scope: SCOPE, query }),
};

export const kv = {
  async get(key) {
    const res = await rpc('kv.get', { key });
    return res && res.found ? res.value : null;
  },
  set: (key, value) => rpc('kv.set', { key, value }),
  remove: (key) => rpc('kv.delete', { key }),
};

export function listSyncProviders() {
  return rpc('capabilities.list', { capability: 'sync.provider' }).catch(() => []);
}

export function invokeSyncProvider(pluginId, payload) {
  return rpc('capabilities.invoke', { plugin_id: pluginId, action: 'sync', payload });
}

export function insertToChat(text) {
  return rpc('chat.insert', { text });
}

// --- Path helpers (always POSIX-style, scope relative) -------------------

export function normalizePath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/');
}

export function joinPath(...parts) {
  return normalizePath(parts.filter((p) => p !== null && p !== undefined && p !== '').join('/'));
}

export function dirname(p) {
  const norm = normalizePath(p);
  const idx = norm.lastIndexOf('/');
  return idx < 0 ? '' : norm.slice(0, idx);
}

export function basename(p) {
  const norm = normalizePath(p);
  const idx = norm.lastIndexOf('/');
  return idx < 0 ? norm : norm.slice(idx + 1);
}

export function stripMd(name) {
  return String(name || '').replace(/\.md$/i, '');
}

export function isMarkdown(p) {
  return /\.md$/i.test(String(p || ''));
}

export function relativeTo(prefix, path) {
  const norm = normalizePath(path);
  const pre = normalizePath(prefix);
  if (!pre) return norm;
  if (norm === pre) return '';
  if (!norm.startsWith(pre + '/')) return null;
  return norm.slice(pre.length + 1);
}

export function sanitizeFileName(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120);
}

export function slugify(name) {
  return sanitizeFileName(name).replace(/\s+/g, '-').toLowerCase();
}

export function uniqueName(existing, desired, ext = '') {
  const base = sanitizeFileName(desired) || 'untitled';
  const taken = new Set(existing.map((p) => p.toLowerCase()));
  let candidate = base + ext;
  let n = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${base} ${n}${ext}`;
    n += 1;
  }
  return candidate;
}
