// Nex Notes — app bootstrap: layout, vaults, editor wiring, save/conflict UI.

import { applyTheme, fetchHostContext, onHostInit } from './js/rpc.js';
import {
  basename,
  dirname,
  fs,
  insertToChat,
  invokeSyncProvider,
  joinPath,
  listSyncProviders,
  normalizePath,
  sanitizeFileName,
  stripMd,
  uniqueName,
} from './js/fs.js';
import * as store from './js/store.js';
import { doc, flush, scheduleSave, setContent } from './js/store.js';
import {
  backlinksFor,
  getIndex,
  loadIndex,
  planLinkRewrite,
  refreshIndex,
  reindexRenamedPath,
  removeIndexedPath,
  resolveWikilink,
  updateIndexedFile,
} from './js/indexer.js';
import { countWords, parseNote, renderMarkdown } from './js/markdown.js';
import {
  activeVault,
  ensureRegistry,
  isInOtherVault,
  setActiveVault,
  toScope,
  toVaultRel,
  vaultPrefix,
  vaultRelativeTree,
  vaultStoragePath,
} from './js/vaults.js';
import { loadWorkspace, saveWorkspaceNow, scheduleWorkspaceSave, workspace } from './js/state.js';
import { loadTrash, moveToTrash } from './js/trash.js';
import { initTree, setActive, setCollapsed, setTree } from './js/tree.js';
import { openVaultModal } from './js/vault-ui.js';
import { clear, closeModal, confirmModal, h, openModal } from './js/dom.js';

const els = {
  treePane: document.getElementById('tree-pane'),
  toggleTreeBtn: document.getElementById('toggle-tree-btn'),
  vaultBtn: document.getElementById('vault-btn'),
  vaultBtnName: document.getElementById('vault-btn-name'),
  vaultManageBtn: document.getElementById('vault-manage-btn'),
  vaultPathHint: document.getElementById('vault-path-hint'),
  searchInput: document.getElementById('search-input'),
  newNoteBtn: document.getElementById('new-note-btn'),
  newFolderBtn: document.getElementById('new-folder-btn'),
  treeList: document.getElementById('tree-list'),
  activePath: document.getElementById('active-path'),
  saveStatus: document.getElementById('save-status'),
  wordCount: document.getElementById('word-count'),
  conflictBar: document.getElementById('conflict-bar'),
  conflictMessage: document.getElementById('conflict-message'),
  conflictLocalBtn: document.getElementById('conflict-local-btn'),
  conflictRemoteBtn: document.getElementById('conflict-remote-btn'),
  conflictCopyBtn: document.getElementById('conflict-copy-btn'),
  wikilinkBar: document.getElementById('wikilink-bar'),
  editor: document.getElementById('editor'),
  preview: document.getElementById('preview'),
  backlinksCount: document.getElementById('backlinks-count'),
  backlinksList: document.getElementById('backlinks-list'),
  insertChatBtn: document.getElementById('insert-chat-btn'),
  syncArea: document.getElementById('sync-area'),
  modeGroup: document.getElementById('mode-group'),
  toastContainer: document.getElementById('toast-container'),
};

let rawTree = [];
let currentMode = 'split';

// --- Toast ---------------------------------------------------------------

function toast(message, kind = 'info', ms = 2600) {
  if (!els.toastContainer) return;
  const node = h('div', { class: `toast toast-${kind}`, text: message });
  els.toastContainer.appendChild(node);
  setTimeout(() => {
    node.classList.add('toast-out');
    setTimeout(() => node.remove(), 220);
  }, ms);
}

// --- Vault chrome --------------------------------------------------------

function updateVaultChrome() {
  const vault = activeVault();
  els.vaultBtnName.textContent = vault.name;
  els.vaultPathHint.textContent = vaultStoragePath(vault);
  els.vaultPathHint.title = '笔记存储在 Nex 数据目录下的 ' + vaultStoragePath(vault);
}

function sessionFor(vaultId) {
  if (!workspace.sessions[vaultId]) workspace.sessions[vaultId] = { activePath: '', mode: '' };
  return workspace.sessions[vaultId];
}

function saveSession() {
  const vault = activeVault();
  const s = sessionFor(vault.id);
  s.activePath = doc.path || '';
  s.mode = currentMode;
  scheduleWorkspaceSave();
}

// --- Tree ----------------------------------------------------------------

