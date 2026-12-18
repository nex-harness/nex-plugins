// Nex Notes — app bootstrap: layout, vaults, tabs, editor wiring, search, shortcuts.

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
  tagIndex,
  updateIndexedFile,
} from './js/indexer.js';
import { countWords, parseNote } from './js/markdown.js';
import { renderMarkdown } from './js/preview.js';
import { createEditor } from './js/editor.js';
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
import {
  clear,
  closeModal,
  confirmModal,
  copyText,
  h,
  openModal,
} from './js/dom.js';
import {
  closeTab,
  ensureSession,
  getTabCursor,
  getTabs,
  openTab,
  remapTabsUnder,
  removeTabsUnder,
  renderTabs,
  setActiveTab,
  setTabCursor,
} from './js/tabs.js';
import { closeAnyPalette, openCommandPalette, openQuickSwitcher } from './js/palette.js';
import { createSearchPanel } from './js/search-panel.js';
import { initSidePanel, refreshSidePanel, toggleSidePanel } from './js/side-panel.js';
import {
  forgetPath,
  getFavoritePaths,
  getRecentPaths,
  isFavorite,
  loadCollections,
  toggleFavorite,
  touchRecent,
} from './js/collections.js';
import { openGraphView } from './js/graph-view.js';

const els = {
  treePane: document.getElementById('tree-pane'),
  toggleTreeBtn: document.getElementById('toggle-tree-btn'),
  vaultBtn: document.getElementById('vault-btn'),
  vaultBtnName: document.getElementById('vault-btn-name'),
  vaultManageBtn: document.getElementById('vault-manage-btn'),
  vaultPathHint: document.getElementById('vault-path-hint'),
  searchInput: document.getElementById('search-input'),
  globalSearchBtn: document.getElementById('global-search-btn'),
  quickSwitchBtn: document.getElementById('quick-switch-btn'),
  newNoteBtn: document.getElementById('new-note-btn'),
  newFolderBtn: document.getElementById('new-folder-btn'),
  treeList: document.getElementById('tree-list'),
  tabBar: document.getElementById('tab-bar'),
  navBackBtn: document.getElementById('nav-back-btn'),
  navForwardBtn: document.getElementById('nav-forward-btn'),
  activePath: document.getElementById('active-path'),
  saveStatus: document.getElementById('save-status'),
  wordCount: document.getElementById('word-count'),
  conflictBar: document.getElementById('conflict-bar'),
  conflictMessage: document.getElementById('conflict-message'),
  conflictLocalBtn: document.getElementById('conflict-local-btn'),
  conflictRemoteBtn: document.getElementById('conflict-remote-btn'),
  conflictCopyBtn: document.getElementById('conflict-copy-btn'),
  searchPanel: document.getElementById('search-panel'),
  searchPanelInput: document.getElementById('search-panel-input'),
  searchPanelReplaceInput: document.getElementById('search-replace-input'),
  searchReplaceAll: document.getElementById('search-replace-all'),
  searchSummary: document.getElementById('search-summary'),
  searchResults: document.getElementById('search-results'),
  searchPanelClose: document.getElementById('search-panel-close'),
  wikilinkBar: document.getElementById('wikilink-bar'),
  editorHost: document.getElementById('editor-host'),
  preview: document.getElementById('preview'),
  backlinksCount: document.getElementById('backlinks-count'),
  backlinksList: document.getElementById('backlinks-list'),
  insertChatBtn: document.getElementById('insert-chat-btn'),
  syncArea: document.getElementById('sync-area'),
  modeGroup: document.getElementById('mode-group'),
  toastContainer: document.getElementById('toast-container'),
  panelToggleBtn: document.getElementById('panel-toggle-btn'),
  sidePanel: document.getElementById('side-panel'),
  sidePanelTabs: document.getElementById('side-panel-tabs'),
  sidePanelBody: document.getElementById('side-panel-body'),
};

let rawTree = [];
let currentMode = 'split';
let hostSlot = 'workbench_tab';
let editor = null;
let searchPanel = null;
let currentTheme = 'light';
const editorStates = new Map(); // scopePath -> cached EditorState for open tabs
const navHistory = { back: [], forward: [] };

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

// --- Theme ---------------------------------------------------------------

function setTheme(theme) {
  currentTheme = theme === 'dark' ? 'dark' : 'light';
  applyTheme(currentTheme);
  if (editor) editor.setTheme(currentTheme === 'dark');
}

