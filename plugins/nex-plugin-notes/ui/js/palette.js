// Quick switcher (Cmd+P) and command palette (Cmd+Shift+P).

import { clear, h } from './dom.js';

export function fuzzyScore(query, text) {
  const q = String(query || '').toLowerCase();
  const t = String(text || '').toLowerCase();
  if (!q) return 0.5;
  let score = 0;
  let ti = 0;
  let streak = 0;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    let found = -1;
    for (let i = ti; i < t.length; i++) {
      if (t[i] === ch) { found = i; break; }
    }
    if (found < 0) return 0;
    streak = found === ti ? streak + 1 : 0;
    const boundaryBonus = found === 0 || /[\s/_.-]/.test(t[found - 1] || '') ? 3 : 0;
    score += 1 + streak * 2 + boundaryBonus;
    ti = found + 1;
  }
  return score - t.length * 0.01;
}

let overlay = null;

function closePalette() {
  if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
  overlay = null;
}

function openPalette({ title, placeholder = '', getItems, emptyText = '没有匹配项', onPick }) {
  closePalette();

  let items = [];
  let selected = 0;

  const input = h('input', {
    class: 'palette-input',
    type: 'text',
    placeholder,
    spellcheck: 'false',
    autocomplete: 'off',
    oninput: () => { selected = 0; refresh(); },
    onkeydown: (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); selected = Math.min(items.length - 1, selected + 1); highlight(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); selected = Math.max(0, selected - 1); highlight(); }
      else if (e.key === 'Enter') { e.preventDefault(); pick(selected); }
      else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
    },
  });

  const list = h('div', { class: 'palette-list' });

  const box = h('div', { class: 'palette' },
    h('div', { class: 'palette-title', text: title }),
    input,
    list,
  );

  const backdrop = h('div', {
    class: 'palette-backdrop',
    onclick: (e) => { if (e.target === backdrop) closePalette(); },
  }, box);

  function renderRow(item, index) {
    return h('button', {
      class: `palette-item${index === selected ? ' selected' : ''}`,
      onclick: () => pick(index),
      onmousemove: () => { if (selected !== index) { selected = index; highlight(); } },
    },
    h('span', { class: 'palette-item-label', text: item.label }),
    item.detail ? h('span', { class: 'palette-item-detail', text: item.detail }) : null,
    item.hint ? h('span', { class: 'palette-item-hint', text: item.hint }) : null);
  }

  function refresh() {
    const query = input.value.trim();
    items = (getItems(query) || []).slice(0, 60);
    clear(list);
    if (!items.length) {
      list.appendChild(h('div', { class: 'palette-empty', text: emptyText }));
      return;
    }
    items.forEach((item, index) => list.appendChild(renderRow(item, index)));
    highlight();
  }

  function highlight() {
    Array.from(list.querySelectorAll('.palette-item')).forEach((node, index) => {
      node.classList.toggle('selected', index === selected);
      if (index === selected && node.scrollIntoView) node.scrollIntoView({ block: 'nearest' });
    });
  }

  function pick(index) {
    const item = items[index];
    if (!item) return;
    closePalette();
    if (typeof item.action === 'function') item.action();
    else if (onPick) onPick(item);
  }

  overlay = backdrop;
  document.body.appendChild(backdrop);
  input.focus();
  refresh();
}

export function closeAnyPalette() {
  closePalette();
}

/** notes: [{ rel, label, path, favorite, recentIndex }] (vault-relative rel, scope path). */
export function openQuickSwitcher({ notes, onPickPath, onCreate }) {
  openPalette({
    title: '快速切换笔记',
    placeholder: '输入笔记名或路径…',
    emptyText: '没有匹配的笔记，按 Enter 新建',
    getItems: (query) => {
      const toItem = (note) => ({
        label: (note.favorite ? '★ ' : '') + (note.label || note.rel),
        detail: note.rel,
        hint: note.favorite ? '收藏' : note.recentIndex >= 0 ? '最近' : '',
        action: () => onPickPath(note.path),
      });

      if (!query) {
        const ordered = notes.slice().sort((a, b) => {
          if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
          const ra = a.recentIndex < 0 ? 999 : a.recentIndex;
          const rb = b.recentIndex < 0 ? 999 : b.recentIndex;
          if (ra !== rb) return ra - rb;
          return a.rel.localeCompare(b.rel);
        });
        return ordered.map(toItem);
      }

      const scored = notes
        .map((note) => {
          let score = Math.max(fuzzyScore(query, note.rel), fuzzyScore(query, note.label || ''));
          if (score > 0 && note.favorite) score += 2;
          if (score > 0 && note.recentIndex >= 0) score += 0.5;
          return { note, score };
        })
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score)
        .map(({ note }) => toItem(note));
      if (onCreate) {
        scored.unshift({
          label: `＋ 新建笔记「${query}」`,
          detail: '在当前文件夹创建',
          hint: 'new',
          action: () => onCreate(query),
        });
      }
      return scored;
    },
  });
}

/** commands: [{ id, title, hint, run }] */
export function openCommandPalette({ commands }) {
  openPalette({
    title: '命令面板',
    placeholder: '输入命令名称…',
    getItems: (query) =>
      commands
        .map((cmd) => ({ cmd, score: fuzzyScore(query, cmd.title) }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score)
        .map(({ cmd }) => ({
          label: cmd.title,
          detail: cmd.hint || '',
          action: cmd.run,
        })),
  });
}