function convertTree(entries, vault) {
  const out = [];
  (entries || []).forEach((entry) => {
    const rel = toVaultRel(entry.path, vault);
    if (rel === null || rel === '') return;
    out.push({
      rel,
      path: entry.path,
      name: entry.name,
      is_dir: entry.is_dir,
      children: entry.is_dir ? convertTree(entry.children || [], vault) : [],
    });
  });
  return out;
}

async function refreshTree() {
  const vault = activeVault();
  try {
    rawTree = await fs.listTree();
  } catch (err) {
    rawTree = [];
    console.warn('[notes] listTree failed', err);
  }
  const vaultEntries = vaultRelativeTree(rawTree, vault);
  setTree(convertTree(vaultEntries, vault));
  setActive(doc.path);
}

function rootNames() {
  return (rawTree || []).map((e) => e.name);
}

// --- Editor / preview UI -------------------------------------------------

function setMode(next) {
  if (!['edit', 'split', 'preview'].includes(next)) next = 'split';
  currentMode = next;
  els.modeGroup.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-mode') === next);
  });
  els.editor.classList.toggle('hidden', next === 'preview');
  els.preview.classList.toggle('hidden', next === 'edit');
  saveSession();
}

function renderPreview() {
  els.preview.innerHTML = renderMarkdown(doc.content);
  els.preview.querySelectorAll('[data-wikilink]').forEach((a) => {
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      openWikilink(a.getAttribute('data-wikilink'));
    });
  });
  els.wordCount.textContent = doc.path ? `${countWords(doc.content)} 字` : '';
}

function renderWikilinkBar() {
  const links = parseNote(doc.content).links;
  const unique = [];
  const seen = new Set();
  links.forEach((l) => {
    if (!l.target || seen.has(l.target)) return;
    seen.add(l.target);
    unique.push(l);
  });
  clear(els.wikilinkBar);
  els.wikilinkBar.classList.toggle('hidden', unique.length === 0);
  unique.forEach((link) => {
    const resolved = resolveWikilink(link.target, doc.path);
    const btn = h('button', {
      class: `wikilink-chip${resolved ? '' : ' unresolved'}`,
      text: `[[${link.target}]]`,
      title: resolved ? resolved : '未创建 — 点击创建',
      onclick: () => openWikilink(link.target),
    });
    els.wikilinkBar.appendChild(btn);
  });
}

function renderBacklinks() {
  if (!doc.path) {
    els.backlinksCount.textContent = '0';
    clear(els.backlinksList);
    return;
  }
  const vault = activeVault();
  const sources = backlinksFor(doc.path, vault);
  els.backlinksCount.textContent = String(sources.length);
  clear(els.backlinksList);
  sources.forEach((scopePath) => {
    const rel = toVaultRel(scopePath, vault) || scopePath;
    els.backlinksList.appendChild(h('button', {
      class: 'backlink-row',
      text: rel,
      title: scopePath,
      onclick: () => openNote(scopePath),
    }));
  });
}

function renderAllEditorUi() {
  renderPreview();
  renderWikilinkBar();
  renderBacklinks();
}

// --- Save status / conflict UI ------------------------------------------

function updateStatusUi() {
  const map = {
    idle: '',
    loading: 'Loading…',
    saved: 'Saved',
    dirty: 'Unsaved',
    saving: 'Saving…',
    conflict: 'Conflict',
    error: doc.error ? `Error: ${doc.error}` : 'Error',
  };
  els.saveStatus.textContent = map[doc.status] || '';
  els.saveStatus.dataset.status = doc.status;
  const hasConflict = !!doc.conflict;
  els.conflictBar.classList.toggle('hidden', !hasConflict);
  if (hasConflict) {
    els.conflictMessage.textContent = doc.conflict.remoteMissing
      ? '这个笔记在磁盘上已被删除，但本地还有未保存的修改。'
      : '检测到外部修改：保存前需要决定保留哪一份。';
    els.conflictRemoteBtn.textContent = doc.conflict.remoteMissing ? '放弃本地' : '载入远端';
  }
  els.activePath.textContent = doc.path ? (toVaultRel(doc.path) || doc.path) : 'Select a note';
}

store.on('status', updateStatusUi);
store.on('loaded', () => {
  els.editor.value = doc.content;
  renderAllEditorUi();
  updateStatusUi();
  setActive(doc.path);
});
store.on('change', () => {
  els.wordCount.textContent = doc.path ? `${countWords(doc.content)} 字` : '';
});
store.on('saved', () => {
  renderBacklinks();
  renderWikilinkBar();
});
store.on('info', (info) => {
  if (info && info.message) toast(info.message, 'info', 4200);
});
store.on('conflict', () => {
  updateStatusUi();
});