// --- Vault chrome --------------------------------------------------------

function updateVaultChrome() {
  const vault = activeVault();
  els.vaultBtnName.textContent = vault.name;
  els.vaultPathHint.textContent = vaultStoragePath(vault);
  els.vaultPathHint.title = '笔记存储在 Nex 数据目录下的 ' + vaultStoragePath(vault);
}

function saveSession() {
  const vault = activeVault();
  const s = ensureSession(vault.id);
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
  els.editorHost.classList.toggle('hidden', next === 'preview');
  els.preview.classList.toggle('hidden', next === 'edit');
  if (editor && next !== 'preview') {
    requestAnimationFrame(() => editor.view.requestMeasure());
  }
  saveSession();
}

function toggleEditPreview() {
  if (currentMode === 'preview') setMode('edit');
  else setMode('preview');
}

function renderPreview() {
  els.preview.innerHTML = renderMarkdown(doc.content);
  els.preview.querySelectorAll('[data-wikilink]').forEach((a) => {
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      void openWikilink(a.getAttribute('data-wikilink'), a.getAttribute('data-wikilink-heading') || '');
    });
  });
  els.preview.querySelectorAll('input.task-list-item-checkbox').forEach((box, idx) => {
    box.disabled = false;
    box.addEventListener('change', () => toggleTask(idx));
  });
  els.wordCount.textContent = doc.path ? `${countWords(doc.content)} 字` : '';
}

function toggleTask(index) {
  const tasks = parseNote(doc.content).tasks;
  const task = tasks[index];
  if (!task) return;
  const lines = doc.content.split('\n');
  const i = task.line - 1;
  if (!lines[i]) return;
  lines[i] = lines[i].replace(/\[([ xX])\]/, (_, c) => (c.trim() === '' ? '[x]' : '[ ]'));
  if (editor) editor.setValue(lines.join('\n'));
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
    els.wikilinkBar.appendChild(h('button', {
      class: `wikilink-chip${resolved ? '' : ' unresolved'}`,
      text: `[[${link.target}]]`,
      title: resolved ? resolved : '未创建 — 点击创建',
      onclick: () => { void openWikilink(link.target, link.heading || ''); },
    }));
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
      onclick: () => { void navigate(scopePath); },
    }));
  });
}

function renderTabsNow() {
  if (!els.tabBar) return;
  const vault = activeVault();
  renderTabs(els.tabBar, {
    vaultId: vault.id,
    activePath: doc.path,
    dirtyPath: doc.dirty || doc.conflict ? doc.path : '',
    onSelect: (path) => { if (path !== doc.path) void navigate(path); },
    onClose: (path) => { void closeTabByPath(path); },
    onNew: () => { void createNoteInCurrentFolder(); },
  });
}

function renderAllEditorUi() {
  renderPreview();
  renderWikilinkBar();
  renderBacklinks();
  renderTabsNow();
}

// --- Editor state sync ---------------------------------------------------

function rememberEditorState() {
  if (!editor || !doc.path) return;
  editorStates.set(doc.path, editor.saveState());
  setTabCursor(activeVault().id, doc.path, editor.getCursor());
}

function syncEditorWithDoc({ focus = false } = {}) {
  if (!editor) return;
  const cached = doc.path ? editorStates.get(doc.path) : null;
  if (cached && cached.doc.toString() === doc.content) {
    editor.restoreState(cached);
    editorStates.delete(doc.path);
  } else {
    editor.setValue(doc.content);
    if (doc.path) editorStates.delete(doc.path);
    const cursor = doc.path ? getTabCursor(activeVault().id, doc.path) : null;
    if (cursor) editor.setCursor(cursor.line, cursor.ch);
    else editor.setCursor(1, 0);
  }
  if (focus) editor.focus();
}

let sidePanelTimer = null;
function handleEditorChange(text) {
  setContent(text);
  renderPreview();
  renderWikilinkBar();
  scheduleSave();
  if (sidePanelTimer) clearTimeout(sidePanelTimer);
  sidePanelTimer = setTimeout(() => {
    sidePanelTimer = null;
    refreshSidePanel();
  }, 300);
}

// --- Save status / conflict UI ------------------------------------------

function updateNavButtons() {
  els.navBackBtn.disabled = navHistory.back.length === 0;
  els.navForwardBtn.disabled = navHistory.forward.length === 0;
}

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
  renderTabsNow();
}

