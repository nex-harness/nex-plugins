// Vault switcher + trash management modal.

import {
  closeModal,
  confirmModal,
  copyText,
  formatDateTime,
  h,
  icon,
  openModal,
  promptModal,
} from './dom.js';
import { activeVault, createVault, deleteVault, renameVault, vaultStorageHint, vaultStoragePath } from './vaults.js';
import { emptyTrash, listTrash, loadTrash, purgeTrashEntry, restoreTrashEntry } from './trash.js';
import { workspace, saveWorkspaceNow } from './state.js';

let ctx = {};

export async function openVaultModal(options = {}) {
  ctx = options || {};
  await loadTrash();
  renderVaultModal();
}

function renderVaultModal() {
  const body = h('div', { class: 'vault-modal' });
  const current = activeVault();

  body.appendChild(h('div', { class: 'vault-current' },
    h('div', { class: 'vault-current-head' },
      h('span', { class: 'vault-badge', text: icon('vault') }),
      h('div', { class: 'vault-current-titles' },
        h('div', { class: 'vault-current-name', text: current.name }),
        h('div', { class: 'vault-current-path mono', text: vaultStorageHint(current) }),
      ),
    ),
    h('div', { class: 'vault-hint', text: '实际位置：Nex 数据目录下的 plugin_data/notes/。桌面端默认 ~/.nex-desktop，服务端默认 ~/.nex-server（可用 -data-dir 覆盖）。' }),
    h('div', { class: 'vault-current-actions' },
      h('button', {
        class: 'btn small',
        text: '复制存储路径',
        onclick: async () => {
          const ok = await copyText(vaultStorageHint(current));
          if (ctx.onToast) ctx.onToast(ok ? '已复制存储路径' : '复制失败');
        },
      }),
    ),
  ));

  body.appendChild(h('div', { class: 'section-title', text: '所有 Vault' }));

  const list = h('div', { class: 'vault-list' });
  workspace.vaults.forEach((vault) => {
    const isActive = vault.id === workspace.activeVaultId;
    const row = h('div', { class: `vault-row${isActive ? ' active' : ''}` },
      h('div', { class: 'vault-row-main' },
        h('div', { class: 'vault-row-name', text: vault.name + (isActive ? ' · 当前' : '') }),
        h('div', { class: 'vault-row-path mono', text: vaultStoragePath(vault) }),
      ),
      h('div', { class: 'vault-row-actions' },
        isActive
          ? null
          : h('button', {
              class: 'btn small primary-btn',
              text: '切换',
              onclick: async () => {
                await saveWorkspaceNow();
                if (ctx.onSwitch) {
                  const ok = await ctx.onSwitch(vault.id);
                  if (ok === false) return;
                }
                renderVaultModal();
              },
            }),
        h('button', {
          class: 'btn small',
          text: '重命名',
          onclick: async () => {
            const name = await promptModal({
              title: '重命名 Vault',
              label: vaultStoragePath(vault),
              value: vault.name,
              confirmLabel: '保存',
              validate: (val) => (val ? null : '名称不能为空'),
            });
            if (!name) return;
            try {
              if (ctx.onBeforeVaultChange) {
                const ok = await ctx.onBeforeVaultChange();
                if (ok === false) return;
              }
              const res = await renameVault(vault.id, name);
              await renderAndKeepOpen();
              if (ctx.onVaultRenamed) await ctx.onVaultRenamed(vault.id, res.oldDir, res.newDir);
            } catch (err) {
              if (ctx.onToast) ctx.onToast('重命名失败：' + err.message);
            }
          },
        }),
        vault.dir
          ? h('button', {
              class: 'btn small danger-btn',
              text: '删除',
              onclick: async () => {
                const ok = await confirmModal({
                  title: '删除 Vault',
                  message: `将 Vault「${vault.name}」整体移到回收站？其中的笔记可用回收站恢复。`,
                  confirmLabel: '移到回收站',
                  danger: true,
                });
                if (!ok) return;
                try {
                  if (ctx.onBeforeVaultChange) {
                    const canProceed = await ctx.onBeforeVaultChange();
                    if (canProceed === false) return;
                  }
                  await deleteVault(vault.id);
                  await loadTrash();
                  if (ctx.onVaultDeleted) await ctx.onVaultDeleted(vault.id);
                  await renderAndKeepOpen();
                } catch (err) {
                  if (ctx.onToast) ctx.onToast('删除失败：' + err.message);
                }
              },
            })
          : null,
      ),
    );
    list.appendChild(row);
  });
  body.appendChild(list);

  body.appendChild(h('div', { class: 'vault-create-row' },
    h('button', {
      class: 'btn small primary-btn',
      text: '＋ 新建 Vault',
      onclick: async () => {
        const name = await promptModal({
          title: '新建 Vault',
          label: '会在 Nex 数据目录的 plugin_data/notes/ 下创建同名文件夹',
          placeholder: '例如：工作、读书笔记',
          confirmLabel: '创建',
          validate: (val) => (val ? null : '名称不能为空'),
        });
        if (!name) return;
        try {
          if (ctx.onBeforeVaultChange) {
            const ok = await ctx.onBeforeVaultChange();
            if (ok === false) return;
          }
          const rootNames = (ctx.rootNames && ctx.rootNames()) || [];
          const vault = await createVault(name, rootNames);
          if (ctx.onVaultCreated) await ctx.onVaultCreated(vault);
          await renderAndKeepOpen();
        } catch (err) {
          if (ctx.onToast) ctx.onToast('创建失败：' + err.message);
        }
      },
    }),
  ));

  // --- Trash ---
  const trash = listTrash();
  body.appendChild(h('div', { class: 'section-title' },
    h('span', { text: `回收站（${trash.length}）` }),
    trash.length
      ? h('button', {
          class: 'link-btn',
          text: '清空',
          onclick: async () => {
            const ok = await confirmModal({
              title: '清空回收站',
              message: `彻底删除回收站中的 ${trash.length} 项？该操作不可恢复。`,
              confirmLabel: '清空',
              danger: true,
            });
            if (!ok) return;
            await emptyTrash();
            await renderAndKeepOpen();
          },
        })
      : null,
  ));
  if (!trash.length) {
    body.appendChild(h('div', { class: 'vault-hint', text: '回收站是空的。删除的笔记会先移动到这里（保存在 plugin_data/notes/.trash/，不参与同步）。' }));
  } else {
    const trashList = h('div', { class: 'trash-list' });
    trash.slice(0, 50).forEach((entry) => {
      trashList.appendChild(h('div', { class: 'trash-row' },
        h('div', { class: 'trash-row-main' },
          h('div', { class: 'trash-row-name', text: entry.name }),
          h('div', { class: 'trash-row-meta', text: `${entry.originalPath} · ${formatDateTime(entry.deletedAt)}` }),
        ),
        h('div', { class: 'trash-row-actions' },
          h('button', {
            class: 'btn small',
            text: '恢复',
            onclick: async () => {
              try {
                const res = await restoreTrashEntry(entry.id);
                if (entry.kind === 'vault') {
                  const dir = entry.originalPath;
                  if (!workspace.vaults.some((v) => v.dir === dir)) {
                    let id = `v_${dir}`;
                    while (workspace.vaults.some((v) => v.id === id)) {
                      id = `v_${dir}_${Math.random().toString(36).slice(2, 6)}`;
                    }
                    workspace.vaults.push({ id, name: dir, dir, createdAt: Date.now() });
                    await saveWorkspaceNow();
                  }
                }
                if (ctx.onTrashRestored) await ctx.onTrashRestored(res.path);
                await renderAndKeepOpen();
              } catch (err) {
                if (ctx.onToast) ctx.onToast('恢复失败：' + err.message);
              }
            },
          }),
          h('button', {
            class: 'btn small danger-btn',
            text: '彻底删除',
            onclick: async () => {
              await purgeTrashEntry(entry.id);
              await renderAndKeepOpen();
            },
          }),
        ),
      ));
    });
    body.appendChild(trashList);
  }

  openModal({
    title: 'Vault 与回收站',
    subtitle: '选择笔记库位置、切换 Vault 或恢复已删除的笔记',
    width: 620,
    body,
    footer: [h('button', { class: 'btn', text: '完成', onclick: closeModal })],
  });
}

async function renderAndKeepOpen() {
  closeModal();
  renderVaultModal();
}
