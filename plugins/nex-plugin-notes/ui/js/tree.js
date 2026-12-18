// File tree sidebar: collapsible folders, context menu, inline rename, search.

import {
  clear,
  confirmModal,
  copyText,
  h,
  icon,
  openContextMenu,
  promptModal,
} from './dom.js';

let cfg = {
  onOpenNote: async () => {},
  onCreateNote: async () => {},
  onCreateFolder: async () => {},
  onRename: async () => {},
  onDelete: async () => {},
  onSearch: async () => [],
  onMove: async () => {},
  isFavorite: () => false,
  onToggleFavorite: async () => {},
};

let els = {};
let treeData = [];
let collapsed = new Set();
let activeScopePath = '';
let searchQuery = '';
let searchHits = [];
let searchSeq = 0;
let searchTimer = null;

export function initTree(options, elements) {
  cfg = { ...cfg, ...options };
  els = elements;

  els.newNoteBtn.addEventListener('click', () => promptNew('note', ''));
  els.newFolderBtn.addEventListener('click', () => promptNew('folder', ''));

  // Dropping on empty tree space moves to the vault root.
  els.treeList.addEventListener('dragover', (e) => {
    if (e.target === els.treeList) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
    }
  });
  els.treeList.addEventListener('drop', async (e) => {
    if (e.target !== els.treeList) return;
    e.preventDefault();
    await handleDrop(e, '');
  });

  els.searchInput.addEventListener('input', () => {
    searchQuery = els.searchInput.value.trim();
    if (searchTimer) clearTimeout(searchTimer);
    if (!searchQuery) {
      searchHits = [];
      render();
      return;
    }
    searchTimer = setTimeout(runSearch, 180);
  });
}

async function runSearch() {
  const seq = ++searchSeq;
  try {
    const hits = await cfg.onSearch(searchQuery);
    if (seq !== searchSeq) return;
    searchHits = hits || [];
  } catch (err) {
    if (seq !== searchSeq) return;
    searchHits = [];
    console.warn('[notes] search failed', err);
  }
  render();
}

export function setTree(entries) {
  treeData = entries || [];
  render();
}

export function setCollapsed(list) {
  collapsed = new Set(list || []);
}

export function getCollapsed() {
  return Array.from(collapsed);
}

export function setActive(scopePath) {
  activeScopePath = scopePath || '';
  render();
}

export function refreshRender() {
  render();
}

async function promptNew(kind, dirRel) {
  if (kind === 'note') {
    const name = await promptModal({
      title: '新建笔记',
      label: dirRel ? `位置：${dirRel}/` : '位置：Vault 根目录',
      placeholder: '笔记名称（无需 .md）',
      confirmLabel: '创建',
      validate: (v) => (v ? null : '请输入名称'),
    });
    if (!name) return;
    await cfg.onCreateNote(dirRel, name);
    return;
  }
  const name = await promptModal({
    title: '新建文件夹',
    label: dirRel ? `位置：${dirRel}/` : '位置：Vault 根目录',
    placeholder: '文件夹名称',
    confirmLabel: '创建',
    validate: (v) => (v ? null : '请输入名称'),
  });
  if (!name) return;
  await cfg.onCreateFolder(dirRel, name);
}

function toggleDir(rel) {
  if (collapsed.has(rel)) collapsed.delete(rel);
  else collapsed.add(rel);
  render();
  if (cfg.onCollapsedChange) cfg.onCollapsedChange(getCollapsed());
}

function buildRow({ kind, rel, scopePath, name, depth, hasChildren, isOpen }) {
  const row = h('div', {
    class: `tree-item${scopePath && scopePath === activeScopePath ? ' active' : ''}`,
    style: `padding-left:${8 + depth * 14}px`,
    dataset: { path: scopePath || rel || '', kind },
    title: scopePath || rel,
  });

  if (kind === 'dir') {
    row.appendChild(h('span', { class: 'tree-caret', text: isOpen ? icon('chevronDown') : icon('chevronRight') }));
    row.appendChild(h('span', { class: 'tree-icon', text: isOpen ? icon('folderOpen') : icon('folder') }));
  } else {
    row.appendChild(h('span', { class: 'tree-caret empty' }));
    row.appendChild(h('span', { class: 'tree-icon', text: icon('file') }));
  }
  row.appendChild(h('span', { class: 'tree-label', text: name }));

  const moreBtn = h('button', {
    class: 'tree-more',
    title: '操作',
    text: icon('more'),
    onclick: (e) => {
      e.stopPropagation();
      const rect = moreBtn.getBoundingClientRect();
      openRowMenu(kind, rel, scopePath, rect.right, rect.bottom);
    },
  });
  row.appendChild(moreBtn);

  if (kind === 'dir') {
    row.addEventListener('click', () => toggleDir(rel));
  } else {
    row.addEventListener('click', () => cfg.onOpenNote(scopePath));
  }
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openRowMenu(kind, rel, scopePath, e.clientX, e.clientY);
  });

  row.draggable = true;
  row.addEventListener('dragstart', (e) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', JSON.stringify({ kind, rel, scopePath }));
    row.classList.add('dragging');
  });
  row.addEventListener('dragend', () => row.classList.remove('dragging'));
  if (kind === 'dir') {
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      row.classList.add('drop-target');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
    row.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      row.classList.remove('drop-target');
      await handleDrop(e, rel);
    });
  }
  return row;
}