store.on('status', updateStatusUi);
store.on('loaded', () => {
  syncEditorWithDoc();
  renderAllEditorUi();
  updateStatusUi();
  setActive(doc.path);
  refreshSidePanel();
});
store.on('change', () => {
  els.wordCount.textContent = doc.path ? `${countWords(doc.content)} 字` : '';
});
store.on('saved', () => {
  renderBacklinks();
  renderWikilinkBar();
  refreshSidePanel();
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

// --- Navigation ----------------------------------------------------------

function resetDocView() {
  if (editor) editor.setValue('');
  clear(els.preview);
  clear(els.wikilinkBar);
  els.wikilinkBar.classList.add('hidden');
  renderBacklinks();
  setActive('');
  updateStatusUi();
}

async function navigate(scopePath, opts = {}) {
  await openNote(scopePath, { recordHistory: true, ...opts });
}

async function openNote(scopePath, { line, col, recordHistory = false } = {}) {
  if (doc.conflict) {
    await confirmModal({
      title: '未解决的冲突',
      message: '当前笔记有未解决的冲突，切换前请先在冲突栏选择保留哪一份。',
      confirmLabel: '知道了',
    });
    return;
  }
  if (!editor) return;
  const vault = activeVault();
  rememberEditorState();
  if (recordHistory && doc.path && doc.path !== scopePath) {
    navHistory.back.push({ path: doc.path });
    if (navHistory.back.length > 100) navHistory.back.shift();
    navHistory.forward = [];
  }
  try {
    await store.loadDoc(scopePath);
  } catch (err) {
    toast('打开失败：' + (err.message || err), 'error');
    return;
  }
  openTab(vault.id, doc.path);
  setActiveTab(vault.id, doc.path);
  touchRecent(doc.path);
  if (line) editor.setCursor(line, col || 0);
  setActive(doc.path);
  saveSession();
  renderAllEditorUi();
  updateStatusUi();
  updateNavButtons();
}

async function goBack() {
  const prev = navHistory.back.pop();
  if (!prev) return;
  if (doc.path) navHistory.forward.push({ path: doc.path });
  await openNote(prev.path, { recordHistory: false });
  updateNavButtons();
}

async function goForward() {
  const next = navHistory.forward.pop();
  if (!next) return;
  if (doc.path) navHistory.back.push({ path: doc.path });
  await openNote(next.path, { recordHistory: false });
  updateNavButtons();
}

async function closeTabByPath(path) {
  const vault = activeVault();
  editorStates.delete(path);
  if (doc.path === path) {
    if (doc.conflict) {
      toast('当前笔记有未解决的冲突，请先在冲突栏处理', 'error');
      return;
    }
    await flush();
    const res = closeTab(vault.id, path);
    navHistory.back = navHistory.back.filter((e) => e.path !== path);
    navHistory.forward = navHistory.forward.filter((e) => e.path !== path);
    if (res.nextPath) {
      await openNote(res.nextPath, { recordHistory: false });
    } else {
      await store.detachDoc();
      resetDocView();
    }
    renderTabsNow();
    updateNavButtons();
    return;
  }
  closeTab(vault.id, path);
  renderTabsNow();
}

// --- Note create / rename / delete ---------------------------------------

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

async function currentFolderRel() {
  if (!doc.path) return '';
  const rel = toVaultRel(doc.path) || '';
  return rel ? dirname(rel) : '';
}

async function createNoteInCurrentFolder() {
  if (doc.conflict) {
    toast('当前笔记有未解决的冲突，请先在冲突栏处理', 'error');
    return;
  }
  const dirRel = await currentFolderRel();
  await handleCreateNote(dirRel, '未命名');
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
  await navigate(scopePath);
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
  if (doc.conflict) {
    toast('当前笔记有未解决的冲突，请先在冲突栏处理', 'error');
    return;
  }
  await flush();
  let targetName = sanitizeFileName(newName);
  if (kind !== 'dir' && !/\.md$/i.test(targetName)) targetName += '.md';
  const newPath = joinPath(dirname(scopePath), targetName);
  await runRenameOrMove(scopePath, newPath, kind, '重命名');
}

async function handleMove(scopePath, targetDirRel, kind) {
  if (doc.conflict) {
    toast('当前笔记有未解决的冲突，请先在冲突栏处理', 'error');
    return;
  }
  await flush();
  const newPath = toScope(joinPath(targetDirRel, basename(scopePath)));
  if (kind === 'dir' && (newPath === scopePath || newPath.startsWith(scopePath + '/'))) {
    toast('不能移动到自身或其子目录', 'error');
    return;
  }
  await runRenameOrMove(scopePath, newPath, kind, '移动');
}

async function runRenameOrMove(scopePath, newPath, kind, verb) {
  const vault = activeVault();
  if (newPath === scopePath) return;
  let files = [];
  try { files = await fs.scanFiles(); } catch (_) { files = []; }
  if (files.some((f) => normalizePath(f.path).toLowerCase() === newPath.toLowerCase())) {
    toast('目标位置已存在同名项目', 'error');
    return;
  }

  let changes = [];
  try {
    changes = await planLinkRewrite(scopePath, newPath, vault);
  } catch (err) {
    console.warn('[notes] link rewrite planning failed', err);
  }
  if (!changes.length) {
    await applyRename(scopePath, newPath, kind, changes, vault, verb);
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
        text: `${verb}并更新引用`,
        onclick: async () => {
          closeModal();
          await applyRename(scopePath, newPath, kind, changes, vault, verb);
        },
      }),
    ],
  });
}

