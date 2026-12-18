// Vault registry: a vault is a directory inside the plugin's fs scope.
// The default vault maps to the scope root (""), so existing notes keep working.

import { fs, kv, joinPath, normalizePath, sanitizeFileName, slugify } from './fs.js';
import { workspace, scheduleWorkspaceSave, saveWorkspaceNow } from './state.js';
import { moveToTrash } from './trash.js';

export const VAULT_ROOT_LABEL = 'plugin_data/notes';
export const VAULT_STORAGE_HINT =
  'Nex 数据目录下的 plugin_data/notes/。桌面端默认 ~/.nex-desktop，服务端默认 ~/.nex-server，可用 -data-dir 覆盖。';

export function activeVault() {
  return workspace.vaults.find((v) => v.id === workspace.activeVaultId) || workspace.vaults[0];
}

export function findVault(id) {
  return workspace.vaults.find((v) => v.id === id) || null;
}

export function vaultPrefix(vault = activeVault()) {
  return vault && vault.dir ? normalizePath(vault.dir) + '/' : '';
}

/** Scope-relative path for a vault-relative path. */
export function toScope(vaultRel, vault = activeVault()) {
  return joinPath(vaultPrefix(vault), normalizePath(vaultRel));
}

/** Vault-relative path, or null when the scope path is outside the active vault. */
export function toVaultRel(scopePath, vault = activeVault()) {
  const norm = normalizePath(scopePath);
  const prefix = vaultPrefix(vault);
  if (!prefix) return norm;
  if (norm === prefix.replace(/\/$/, '')) return '';
  if (!norm.startsWith(prefix)) return null;
  return norm.slice(prefix.length);
}

/** Human readable storage location for a vault. */
export function vaultStoragePath(vault) {
  const dir = vault && vault.dir ? normalizePath(vault.dir) : '';
  return `${VAULT_ROOT_LABEL}/${dir ? dir + '/' : ''}`;
}

/** Full-ish path hint (still relative to the Nex data dir). */
export function vaultStorageHint(vault) {
  return `<Nex 数据目录>/${vaultStoragePath(vault)}`;
}

export async function setActiveVault(id) {
  if (!findVault(id)) return;
  workspace.activeVaultId = id;
  scheduleWorkspaceSave();
}

export async function createVault(name, existingRootNames = []) {
  const clean = sanitizeFileName(name);
  if (!clean) throw new Error('Vault 名称不能为空');
  const baseDir = slugify(clean) || 'vault';
  const takenDirs = new Set(
    workspace.vaults.map((v) => (v.dir || '').toLowerCase()).filter(Boolean),
  );
  existingRootNames.forEach((n) => takenDirs.add(String(n).toLowerCase()));
  let dir = baseDir;
  let n = 2;
  while (takenDirs.has(dir.toLowerCase())) {
    dir = `${baseDir}-${n}`;
    n += 1;
  }
  let id = `v_${dir}`;
  while (workspace.vaults.some((v) => v.id === id)) {
    id = `v_${dir}_${Math.random().toString(36).slice(2, 6)}`;
  }
  await fs.createFolder(dir);
  const welcomePath = joinPath(dir, 'Welcome.md');
  try {
    await fs.write(
      welcomePath,
      `# ${clean}\n\n这是新的 Vault。\n\n- 用 \`[[笔记名]]\` 建立双链\n- 在左上角切换 Vault 或查看存储位置\n`,
    );
  } catch (err) {
    console.warn('[notes] failed to write vault welcome note', err);
  }
  const vault = { id, name: clean, dir, createdAt: Date.now() };
  workspace.vaults.push(vault);
  workspace.activeVaultId = id;
  await saveWorkspaceNow();
  return vault;
}

export async function renameVault(id, newName) {
  const vault = findVault(id);
  if (!vault) throw new Error('Vault 不存在');
  const clean = sanitizeFileName(newName);
  if (!clean) throw new Error('Vault 名称不能为空');
  const oldDir = vault.dir;
  let newDir = vault.dir;
  if (vault.dir) {
    // Rename the backing directory too, keeping it in sync with the name where possible.
    const desiredDir = slugify(clean) || vault.dir;
    if (desiredDir !== vault.dir && !workspace.vaults.some((v) => v !== vault && v.dir === desiredDir)) {
      try {
        await fs.rename(vault.dir, desiredDir);
        vault.dir = desiredDir;
        newDir = desiredDir;
      } catch (err) {
        console.warn('[notes] failed to rename vault directory', err);
      }
    }
  }
  vault.name = clean;
  await saveWorkspaceNow();
  return { vault, oldDir, newDir };
}

export async function deleteVault(id) {
  const vault = findVault(id);
  if (!vault) throw new Error('Vault 不存在');
  if (!vault.dir) throw new Error('默认 Vault 不能删除（可将其中的笔记单独删除）');
  await moveToTrash(vault.dir, 'vault');
  workspace.vaults = workspace.vaults.filter((v) => v.id !== id);
  delete workspace.ui.collapsed[id];
  delete workspace.sessions[id];
  if (workspace.activeVaultId === id) {
    workspace.activeVaultId = workspace.vaults[0].id;
  }
  await saveWorkspaceNow();
  return vault;
}

/** Migrate a pre-vault workspace (root-level notes) without moving files. */
export async function ensureRegistry() {
  const hasDefault = workspace.vaults.some((v) => v.id === 'default');
  if (!hasDefault) {
    workspace.vaults.unshift({ id: 'default', name: '主 Vault', dir: '', createdAt: 0 });
    await saveWorkspaceNow();
  }
}

export function isVaultDir(vault, scopePath) {
  if (!vault.dir) return false;
  const dir = normalizePath(vault.dir);
  return normalizePath(scopePath) === dir || normalizePath(scopePath).startsWith(dir + '/');
}

/** Top-level directories owned by OTHER vaults (excluded from the root vault). */
export function otherVaultDirs(vault = activeVault()) {
  return workspace.vaults
    .filter((v) => v.id !== vault.id && v.dir)
    .map((v) => normalizePath(v.dir).split('/')[0])
    .filter(Boolean);
}

export function isInOtherVault(scopePath, vault = activeVault()) {
  const first = normalizePath(scopePath).split('/')[0];
  return otherVaultDirs(vault).some((dir) => dir.toLowerCase() === first.toLowerCase());
}

export function vaultRelativeTree(tree, vault = activeVault()) {
  if (!vault.dir) {
    const excluded = new Set(otherVaultDirs(vault).map((d) => d.toLowerCase()));
    return (tree || []).filter((entry) => !(entry.is_dir && excluded.has(String(entry.name).toLowerCase())));
  }
  const wanted = normalizePath(vault.dir);
  const find = (entries) => {
    for (const entry of entries || []) {
      if (!entry.is_dir) continue;
      if (normalizePath(entry.path) === wanted) return entry.children || [];
      if (wanted.startsWith(normalizePath(entry.path) + '/')) {
        const nested = find(entry.children || []);
        if (nested) return nested;
      }
    }
    return null;
  };
  return find(tree || []) || [];
}
