// Multi-tab workspace: persisted per vault in workspace.sessions[vaultId].
// Session shape: { activePath, mode, tabs: [{ path }] }

import { basename, stripMd } from './fs.js';
import { clear, h } from './dom.js';
import { scheduleWorkspaceSave, workspace } from './state.js';

export function ensureSession(vaultId) {
  if (!workspace.sessions[vaultId]) {
    workspace.sessions[vaultId] = { activePath: '', mode: '', tabs: [] };
  }
  const s = workspace.sessions[vaultId];
  if (!Array.isArray(s.tabs)) {
    s.tabs = s.activePath ? [{ path: s.activePath }] : [];
  } else {
    s.tabs = s.tabs
      .filter((t) => t && typeof t.path === 'string' && t.path)
      .map((t) => ({
        path: t.path,
        cursor: t.cursor && typeof t.cursor.line === 'number' ? { line: t.cursor.line, ch: t.cursor.ch || 0 } : null,
      }));
  }
  return s;
}

export function setTabCursor(vaultId, path, cursor) {
  const s = ensureSession(vaultId);
  const tab = s.tabs.find((t) => t.path === path);
  if (!tab || !cursor) return;
  tab.cursor = { line: cursor.line, ch: cursor.ch || 0 };
  scheduleWorkspaceSave();
}

export function getTabCursor(vaultId, path) {
  const s = ensureSession(vaultId);
  const tab = s.tabs.find((t) => t.path === path);
  return tab ? tab.cursor || null : null;
}

export function getTabs(vaultId) {
  return ensureSession(vaultId).tabs;
}

export function openTab(vaultId, path) {
  const s = ensureSession(vaultId);
  if (!s.tabs.some((t) => t.path === path)) {
    s.tabs.push({ path });
  }
  s.activePath = path;
  scheduleWorkspaceSave();
  return s.tabs;
}

export function closeTab(vaultId, path) {
  const s = ensureSession(vaultId);
  const idx = s.tabs.findIndex((t) => t.path === path);
  if (idx < 0) return { closed: false, nextPath: s.activePath };
  s.tabs.splice(idx, 1);
  let nextPath = s.activePath;
  if (s.activePath === path) {
    const candidate = s.tabs[idx] || s.tabs[idx - 1] || null;
    nextPath = candidate ? candidate.path : '';
    s.activePath = nextPath;
  }
  scheduleWorkspaceSave();
  return { closed: true, nextPath };
}

export function setActiveTab(vaultId, path) {
  const s = ensureSession(vaultId);
  s.activePath = path || '';
  scheduleWorkspaceSave();
}

export function removeTabsUnder(vaultId, scopePath, kind) {
  const s = ensureSession(vaultId);
  const hit = (p) => p === scopePath || (kind === 'dir' && p.startsWith(scopePath + '/'));
  s.tabs = s.tabs.filter((t) => !hit(t.path));
  if (s.activePath && hit(s.activePath)) s.activePath = '';
  scheduleWorkspaceSave();
}

export function remapTabsUnder(vaultId, oldPath, newPath, kind) {
  const s = ensureSession(vaultId);
  const remap = (p) => {
    if (p === oldPath) return newPath;
    if (kind === 'dir' && p.startsWith(oldPath + '/')) return newPath + p.slice(oldPath.length);
    return p;
  };
  s.tabs.forEach((t) => { t.path = remap(t.path); });
  if (s.activePath) s.activePath = remap(s.activePath);
  scheduleWorkspaceSave();
}

export function renderTabs(container, { vaultId, activePath, dirtyPath, onSelect, onClose, onNew }) {
  if (!container) return;
  clear(container);
  const tabs = getTabs(vaultId);
  container.classList.toggle('hidden', tabs.length === 0);
  tabs.forEach((tab) => {
    const isActive = tab.path === activePath;
    const title = stripMd(basename(tab.path));
    const item = h('div', {
      class: `tab-item${isActive ? ' active' : ''}${tab.path === dirtyPath ? ' dirty' : ''}`,
      title: tab.path,
      role: 'tab',
      'aria-selected': isActive ? 'true' : 'false',
      onclick: () => onSelect(tab.path),
      onmousedown: (e) => {
        if (e.button === 1) { e.preventDefault(); onClose(tab.path); }
      },
    },
    h('span', { class: 'tab-dot', text: tab.path === dirtyPath ? '●' : '' }),
    h('span', { class: 'tab-title', text: title }),
    h('button', {
      class: 'tab-close',
      title: '关闭标签页 (⌘W)',
      text: '✕',
      onclick: (e) => {
        e.stopPropagation();
        onClose(tab.path);
      },
    }));
    container.appendChild(item);
  });
  container.appendChild(h('button', {
    class: 'tab-new',
    title: '新建笔记 (⌘N)',
    text: '＋',
    onclick: () => onNew(),
  }));
}