function remapNavHistory(oldPath, newPath, kind) {
  const remap = (p) => {
    if (p === oldPath) return newPath;
    if (kind === 'dir' && p.startsWith(oldPath + '/')) return newPath + p.slice(oldPath.length);
    return p;
  };
  navHistory.back.forEach((e) => { e.path = remap(e.path); });
  navHistory.forward.forEach((e) => { e.path = remap(e.path); });
}

async function applyRename(scopePath, newPath, kind, changes, vault, verb = '重命名') {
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

  // 3. Fix up sessions, tabs, history and the open document.
  Object.keys(workspace.sessions).forEach((vaultId) => {
    const s = workspace.sessions[vaultId];
    if (!s) return;
    if (s.activePath) {
      if (s.activePath === scopePath) s.activePath = newPath;
      else if (kind === 'dir' && s.activePath.startsWith(scopePath + '/')) {
        s.activePath = newPath + s.activePath.slice(scopePath.length);
      }
    }
  });
  remapTabsUnder(vault.id, scopePath, newPath, kind);
  remapNavHistory(scopePath, newPath, kind);
  editorStates.clear();

  if (doc.path === scopePath) doc.path = newPath;
  else if (kind === 'dir' && doc.path.startsWith(scopePath + '/')) {
    doc.path = newPath + doc.path.slice(scopePath.length);
  }

  await refreshTree();
  await refreshIndex({ vault });
  if (activeAffected) {
    const target = doc.path;
    doc.path = '';
    if (target) await openNote(target, { recordHistory: false });
  } else {
    renderWikilinkBar();
    renderBacklinks();
    updateStatusUi();
  }
  saveSession();
  renderTabsNow();
  toast(`${kind === 'dir' ? '文件夹' : '笔记'}已${verb}`);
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
    resetDocView();
  }
  try {
    await moveToTrash(scopePath, kind === 'dir' ? 'folder' : 'file');
  } catch (err) {
    toast('删除失败：' + (err.message || err), 'error');
    return;
  }
  removeIndexedPath(scopePath, vault);
  forgetPath(scopePath, kind === 'dir');
  removeTabsUnder(vault.id, scopePath, kind);
  navHistory.back = navHistory.back.filter((e) => e.path !== scopePath && !(kind === 'dir' && e.path.startsWith(scopePath + '/')));
  navHistory.forward = navHistory.forward.filter((e) => e.path !== scopePath && !(kind === 'dir' && e.path.startsWith(scopePath + '/')));
  await refreshTree();
  saveSession();
  renderTabsNow();
  updateNavButtons();
  toast('已移到回收站（可在「Vault 与回收站」恢复）');
}

// --- Wikilink navigation -------------------------------------------------

