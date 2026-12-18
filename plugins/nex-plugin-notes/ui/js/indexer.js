// Incremental per-vault index: hashes, wikilinks, tags, headings, aliases.
// Avoids re-reading the whole vault on every save (the old backlinks approach).

import { basename, dirname, fs, isMarkdown, joinPath, kv, normalizePath, stripMd } from './fs.js';
import { parseNote, parseWikilinkInner } from './markdown.js';
import { activeVault, isInOtherVault, toScope, toVaultRel, vaultPrefix } from './vaults.js';

const caches = new Map(); // vaultId -> { loaded, files: {vaultRel: entry}, backlinks: {key: [vaultRel]} }
const saveTimers = new Map();

function indexKey(vaultId) {
  return `notes.index.${vaultId}.v1`;
}

function emptyIndex() {
  return { loaded: true, files: {}, backlinks: {} };
}

function buildBacklinks(files) {
  const backlinks = {};
  Object.keys(files).forEach((sourceRel) => {
    const entry = files[sourceRel];
    (entry.links || []).forEach((link) => {
      const key = normalizeTarget(link.target);
      if (!key) return;
      if (!backlinks[key]) backlinks[key] = [];
      if (!backlinks[key].includes(sourceRel)) backlinks[key].push(sourceRel);
    });
  });
  return backlinks;
}

export function normalizeTarget(target) {
  return String(target || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\.md$/i, '')
    .toLowerCase();
}

function rebuild(index) {
  index.backlinks = buildBacklinks(index.files);
  return index;
}

async function persist(vaultId, index, { immediate = false } = {}) {
  const payload = {
    version: 1,
    vaultId,
    files: index.files,
  };
  const write = async () => {
    try {
      await kv.set(indexKey(vaultId), payload);
    } catch (err) {
      console.warn('[notes] failed to persist index', err);
    }
  };
  const existing = saveTimers.get(vaultId);
  if (existing) clearTimeout(existing);
  if (immediate) {
    saveTimers.delete(vaultId);
    await write();
    return;
  }
  saveTimers.set(vaultId, setTimeout(() => {
    saveTimers.delete(vaultId);
    void write();
  }, 500));
}

export async function loadIndex(vault = activeVault()) {
  const id = vault.id;
  if (caches.has(id)) return caches.get(id);
  let index = emptyIndex();
  try {
    const raw = await kv.get(indexKey(id));
    if (raw && typeof raw === 'object' && raw.files && typeof raw.files === 'object') {
      index = { loaded: true, files: raw.files, backlinks: {} };
      rebuild(index);
    }
  } catch (err) {
    console.warn('[notes] failed to load index', err);
  }
  caches.set(id, index);
  return index;
}

function entryFromContent(content, meta) {
  const parsed = parseNote(content);
  return {
    hash: meta.hash || '',
    size: meta.size || content.length,
    updatedAt: meta.updatedAt || Date.now(),
    title: parsed.title || '',
    aliases: parsed.aliases,
    links: parsed.links.map((l) => ({ target: l.target, alias: l.alias, heading: l.heading })),
    tags: parsed.tags,
    headings: parsed.headings,
  };
}

/**
 * Refresh the index for a vault. Reads only files whose hash changed since the
 * cached entry (or whose cached entry is missing).
 */
export async function refreshIndex({ force = false, vault = activeVault() } = {}) {
  const index = await loadIndex(vault);
  let scan = [];
  try {
    scan = await fs.scanFiles();
  } catch (err) {
    console.warn('[notes] scanFiles failed', err);
    return index;
  }
  const prefix = vaultPrefix(vault);
  const seen = new Set();
  let changed = false;

  for (const file of scan || []) {
    const scopePath = normalizePath(file.path);
    const rel = prefix ? (scopePath.startsWith(prefix) ? scopePath.slice(prefix.length) : null) : scopePath;
    if (rel === null || !isMarkdown(rel)) continue;
    if (!prefix && isInOtherVault(scopePath, vault)) continue;
    seen.add(rel);
    const cached = index.files[rel];
    if (!force && cached && cached.hash === file.hash) continue;
    try {
      const read = await fs.read(scopePath);
      index.files[rel] = entryFromContent(read.content, {
        hash: read.hash || file.hash,
        size: read.size || file.size,
        updatedAt: read.updated_at || file.updated_at,
      });
      changed = true;
    } catch (err) {
      console.warn('[notes] failed to index file', scopePath, err);
    }
  }

  Object.keys(index.files).forEach((rel) => {
    if (!seen.has(rel)) {
      delete index.files[rel];
      changed = true;
    }
  });

  if (changed) {
    rebuild(index);
    await persist(vault.id, index);
  }
  return index;
}