els.conflictLocalBtn.addEventListener('click', async () => {
  const res = await store.resolveConflict('local');
  if (res.ok) {
    toast('已保留本地内容并覆盖远端');
    updateStatusUi();
    renderBacklinks();
  }
});
els.conflictRemoteBtn.addEventListener('click', async () => {
  const res = await store.resolveConflict('remote');
  if (res.ok) {
    toast('已载入远端内容');
    updateStatusUi();
  }
});
els.conflictCopyBtn.addEventListener('click', async () => {
  const res = await store.resolveConflict('copy');
  if (res.ok) {
    toast(`已另存副本：${toVaultRel(res.copyPath) || res.copyPath}`, 'info', 4200);
    await refreshAfterExternalChange();
  }
});

// --- Note open / create / rename / delete --------------------------------

async function openNote(scopePath) {
  if (doc.conflict) {
    await confirmModal({
      title: '未解决的冲突',
      message: '当前笔记有未解决的冲突，切换前请先在冲突栏选择保留哪一份。',
      confirmLabel: '知道了',
    });
    return;
  }
  try {
    await store.loadDoc(scopePath);
  } catch (err) {
    toast('打开失败：' + (err.message || err), 'error');
    return;
  }
  setActive(doc.path);
  saveSession();
  renderAllEditorUi();
  updateStatusUi();
}

function namesInDir(files, dirRel, vault) {
  const names = [];
  const prefix = dirRel ? dirRel + '/' : '';
  (files || []).forEach((f) => {
    const rel = toVaultRel(f.path, vault);
    if (rel === null) return;
    if (prefix && !rel.startsWith(prefix)) return;
    const rest = rel.slice(prefix.length);
    if (rest.includes('/')) return;
    names.push(rest);
  });
  return names;
}

async function handleCreateNote(dirRel, name) {
  const vault = activeVault();
  let files = [];
  try { files = await fs.scanFiles(); } catch (_) { files = []; }
  const clean = stripMd(sanitizeFileName(name)) || 'untitled';
  const fileName = uniqueName(namesInDir(files, dirRel, vault), clean, '.md');
  const rel = joinPath(dirRel, fileName);
  const scopePath = toScope(rel, vault);
  try {
    await fs.write(scopePath, `# ${stripMd(fileName)}\n\n`);
  } catch (err) {
    toast('创建失败：' + (err.message || err), 'error');
    return;
  }
  await refreshIndex({ vault });
  await refreshTree();
  await openNote(scopePath);
}

async function handleCreateFolder(dirRel, name) {
  const vault = activeVault();
  const clean = sanitizeFileName(name);
  if (!clean) return;
  const scopePath = toScope(joinPath(dirRel, clean), vault);
  try {
    await fs.createFolder(scopePath);
  } catch (err) {
    toast('创建失败：' + (err.message || err), 'error');
    return;
  }
  await refreshTree();
}

async function handleRename(scopePath, newName, kind) {
  const vault = activeVault();
  if (doc.conflict) {
    toast('当前笔记有未解决的冲突，请先在冲突栏处理', 'error');
    return;
  }
  await flush();
  let targetName = sanitizeFileName(newName);
  if (kind !== 'dir' && !/\.md$/i.test(targetName)) targetName += '.md';
  const newPath = joinPath(dirname(scopePath), targetName);
  if (newPath === scopePath) return;
  let files = [];
  try { files = await fs.scanFiles(); } catch (_) { files = []; }
  if (files.some((f) => normalizePath(f.path).toLowerCase() === newPath.toLowerCase())) {
    toast('目标名称已存在', 'error');
    return;
  }

  let changes = [];
  try {
    changes = await planLinkRewrite(scopePath, newPath, vault);
  } catch (err) {
    console.warn('[notes] link rewrite planning failed', err);
  }
  if (!changes.length) {
    await applyRename(scopePath, newPath, kind, changes, vault);
    return;
  }

  const total = changes.reduce((sum, c) => sum + c.occurrences, 0);
  openModal({
    title: '更新 wikilink 引用',
    subtitle: `${changes.length} 篇笔记、共 ${total} 处引用将被改写`,
    width: 520,
    body: h('div', { class: 'rewrite-list' }, changes.map((c) =>
      h('div', { class: 'rewrite-row' },
        h('span', { class: 'rewrite-path', text: c.rel }),
        h('span', { class: 'rewrite-count', text: `${c.occurrences} 处` }),
      ))),
    footer: [
      h('button', { class: 'btn', text: '取消', onclick: closeModal }),
      h('button', {
        class: 'btn primary-btn',
        text: '重命名并更新引用',
        onclick: async () => {
          closeModal();
          await applyRename(scopePath, newPath, kind, changes, vault);
        },
      }),
    ],
  });
}