async function openWikilink(target, heading = '') {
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
  await navigate(resolved);
  if (heading && editor) {
    const hit = parseNote(doc.content).headings.find(
      (hd) => hd.text.trim().toLowerCase() === String(heading).trim().toLowerCase(),
    );
    if (hit) {
      if (currentMode === 'preview') setMode('split');
      editor.setCursor(hit.line, 0);
    }
  }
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
  const s = ensureSession(vault.id);
  const savedPath = s.activePath;
  const savedMode = s.mode || (hostSlot === 'workbench_tab' ? 'edit' : 'split');

  let target = '';
  if (savedPath) {
    const rel = toVaultRel(savedPath, vault);
    if (rel !== null && rel !== '' && !isInOtherVault(savedPath, vault)) target = savedPath;
  }
  if (!target) {
    const tabs = getTabs(vault.id);
    const tabWithFile = tabs.find((t) => {
      const rel = toVaultRel(t.path, vault);
      return rel !== null && rel !== '' && !isInOtherVault(t.path, vault);
    });
    if (tabWithFile) target = tabWithFile.path;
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
      openTab(vault.id, target);
      setActiveTab(vault.id, target);
    } catch (err) {
      console.warn('[notes] failed to restore session note', err);
      target = '';
    }
  }
  if (!target) {
    resetDocView();
  } else {
    renderAllEditorUi();
    updateStatusUi();
    setActive(doc.path);
  }
  if (savedMode) setMode(savedMode);
  saveSession();
  renderTabsNow();
  updateNavButtons();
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
  editorStates.clear();
  navHistory.back = [];
  navHistory.forward = [];
  if (editor) editor.setValue('');
  resetDocView();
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
      '# Welcome to Nex Notes\n\n这是一个 **Local-First** 的 Markdown Vault。\n\n- 用 `[[Welcome]]` 这样的双链连接笔记，底部会显示入链\n- 点击顶部 Vault 名字可以查看存储位置、创建/切换 Vault\n- `⌘P` 快速切换笔记，`⌘⇧F` 全库搜索，`⌘⇧P` 命令面板\n- 删除的笔记会进入回收站，可随时恢复\n',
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
      title: '立即同步',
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
  refreshSidePanel();
  if (searchPanel && searchPanel.isOpen()) searchPanel.refresh();
}

// --- Quick switcher & command palette ------------------------------------

function noteCandidates() {
  const vault = activeVault();
  const index = getIndex(vault);
  const files = index ? Object.keys(index.files) : [];
  const recent = getRecentPaths();
  return files
    .map((rel) => {
      const path = toScope(rel, vault);
      return {
        rel,
        label: stripMd(basename(rel)),
        path,
        favorite: isFavorite(path),
        recentIndex: recent.indexOf(path),
      };
    })
    .sort((a, b) => a.rel.localeCompare(b.rel));
}

function openQuickSwitcherUi() {
  if (!editor) return;
  openQuickSwitcher({
    notes: noteCandidates(),
    onPickPath: (path) => { void navigate(path); },
    onCreate: async (query) => {
      const dirRel = await currentFolderRel();
      await handleCreateNote(dirRel, query);
    },
  });
}

