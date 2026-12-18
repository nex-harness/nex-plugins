// Document state + serialized save queue + optimistic concurrency (hash based).

import { fs } from './fs.js';
import { updateIndexedFile } from './indexer.js';
import { timestampSlug } from './dom.js';

export const doc = {
  path: '', // scope-relative path of the open note
  content: '',
  savedContent: '',
  expectedHash: '',
  dirty: false,
  loading: false,
  status: 'idle', // idle | loading | saved | dirty | saving | conflict | error
  error: '',
  conflict: null, // { remoteContent, remoteHash, remoteMissing }
};

const listeners = new Map();

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event).delete(fn);
}

function emit(event, payload) {
  const set = listeners.get(event);
  if (!set) return;
  set.forEach((fn) => {
    try { fn(payload); } catch (err) { console.error('[notes] listener failed', event, err); }
  });
}

function setStatus(status, error = '') {
  doc.status = status;
  doc.error = error;
  emit('status');
}

let saveTimer = null;
let lock = Promise.resolve();

export function scheduleSave(delay = 600) {
  if (doc.conflict) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void flush();
  }, delay);
}

export function cancelScheduledSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
}

/** Serialize all saves; resolves once the document is clean (or blocked by conflict). */
export function flush() {
  const run = lock.then(runFlushLoop);
  lock = run.catch(() => {});
  return run;
}

async function runFlushLoop() {
  cancelScheduledSave();
  let guard = 0;
  while (doc.path && doc.dirty && !doc.conflict && guard < 5) {
    guard += 1;
    await saveOnce();
  }
}

async function saveOnce() {
  const path = doc.path;
  const content = doc.content;
  if (!path) return;

  // Optimistic concurrency: make sure nobody else changed the file since we read it.
  let remote = null;
  try {
    remote = await fs.read(path);
  } catch (_) {
    remote = null;
  }
  if (doc.expectedHash) {
    if (!remote) {
      doc.conflict = { remoteContent: null, remoteHash: '', remoteMissing: true };
      setStatus('conflict');
      emit('conflict');
      return;
    }
    if (remote.hash !== doc.expectedHash) {
      if (remote.content === content) {
        doc.expectedHash = remote.hash;
        doc.savedContent = content;
        doc.dirty = false;
        setStatus('saved');
        return;
      }
      doc.conflict = { remoteContent: remote.content, remoteHash: remote.hash, remoteMissing: false };
      setStatus('conflict');
      emit('conflict');
      return;
    }
  }

  setStatus('saving');
  let res;
  try {
    res = await fs.write(path, content);
  } catch (err) {
    setStatus('error', err instanceof Error ? err.message : String(err));
    throw err;
  }
  const newHash = (res && res.hash) || '';
  doc.expectedHash = newHash;
  doc.savedContent = content;
  doc.dirty = doc.content !== content;
  updateIndexedFile(path, content, {
    hash: newHash,
    size: res && res.size,
    updatedAt: res && res.updated_at,
  });
  setStatus(doc.dirty ? 'dirty' : 'saved');
  emit('saved', { path, hash: newHash });
}

export function setContent(text) {
  if (doc.content === text) return;
  doc.content = text;
  doc.dirty = text !== doc.savedContent;
  if (!doc.conflict && (doc.status === 'saved' || doc.status === 'dirty')) {
    setStatus(doc.dirty ? 'dirty' : 'saved');
  }
  emit('change');
}

export async function loadDoc(scopePath) {
  await flush();
  doc.loading = true;
  setStatus('loading');
  try {
    const file = await fs.read(scopePath);
    doc.path = file.path;
    doc.content = file.content;
    doc.savedContent = file.content;
    doc.expectedHash = file.hash;
    doc.dirty = false;
    doc.conflict = null;
    doc.loading = false;
    setStatus('saved');
    emit('loaded', { path: doc.path });
    return file;
  } catch (err) {
    doc.loading = false;
    setStatus('error', err instanceof Error ? err.message : String(err));
    throw err;
  }
}

export async function closeDoc({ save = true } = {}) {
  if (save) await flush();
  else cancelScheduledSave();
  doc.path = '';
  doc.content = '';
  doc.savedContent = '';
  doc.expectedHash = '';
  doc.dirty = false;
  doc.conflict = null;
  doc.loading = false;
  setStatus('idle');
  emit('closed');
}

/** Called when the active note is deleted/renamed underneath us. */
export async function detachDoc() {
  cancelScheduledSave();
  doc.path = '';
  doc.content = '';
  doc.savedContent = '';
  doc.expectedHash = '';
  doc.dirty = false;
  doc.conflict = null;
  setStatus('idle');
  emit('closed');
}

export async function resolveConflict(choice) {
  if (!doc.conflict) return { ok: false };
  const conflict = doc.conflict;
  const localContent = doc.content;
  const localPath = doc.path;

  if (choice === 'remote') {
    doc.content = conflict.remoteContent === null ? '' : conflict.remoteContent;
    doc.savedContent = doc.content;
    doc.expectedHash = conflict.remoteHash;
    doc.dirty = false;
    doc.conflict = null;
    setStatus('saved');
    emit('loaded', { path: localPath });
    return { ok: true, choice };
  }

  if (choice === 'local') {
    // Force-write the local content on top of the remote baseline.
    doc.conflict = null;
    doc.expectedHash = conflict.remoteHash || '';
    const res = await fs.write(localPath, localContent);
    doc.expectedHash = (res && res.hash) || '';
    doc.savedContent = localContent;
    doc.dirty = doc.content !== localContent;
    updateIndexedFile(localPath, localContent, {
      hash: doc.expectedHash,
      size: res && res.size,
      updatedAt: res && res.updated_at,
    });
    setStatus(doc.dirty ? 'dirty' : 'saved');
    emit('saved', { path: localPath, hash: doc.expectedHash });
    return { ok: true, choice };
  }

  if (choice === 'copy') {
    const copyPath = conflictCopyPath(localPath);
    await fs.write(copyPath, localContent);
    doc.content = conflict.remoteContent === null ? '' : conflict.remoteContent;
    doc.savedContent = doc.content;
    doc.expectedHash = conflict.remoteHash;
    doc.dirty = false;
    doc.conflict = null;
    setStatus('saved');
    emit('loaded', { path: localPath });
    emit('info', { message: `已另存副本：${copyPath}`, path: copyPath });
    return { ok: true, choice, copyPath };
  }

  return { ok: false };
}

function conflictCopyPath(scopePath) {
  const slash = scopePath.lastIndexOf('/');
  const dir = slash >= 0 ? scopePath.slice(0, slash + 1) : '';
  const name = slash >= 0 ? scopePath.slice(slash + 1) : scopePath;
  const stem = name.replace(/\.md$/i, '');
  return `${dir}${stem} (冲突副本 ${timestampSlug()}).md`;
}

/**
 * Detect changes made outside the editor (sync provider, other device).
 * Reloads silently when clean; opens a conflict when dirty.
 */
export async function checkExternalChange() {
  if (!doc.path || doc.loading) return;
  let remote = null;
  try {
    remote = await fs.read(doc.path);
  } catch (_) {
    remote = null;
  }
  if (!remote || remote.hash === doc.expectedHash) return;
  if (!doc.dirty) {
    doc.content = remote.content;
    doc.savedContent = remote.content;
    doc.expectedHash = remote.hash;
    emit('loaded', { path: doc.path, external: true });
    setStatus('saved');
    return;
  }
  if (!doc.conflict) {
    doc.conflict = { remoteContent: remote.content, remoteHash: remote.hash, remoteMissing: false };
    setStatus('conflict');
    emit('conflict');
  }
}