async function applyRename(scopePath, newPath, kind, changes, vault) {
  const activeAffected =
    doc.path === scopePath ||
    (kind === 'dir' && doc.path.startsWith(scopePath + '/')) ||
    changes.some((c) => c.scopePath === doc.path);

  // 1. Apply wikilink rewrites to referencing files.
  for (const change of changes) {
    try {
      const res = await fs.write(change.scopePath, change.nextContent);
      updateIndexedFile(change.scopePath, change.nextContent, {
        hash: res && res.hash,
        size: res && res.size,
        updatedAt: res && res.updated_at,
      });
    } catch (err) {
      console.warn('[notes] failed to rewrite links in', change.scopePath, err);
    }
  }

  // 2. Rename (or move) the note / folder itself.
  try {
    await fs.rename(scopePath, newPath);
  } catch (err) {
    toast('重命名失败：' + (err.message || err), 'error');
    await refreshTree();
    return;
  }
  reindexRenamedPath(scopePath, newPath, vault);

  // 3. Fix up sessions and the open document.
  Object.keys(workspace.sessions).forEach((vaultId) => {
    const s = workspace.sessions[vaultId];
    if (!s || !s.activePath) return;
    if (s.activePath === scopePath) s.activePath = newPath;
    else if (kind === 'dir' && s.activePath.startsWith(scopePath + '/')) {
      s.activePath = newPath + s.activePath.slice(scopePath.length);
    }
  });
  if (doc.path === scopePath) doc.path = newPath;
  else if (kind === 'dir' && doc.path.startsWith(scopePath + '/')) {
    doc.path = newPath + doc.path.slice(scopePath.length);
  }

  await refreshTree();
  await refreshIndex({ vault });
  if (activeAffected) {
    const target = doc.path;
    doc.path = '';
    if (target) await openNote(target);
  } else {
    renderWikilinkBar();
    renderBacklinks();
    updateStatusUi();
  }
  saveSession();
  toast(kind === 'dir' ? '文件夹已重命名' : '笔记已重命名');
}

async function handleDelete(scopePath, kind) {
  const vault = activeVault();
  if (doc.conflict) {
    toast('当前笔记有未解决的冲突，请先在冲突栏处理', 'error');
    return;
  }
  const activeAffected = doc.path === scopePath || doc.path.startsWith(scopePath + '/');
  await flush();
  if (activeAffected) {
    await store.detachDoc();
    els.editor.value = '';
    clear(els.preview);
    clear(els.wikilinkBar);
    els.wikilinkBar.classList.add('hidden');
    renderBacklinks();
    setActive('');
    updateStatusUi();
  }
  try {
    await moveToTrash(scopePath, kind === 'dir' ? 'folder' : 'file');
  } catch (err) {
    toast('删除失败：' + (err.message || err), 'error');
    return;
  }
  removeIndexedPath(scopePath, vault);
  await refreshTree();
  saveSession();
  toast('已移到回收站（可在「Vault 与回收站」恢复）');
}

// --- Wikilink navigation -------------------------------------------------

async function openWikilink(target) {
  const vault = activeVault();
  let resolved = resolveWikilink(target, doc.path);
  if (!resolved) {
    const fromRel = doc.path ? toVaultRel(doc.path, vault) || '' : '';
    const dirRel = fromRel ? dirname(fromRel) : '';
    const clean = stripMd(sanitizeFileName(String(target).split('#')[0])) || 'untitled';
    let files = [];
    try { files = await fs.scanFiles(); } catch (_) { files = []; }
    const fileName = uniqueName(namesInDir(files, dirRel, vault), clean, '.md');
    const rel = joinPath(dirRel, fileName);
    resolved = toScope(rel, vault);
    try {
      await fs.write(resolved, `# ${stripMd(fileName)}\n\n`);
    } catch (err) {
      toast('创建笔记失败：' + (err.message || err), 'error');
      return;
    }
    await refreshIndex({ vault });
    await refreshTree();
  }
  await openNote(resolved);
}