function openCommandPaletteUi() {
  const commands = [
    { id: 'new-note', title: '新建笔记', hint: '⌘N', run: () => { void createNoteInCurrentFolder(); } },
    { id: 'quick-switch', title: '快速切换笔记', hint: '⌘P', run: () => openQuickSwitcherUi() },
    { id: 'search', title: '全库搜索', hint: '⌘⇧F', run: () => searchPanel && searchPanel.toggle() },
    { id: 'vault', title: '切换 Vault / 查看存储位置', run: () => openVaults() },
    { id: 'toggle-mode', title: '切换编辑 / 阅读视图', hint: '⌘E', run: () => toggleEditPreview() },
    { id: 'toggle-sidebar', title: '切换侧栏', hint: '⌘\\', run: () => els.treePane.classList.toggle('hidden') },
    { id: 'save', title: '立即保存', hint: '⌘S', run: () => { void flush(); } },
    { id: 'close-tab', title: '关闭当前标签页', hint: '⌘W', run: () => { if (doc.path) void closeTabByPath(doc.path); } },
    { id: 'back', title: '后退', hint: '⌘[', run: () => { void goBack(); } },
    { id: 'forward', title: '前进', hint: '⌘]', run: () => { void goForward(); } },
    {
      id: 'rename',
      title: '重命名当前笔记',
      run: () => { if (doc.path) void handleRename(doc.path, stripMd(basename(doc.path)), 'file'); },
    },
    {
      id: 'copy-path',
      title: '复制当前笔记路径',
      run: async () => {
        if (!doc.path) return;
        const ok = await copyText(toVaultRel(doc.path) || doc.path);
        toast(ok ? '已复制路径' : '复制失败');
      },
    },
    {
      id: 'insert-chat',
      title: '插入当前笔记到 Chat',
      run: () => els.insertChatBtn.click(),
    },
    {
      id: 'favorite',
      title: doc.path && isFavorite(doc.path) ? '取消收藏当前笔记' : '收藏当前笔记',
      run: async () => {
        if (!doc.path) return;
        const fav = await toggleFavorite(doc.path);
        toast(fav ? '已收藏' : '已取消收藏');
      },
    },
    {
      id: 'graph',
      title: '打开图谱视图',
      run: () => openGraphView({ onOpenPath: (path) => { void navigate(path); }, toast }),
    },
    { id: 'toggle-panel', title: '切换右侧面板（大纲 / 链接 / 标签 / 属性）', run: () => toggleSidePanel() },
    {
      id: 'copy-markdown',
      title: '复制当前笔记 Markdown',
      run: async () => {
        if (!doc.path) return;
        const ok = await copyText(doc.content);
        toast(ok ? '已复制 Markdown' : '复制失败');
      },
    },
    {
      id: 'copy-html',
      title: '复制当前笔记 HTML',
      run: async () => {
        if (!doc.path) return;
        const ok = await copyText(renderMarkdown(doc.content));
        toast(ok ? '已复制 HTML' : '复制失败');
      },
    },
  ];
  openCommandPalette({ commands });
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
      editorStates.clear();
      await loadVault(activeVault());
    },
    onVaultDeleted: async () => {
      await store.detachDoc();
      editorStates.clear();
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
        if (!s) return;
        if (s.activePath) s.activePath = remap(s.activePath);
        if (Array.isArray(s.tabs)) s.tabs.forEach((t) => { t.path = remap(t.path); });
      });
      await store.detachDoc();
      editorStates.clear();
      await loadVault(activeVault());
    },
    onTrashRestored: async (path) => {
      await refreshIndex({ vault: activeVault(), force: true });
      await refreshTree();
      toast('已恢复：' + (toVaultRel(path) || path));
    },
  });
}

// --- Keyboard shortcuts --------------------------------------------------

function isOverlayOpen() {
  return !!document.querySelector('.modal-backdrop, .palette-backdrop');
}

function handleGlobalKeydown(e) {
  const mod = e.metaKey || e.ctrlKey;
  if (!mod) {
    if (e.key === 'Escape' && isOverlayOpen()) closeAnyPalette();
    return;
  }
  if (e.defaultPrevented) return;
  const key = e.key.toLowerCase();
  if (key === 's') {
    e.preventDefault();
    void flush();
    return;
  }
  if (isOverlayOpen()) return;
  const shift = e.shiftKey;
  if (key === 'p' && shift) { e.preventDefault(); openCommandPaletteUi(); return; }
  if (key === 'p') { e.preventDefault(); openQuickSwitcherUi(); return; }
  if (key === 'f' && shift) { e.preventDefault(); if (searchPanel) searchPanel.toggle(); return; }
  if (key === 'f') {
    e.preventDefault();
    if (editor) { editor.focus(); editor.openSearch(); }
    return;
  }
  if (key === 'n') { e.preventDefault(); void createNoteInCurrentFolder(); return; }
  if (key === 'w') { e.preventDefault(); if (doc.path) void closeTabByPath(doc.path); return; }
  if (key === 'e') { e.preventDefault(); toggleEditPreview(); return; }
  if (key === '\\') { e.preventDefault(); els.treePane.classList.toggle('hidden'); return; }
  if (key === '[') { e.preventDefault(); void goBack(); return; }
  if (key === ']') { e.preventDefault(); void goForward(); return; }
}

const editorKeymap = [
  { key: 'Mod-s', run: () => { void flush(); return true; } },
  { key: 'Mod-e', run: () => { toggleEditPreview(); return true; } },
  { key: 'Mod-p', run: () => { openQuickSwitcherUi(); return true; } },
  { key: 'Mod-Shift-p', run: () => { openCommandPaletteUi(); return true; } },
  { key: 'Mod-Shift-f', run: () => { if (searchPanel) searchPanel.toggle(); return true; } },
  { key: 'Mod-n', run: () => { void createNoteInCurrentFolder(); return true; } },
  { key: 'Mod-w', run: () => { if (doc.path) void closeTabByPath(doc.path); return true; } },
  { key: 'Mod-[', run: () => { void goBack(); return true; } },
  { key: 'Mod-]', run: () => { void goForward(); return true; } },
];