export function getIndex(vault = activeVault()) {
  return caches.get(vault.id) || null;
}

export function listNoteRels(vault = activeVault()) {
  const index = getIndex(vault);
  return index ? Object.keys(index.files) : [];
}

/** Incremental update after a successful save of a single note. */
export function updateIndexedFile(scopePath, content, meta, vault = activeVault()) {
  const index = getIndex(vault);
  if (!index) return;
  const rel = toVaultRel(scopePath, vault);
  if (rel === null || !isMarkdown(rel)) return;
  const previous = index.files[rel];
  if (previous && meta && meta.hash && previous.hash === meta.hash) return;
  index.files[rel] = entryFromContent(content, meta || {});
  rebuild(index);
  void persist(vault.id, index);
}

export function removeIndexedPath(scopePath, vault = activeVault()) {
  const index = getIndex(vault);
  if (!index) return;
  const rel = toVaultRel(scopePath, vault);
  if (rel === null) return;
  const prefix = rel + '/';
  let changed = false;
  Object.keys(index.files).forEach((key) => {
    if (key === rel || key.startsWith(prefix)) {
      delete index.files[key];
      changed = true;
    }
  });
  if (changed) {
    rebuild(index);
    void persist(vault.id, index);
  }
}

export function reindexRenamedPath(oldScopePath, newScopePath, vault = activeVault()) {
  const index = getIndex(vault);
  if (!index) return;
  const oldRel = toVaultRel(oldScopePath, vault);
  const newRel = toVaultRel(newScopePath, vault);
  if (oldRel === null || newRel === null) return;
  let changed = false;
  const next = {};
  Object.keys(index.files).forEach((key) => {
    if (key === oldRel) {
      next[newRel] = index.files[key];
      changed = true;
    } else if (key.startsWith(oldRel + '/')) {
      next[newRel + key.slice(oldRel.length)] = index.files[key];
      changed = true;
    } else {
      next[key] = index.files[key];
    }
  });
  if (changed) {
    index.files = next;
    rebuild(index);
    void persist(vault.id, index);
  }
}

export function resolveTargetInFiles(files, target, fromRel) {
  const norm = normalizeTarget(target);
  if (!norm) return null;
  const keys = Object.keys(files);
  const byPath = keys.find((k) => stripMd(k).toLowerCase() === norm);
  if (byPath) return byPath;
  if (fromRel) {
    const candidate = joinPath(dirname(fromRel), norm);
    const byRelative = keys.find((k) => stripMd(k).toLowerCase() === candidate.toLowerCase());
    if (byRelative) return byRelative;
  }
  const base = norm.split('/').pop();
  const byBase = keys.find((k) => stripMd(basename(k)).toLowerCase() === base);
  if (byBase) return byBase;
  const byAlias = keys.find((k) =>
    (files[k].aliases || []).some((a) => normalizeTarget(a) === norm),
  );
  return byAlias || null;
}

/** Resolve a wikilink target to a scope-relative path in the active vault. */
export function resolveWikilink(target, fromScopePath = '') {
  const vault = activeVault();
  const index = getIndex(vault);
  if (!index) return null;
  const fromRel = fromScopePath ? toVaultRel(fromScopePath, vault) : '';
  const rel = resolveTargetInFiles(index.files, target, fromRel);
  return rel ? toScope(rel, vault) : null;
}

/** Backlinks (vault-relative source paths) for a note. */
export function backlinksFor(scopePath, vault = activeVault()) {
  const index = getIndex(vault);
  if (!index) return [];
  const rel = toVaultRel(scopePath, vault);
  if (rel === null) return [];
  const keys = new Set();
  keys.add(stripMd(rel).toLowerCase());
  keys.add(stripMd(basename(rel)).toLowerCase());
  const out = new Set();
  keys.forEach((key) => {
    (index.backlinks[key] || []).forEach((src) => {
      if (src !== rel) out.add(src);
    });
  });
  return Array.from(out).map((src) => toScope(src, vault));
}