// --- Search --------------------------------------------------------------

async function searchInVault(query) {
  const hits = await fs.search(query);
  const prefix = vaultPrefix();
  return (hits || [])
    .filter((hit) => !prefix || normalizePath(hit.path).startsWith(prefix))
    .map((hit) => ({ ...hit, name: basename(hit.path) }));
}

// --- Vault switching -----------------------------------------------------

async function loadVault(vault) {
  updateVaultChrome();
  setCollapsed((workspace.ui.collapsed[vault.id] || []).slice());
  await loadIndex(vault);
  await refreshIndex({ vault });
  await refreshTree();
  const s = sessionFor(vault.id);
  const savedPath = s.activePath;
  const savedMode = s.mode;

  let target = '';
  if (savedPath) {
    const rel = toVaultRel(savedPath, vault);
    if (rel !== null && rel !== '' && !isInOtherVault(savedPath, vault)) target = savedPath;
  }
  if (!target) {
    const files = Object.keys((getIndex(vault) || { files: {} }).files).sort();
    if (files.length) {
      const welcome = files.find((f) => /^welcome\.md$/i.test(basename(f)));
      target = toScope(welcome || files[0], vault);
    }
  }
  if (target) {
    try {
      await store.loadDoc(target);
    } catch (err) {
      console.warn('[notes] failed to restore session note', err);
      target = '';
    }
  }
  if (!target) {
    els.editor.value = '';
    clear(els.preview);
    clear(els.wikilinkBar);
    els.wikilinkBar.classList.add('hidden');
    renderBacklinks();
    updateStatusUi();
  } else {
    renderAllEditorUi();
    updateStatusUi();
    setActive(doc.path);
  }
  if (savedMode) setMode(savedMode);
  saveSession();
}

async function switchVault(vaultId) {
  if (vaultId === workspace.activeVaultId) return true;
  if (doc.conflict) {
    toast('当前笔记有未解决的冲突，请先在冲突栏处理', 'error');
    return false;
  }
  await flush();
  await saveWorkspaceNow();
  await store.detachDoc();
  els.editor.value = '';
  clear(els.preview);
  clear(els.backlinksList);
  clear(els.wikilinkBar);
  els.wikilinkBar.classList.add('hidden');
  await setActiveVault(vaultId);
  await saveWorkspaceNow();
  await loadVault(activeVault());
  toast(`已切换到 Vault：${activeVault().name}`);
  return true;
}

async function ensureWelcomeIfEmpty() {
  const vault = activeVault();
  const index = getIndex(vault);
  const count = index ? Object.keys(index.files).length : 0;
  if (count > 0) return;
  if (vault.dir) return; // new vaults already seed a Welcome note
  try {
    await fs.write(
      toScope('Welcome.md', vault),
      '# Welcome to Nex Notes\n\n这是一个 **Local-First** 的 Markdown Vault。\n\n- 用 `[[Welcome]]` 这样的双链连接笔记，底部会显示入链\n- 点击顶部 Vault 名字可以查看存储位置、创建/切换 Vault\n- 支持多个 Vault，全部保存在 Nex 数据目录的 `plugin_data/notes/` 下\n- 删除的笔记会进入回收站，可随时恢复\n',
    );
    await refreshIndex({ vault });
    await refreshTree();
  } catch (err) {
    console.warn('[notes] failed to seed welcome note', err);
  }
}

// --- Sync providers ------------------------------------------------------

async function refreshSyncProviders() {
  const providers = await listSyncProviders();
  clear(els.syncArea);
  (providers || []).forEach((p) => {
    const btn = h('button', {
      class: 'action-btn',
      text: `↻ ${p.name}`,
      title: '立即同步这个 Vault',
      onclick: async () => {
        btn.disabled = true;
        btn.textContent = 'Syncing…';
        try {
          await flush();
          const res = await invokeSyncProvider(p.id, { scope: 'notes' });
          btn.disabled = false;
          btn.textContent = `↻ ${p.name}`;
          toast(`同步完成：↓${(res && res.pulled) || 0} ↑${(res && res.pushed) || 0}`);
          await refreshAfterExternalChange();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = `↻ ${p.name}`;
          toast('同步失败：' + (err.message || err), 'error');
        }
      },
    });
    els.syncArea.appendChild(btn);
  });
}