async function handleDrop(e, targetDirRel) {
  let payload = null;
  try {
    payload = JSON.parse(e.dataTransfer.getData('text/plain') || 'null');
  } catch (_) {
    payload = null;
  }
  if (!payload || !payload.scopePath) return;
  if (payload.kind === 'dir' && (targetDirRel === payload.rel || targetDirRel.startsWith(payload.rel + '/'))) return;
  await cfg.onMove(payload.scopePath, targetDirRel, payload.kind);
}

function openRowMenu(kind, rel, scopePath, x, y) {
  const dirRel = kind === 'dir' ? rel : dirOf(rel);
  const items = [
    ...(kind === 'dir'
      ? [
          { label: '新建笔记', onSelect: () => promptNew('note', dirRel) },
          { label: '新建文件夹', onSelect: () => promptNew('folder', dirRel) },
          '-',
        ]
      : [
          { label: '打开', onSelect: () => cfg.onOpenNote(scopePath) },
          { label: cfg.isFavorite(scopePath) ? '取消收藏' : '收藏', onSelect: () => cfg.onToggleFavorite(scopePath) },
          '-',
        ]),
    {
      label: '重命名…',
      onSelect: async () => {
        const next = await promptModal({
          title: '重命名',
          label: scopePath,
          value: baseName(rel),
          confirmLabel: '重命名',
          validate: (v) => {
            if (!v) return '请输入名称';
            if (/[\\/:*?"<>|]/.test(v)) return '名称不能包含 \\ / : * ? " < > |';
            return null;
          },
        });
        if (!next || next === baseName(rel)) return;
        await cfg.onRename(scopePath, next, kind);
      },
    },
    {
      label: '删除',
      danger: true,
      onSelect: async () => {
        const ok = await confirmModal({
          title: '移到回收站',
          message: `将「${rel}」${kind === 'dir' ? '（含其中所有笔记）' : ''}移到回收站？可在「Vault 与回收站」中恢复。`,
          confirmLabel: '移到回收站',
          danger: true,
        });
        if (!ok) return;
        await cfg.onDelete(scopePath, kind);
      },
    },
    '-',
    {
      label: '复制相对路径',
      onSelect: async () => {
        await copyText(rel);
        if (cfg.onToast) cfg.onToast('已复制路径');
      },
    },
  ];
  openContextMenu(x, y, items);
}

function dirOf(rel) {
  const idx = rel.lastIndexOf('/');
  return idx < 0 ? '' : rel.slice(0, idx);
}

function baseName(rel) {
  const idx = rel.lastIndexOf('/');
  return idx < 0 ? rel : rel.slice(idx + 1);
}

function render() {
  if (!els.treeList) return;
  clear(els.treeList);

  if (searchQuery) {
    if (!searchHits.length) {
      els.treeList.appendChild(h('div', { class: 'tree-empty', text: '没有匹配结果' }));
      return;
    }
    searchHits.forEach((hit) => {
      const row = h('div', {
        class: `tree-item search-hit${hit.path === activeScopePath ? ' active' : ''}`,
        onclick: () => cfg.onOpenNote(hit.path),
        title: hit.path,
      },
      h('span', { class: 'tree-icon', text: icon('file') }),
      h('span', { class: 'tree-label', text: hit.name || baseName(hit.path) }),
      hit.line ? h('span', { class: 'search-line', text: `:${hit.line}` }) : null);
      if (hit.snippet && hit.snippet !== hit.path) {
        row.appendChild(h('div', { class: 'search-snippet', text: hit.snippet }));
      }
      els.treeList.appendChild(row);
    });
    return;
  }

  if (!treeData.length) {
    els.treeList.appendChild(h('div', { class: 'tree-empty', text: '这个 Vault 还是空的' }));
    return;
  }
  renderNodes(treeData, 0);
}

function renderNodes(entries, depth) {
  entries.forEach((entry) => {
    const rel = entry.rel;
    const isOpen = !collapsed.has(rel);
    els.treeList.appendChild(buildRow({
      kind: entry.is_dir ? 'dir' : 'file',
      rel,
      scopePath: entry.path,
      name: entry.name,
      depth,
      isOpen,
    }));
    if (entry.is_dir && isOpen && entry.children && entry.children.length) {
      renderNodes(entry.children, depth + 1);
    }
  });
}