// --- Boot ----------------------------------------------------------------

async function boot() {
  const hostCtx = await fetchHostContext();
  if (hostCtx && hostCtx.theme) setTheme(hostCtx.theme);
  onHostInit((msg) => {
    if (msg.theme) setTheme(msg.theme);
  });

  await loadWorkspace();
  await ensureRegistry();
  await loadTrash();
  await loadCollections();
  hostSlot = (hostCtx && hostCtx.slot) || 'workbench_tab';

  updateVaultChrome();

  editor = createEditor({
    parent: els.editorHost,
    initialDoc: '',
    onChange: handleEditorChange,
    extraKeymap: editorKeymap,
    getNotes: () => {
      const vault = activeVault();
      return Object.keys((getIndex(vault) || { files: {} }).files).map((rel) => ({
        label: stripMd(basename(rel)),
        detail: rel,
      }));
    },
    getTags: () => Object.keys(tagIndex(activeVault())),
    placeholderText: '# 开始写 Markdown…',
  });
  editor.setTheme(currentTheme === 'dark');

  searchPanel = createSearchPanel({
    els,
    onOpen: (path, line, col) => { void navigate(path, { line, col }); },
    onFilesChanged: () => refreshAfterExternalChange(),
    beforeMutate: async () => {
      if (doc.conflict) {
        toast('当前笔记有未解决的冲突，请先在冲突栏处理', 'error');
        return false;
      }
      await flush();
      return true;
    },
    toast,
  });

  initSidePanel({
    getDoc: () => ({ path: doc.path, content: doc.content }),
    resolve: (target) => resolveWikilink(target, doc.path),
    toScopePath: (rel) => toScope(rel, activeVault()),
    onJumpLine: (line) => {
      if (!editor) return;
      if (currentMode === 'preview') setMode('split');
      editor.setCursor(line, 0);
    },
    onOpenNote: (scopePath) => { void navigate(scopePath); },
    onOpenWikilink: (target, heading) => { void openWikilink(target, heading); },
    onEditContent: (next) => { if (editor) editor.setValue(next); },
    toast,
  }, els);

  initTree({
    onOpenNote: (scopePath) => { void navigate(scopePath); },
    onCreateNote: (dirRel, name) => handleCreateNote(dirRel, name),
    onCreateFolder: (dirRel, name) => handleCreateFolder(dirRel, name),
    onRename: (scopePath, name, kind) => handleRename(scopePath, name, kind),
    onDelete: (scopePath, kind) => handleDelete(scopePath, kind),
    onSearch: (query) => searchInVault(query),
    onMove: (scopePath, targetDirRel, kind) => handleMove(scopePath, targetDirRel, kind),
    isFavorite: (scopePath) => isFavorite(scopePath),
    onToggleFavorite: async (scopePath) => {
      const fav = await toggleFavorite(scopePath);
      toast(fav ? '已收藏' : '已取消收藏');
    },
    onCollapsedChange: (list) => {
      const vault = activeVault();
      workspace.ui.collapsed[vault.id] = list;
      scheduleWorkspaceSave();
    },
    onToast: (msg) => toast(msg),
  }, els);

  els.toggleTreeBtn.addEventListener('click', () => {
    els.treePane.classList.toggle('hidden');
  });

  els.modeGroup.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.getAttribute('data-mode')));
  });

  els.vaultBtn.addEventListener('click', openVaults);
  els.vaultManageBtn.addEventListener('click', openVaults);
  els.quickSwitchBtn.addEventListener('click', openQuickSwitcherUi);
  els.globalSearchBtn.addEventListener('click', () => searchPanel && searchPanel.toggle());
  els.navBackBtn.addEventListener('click', () => { void goBack(); });
  els.navForwardBtn.addEventListener('click', () => { void goForward(); });

  els.insertChatBtn.addEventListener('click', async () => {
    if (!doc.path) return;
    await flush();
    const excerpt = doc.content.length > 1800 ? doc.content.slice(0, 1800) + '\n...' : doc.content;
    const rel = toVaultRel(doc.path) || doc.path;
    const text = `[Note: ${rel}]\n\`\`\`markdown\n${excerpt}\n\`\`\``;
    insertToChat(text);
  });

  window.addEventListener('keydown', handleGlobalKeydown);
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