async function refreshAfterExternalChange() {
  const vault = activeVault();
  await refreshIndex({ vault, force: true });
  await refreshTree();
  await store.checkExternalChange();
  renderAllEditorUi();
  updateStatusUi();
}

// --- Vault modal wiring --------------------------------------------------

function openVaults() {
  openVaultModal({
    rootNames,
    onToast: (msg) => toast(msg),
    onBeforeVaultChange: async () => {
      if (doc.conflict) {
        toast('当前笔记有未解决的冲突，请先在冲突栏处理', 'error');
        return false;
      }
      await flush();
      await saveWorkspaceNow();
      return true;
    },
    onSwitch: async (id) => switchVault(id),
    onVaultCreated: async () => {
      await store.detachDoc();
      await loadVault(activeVault());
    },
    onVaultDeleted: async () => {
      await store.detachDoc();
      await loadVault(activeVault());
    },
    onVaultRenamed: async (vaultId, oldDir, newDir) => {
      const remap = (p) => {
        if (!oldDir || !newDir || oldDir === newDir || !p) return p;
        if (p === oldDir) return newDir;
        if (p.startsWith(oldDir + '/')) return newDir + p.slice(oldDir.length);
        return p;
      };
      Object.keys(workspace.sessions).forEach((id) => {
        const s = workspace.sessions[id];
        if (s && s.activePath) s.activePath = remap(s.activePath);
      });
      await store.detachDoc();
      await loadVault(activeVault());
    },
    onTrashRestored: async (path) => {
      await refreshIndex({ vault: activeVault(), force: true });
      await refreshTree();
      toast('已恢复：' + (toVaultRel(path) || path));
    },
  });
}

// --- Boot ----------------------------------------------------------------

async function boot() {
  const hostCtx = await fetchHostContext();
  if (hostCtx && hostCtx.theme) applyTheme(hostCtx.theme);
  onHostInit((msg) => {
    if (msg.theme) applyTheme(msg.theme);
  });

  await loadWorkspace();
  await ensureRegistry();
  await loadTrash();
  if (hostCtx && hostCtx.slot === 'workbench_tab') setMode('edit');

  updateVaultChrome();

  initTree({
    onOpenNote: (scopePath) => { void openNote(scopePath); },
    onCreateNote: (dirRel, name) => handleCreateNote(dirRel, name),
    onCreateFolder: (dirRel, name) => handleCreateFolder(dirRel, name),
    onRename: (scopePath, name, kind) => handleRename(scopePath, name, kind),
    onDelete: (scopePath, kind) => handleDelete(scopePath, kind),
    onSearch: (query) => searchInVault(query),
    onCollapsedChange: (list) => {
      const vault = activeVault();
      workspace.ui.collapsed[vault.id] = list;
      scheduleWorkspaceSave();
    },
    onToast: (msg) => toast(msg),
  }, els);

  els.editor.addEventListener('input', () => {
    setContent(els.editor.value);
    renderPreview();
    renderWikilinkBar();
    scheduleSave();
  });

  els.editor.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void flush();
    }
  });

  els.toggleTreeBtn.addEventListener('click', () => {
    els.treePane.classList.toggle('hidden');
  });

  els.modeGroup.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.getAttribute('data-mode')));
  });

  els.vaultBtn.addEventListener('click', openVaults);
  els.vaultManageBtn.addEventListener('click', openVaults);

  els.insertChatBtn.addEventListener('click', async () => {
    if (!doc.path) return;
    await flush();
    const excerpt = doc.content.length > 1800 ? doc.content.slice(0, 1800) + '\n...' : doc.content;
    const rel = toVaultRel(doc.path) || doc.path;
    const text = `[Note: ${rel}]\n\`\`\`markdown\n${excerpt}\n\`\`\``;
    insertToChat(text);
  });

  window.addEventListener('focus', () => { void store.checkExternalChange(); });
  window.addEventListener('beforeunload', () => { void flush(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void flush();
    else void store.checkExternalChange();
  });
  setInterval(() => {
    if (!document.hidden) void store.checkExternalChange();
  }, 30000);

  await loadIndex(activeVault());
  await refreshIndex({ vault: activeVault() });
  await ensureWelcomeIfEmpty();
  await loadVault(activeVault());
  await refreshSyncProviders();
  updateStatusUi();
}

boot().catch((err) => {
  console.error('[notes] boot failed', err);
  toast('Notes 启动失败：' + (err && err.message ? err.message : err), 'error', 8000);
});
