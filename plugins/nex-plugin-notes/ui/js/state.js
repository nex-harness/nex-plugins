// Workspace state persisted in host KV.
//
// Shape (version 2):
// {
//   activeVaultId: string,
//   vaults: [{ id, name, dir, createdAt }],   // dir is scope-relative ("" = scope root)
//   ui: { collapsed: { [vaultId]: string[] } },
//   sessions: { [vaultId]: { activePath, mode } }
// }

import { kv } from './fs.js';

export const WORKSPACE_KEY = 'notes.workspace.v2';

const DEFAULT_VAULT = {
  id: 'default',
  name: '主 Vault',
  dir: '',
  createdAt: 0,
};

export const workspace = {
  version: 2,
  activeVaultId: DEFAULT_VAULT.id,
  vaults: [DEFAULT_VAULT],
  ui: { collapsed: {} },
  sessions: {},
};

let saveTimer = null;
let saving = null;

function normalizeWorkspace(raw) {
  const next = {
    version: 2,
    activeVaultId: DEFAULT_VAULT.id,
    vaults: [],
    ui: { collapsed: {} },
    sessions: {},
  };
  if (!raw || typeof raw !== 'object') {
    next.vaults = [DEFAULT_VAULT];
    return next;
  }
  if (Array.isArray(raw.vaults)) {
    const seen = new Set();
    raw.vaults.forEach((v) => {
      if (!v || typeof v !== 'object') return;
      const id = String(v.id || '').trim();
      const dir = String(v.dir || '').replace(/^\/+|\/+$/g, '');
      if (!id || seen.has(id)) return;
      seen.add(id);
      next.vaults.push({
        id,
        name: String(v.name || id),
        dir,
        createdAt: Number(v.createdAt) || 0,
      });
    });
  }
  if (!next.vaults.some((v) => v.id === DEFAULT_VAULT.id)) next.vaults.unshift(DEFAULT_VAULT);
  next.activeVaultId = next.vaults.some((v) => v.id === raw.activeVaultId)
    ? raw.activeVaultId
    : DEFAULT_VAULT.id;
  if (raw.ui && typeof raw.ui === 'object') {
    if (raw.ui.collapsed && typeof raw.ui.collapsed === 'object') {
      Object.keys(raw.ui.collapsed).forEach((vaultId) => {
        const list = raw.ui.collapsed[vaultId];
        if (Array.isArray(list)) next.ui.collapsed[vaultId] = list.map(String);
      });
    }
    if (raw.ui.sidePanel && typeof raw.ui.sidePanel === 'object') {
      next.ui.sidePanel = {
        open: !!raw.ui.sidePanel.open,
        tab: typeof raw.ui.sidePanel.tab === 'string' ? raw.ui.sidePanel.tab : 'outline',
      };
    }
  }
  if (raw.sessions && typeof raw.sessions === 'object') {
    Object.keys(raw.sessions).forEach((vaultId) => {
      const s = raw.sessions[vaultId];
      if (!s || typeof s !== 'object') return;
      const tabs = Array.isArray(s.tabs)
        ? s.tabs
            .filter((t) => t && typeof t.path === 'string' && t.path)
            .map((t) => ({
              path: t.path,
              cursor: t.cursor && typeof t.cursor.line === 'number'
                ? { line: t.cursor.line, ch: t.cursor.ch || 0 }
                : null,
            }))
        : [];
      next.sessions[vaultId] = {
        activePath: typeof s.activePath === 'string' ? s.activePath : '',
        mode: typeof s.mode === 'string' ? s.mode : '',
        tabs,
      };
    });
  }
  return next;
}

export async function loadWorkspace() {
  let raw = null;
  try {
    raw = await kv.get(WORKSPACE_KEY);
  } catch (err) {
    console.warn('[notes] failed to load workspace state', err);
  }
  const next = normalizeWorkspace(raw);
  workspace.activeVaultId = next.activeVaultId;
  workspace.vaults = next.vaults;
  workspace.ui = next.ui;
  workspace.sessions = next.sessions;
  return workspace;
}

export function scheduleWorkspaceSave(delay = 400) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveWorkspaceNow();
  }, delay);
}

export async function saveWorkspaceNow() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (saving) {
    try { await saving; } catch (_) { /* previous failure is surfaced by caller */ }
  }
  const payload = {
    version: 2,
    activeVaultId: workspace.activeVaultId,
    vaults: workspace.vaults,
    ui: workspace.ui,
    sessions: workspace.sessions,
  };
  saving = kv.set(WORKSPACE_KEY, payload).catch((err) => {
    console.warn('[notes] failed to persist workspace state', err);
  });
  await saving;
  saving = null;
}