export function backlinksForRel(rel, vault = activeVault()) {
  const index = getIndex(vault);
  if (!index) return [];
  const keys = new Set([stripMd(rel).toLowerCase(), stripMd(basename(rel)).toLowerCase()]);
  const out = new Set();
  keys.forEach((key) => (index.backlinks[key] || []).forEach((src) => { if (src !== rel) out.add(src); }));
  return Array.from(out);
}

/**
 * Plan wikilink rewrites for a rename/move (path- or folder-level).
 * Returns [{ scopePath, rel, content, nextContent, occurrences }].
 */
export async function planLinkRewrite(oldScopePath, newScopePath, vault = activeVault()) {
  const index = getIndex(vault);
  if (!index) return [];
  const oldRel = toVaultRel(oldScopePath, vault);
  const newRel = toVaultRel(newScopePath, vault);
  if (oldRel === null || newRel === null) return [];
  const changes = [];

  for (const sourceRel of Object.keys(index.files)) {
    const entry = index.files[sourceRel];
    if (!entry.links || entry.links.length === 0) continue;
    if (sourceRel === oldRel || sourceRel.startsWith(oldRel + '/')) continue; // inside the moved subtree

    const sourceScopePath = toScope(sourceRel, vault);
    let content = null;
    let occurrences = 0;
    let nextContent = '';
    try {
      const read = await fs.read(sourceScopePath);
      content = read.content;
    } catch (_) {
      continue;
    }
    nextContent = rewriteWikilinksInContent(content, sourceRel, (parsed) => {
      const resolved = resolveTargetInFiles(index.files, parsed.target, sourceRel);
      if (!resolved || resolved !== oldRel) return null;
      occurrences += 1;
      const newBase = stripMd(basename(newRel));
      const newPathNoExt = stripMd(newRel);
      const pathStyle = parsed.target.includes('/');
      const replacement = pathStyle ? newPathNoExt : newBase;
      return { ...parsed, target: replacement };
    });
    if (occurrences > 0 && nextContent !== content) {
      changes.push({ scopePath: sourceScopePath, rel: sourceRel, content, nextContent, occurrences });
    }
  }
  return changes;
}

export function rewriteWikilinksInContent(content, fromRel, mapFn) {
  const lines = String(content || '').split('\n');
  let inFence = false;
  let fenceMarker = '';
  const out = lines.map((line) => {
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      const marker = fence[1][0];
      if (!inFence) { inFence = true; fenceMarker = marker; }
      else if (marker === fenceMarker) { inFence = false; fenceMarker = ''; }
      return line;
    }
    if (inFence) return line;
    // Skip inline code spans by splitting on them and only rewriting outside.
    const parts = line.split(/(`[^`]*`)/g);
    return parts.map((part) => {
      if (part.startsWith('`') && part.endsWith('`') && part.length > 1) return part;
      return part.replace(/\[\[([^\[\]\n]+)\]\]/g, (raw, inner) => {
        const parsed = parseWikilinkInner(inner);
        if (!parsed.target) return raw;
        const next = mapFn({ ...parsed, raw }, fromRel);
        if (!next) return raw;
        const heading = next.heading ? '#' + next.heading : '';
        const alias = next.alias ? '|' + next.alias : '';
        return `[[${next.target}${heading}${alias}]]`;
      });
    }).join('');
  });
  return out.join('\n');
}

export function tagIndex(vault = activeVault()) {
  const index = getIndex(vault);
  const map = {};
  if (!index) return map;
  Object.keys(index.files).forEach((rel) => {
    (index.files[rel].tags || []).forEach((tag) => {
      if (!map[tag]) map[tag] = [];
      map[tag].push(rel);
    });
  });
  return map;
}

export function outlinksFor(scopePath, vault = activeVault()) {
  const index = getIndex(vault);
  if (!index) return [];
  const rel = toVaultRel(scopePath, vault);
  if (rel === null || !index.files[rel]) return [];
  const out = [];
  const seen = new Set();
  (index.files[rel].links || []).forEach((link) => {
    const resolved = resolveTargetInFiles(index.files, link.target, rel);
    const key = resolved || link.target;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ target: link.target, resolved: resolved ? toScope(resolved, vault) : null });
  });
  return out;
}

export function invalidateIndexCache(vaultId) {
  if (vaultId) caches.delete(vaultId);
  else caches.clear();
}

export function dirnameOf(rel) {
  return dirname(rel);
}
