// Full-vault search panel (Cmd+Shift+F): highlighted results, jump-to-line,
// and replace-all with optimistic-concurrency-safe writes.

import { basename, fs, isMarkdown, normalizePath } from './fs.js';
import { clear, confirmModal, h } from './dom.js';
import { activeVault, isInOtherVault, toVaultRel } from './vaults.js';
import { updateIndexedFile } from './indexer.js';

const contentCache = new Map(); // scopePath -> { hash, content }

export function createSearchPanel({ els, onOpen, onFilesChanged, beforeMutate, toast }) {
  let opts = { caseSensitive: false, wholeWord: false, regex: false };
  let lastGroups = [];
  let searchSeq = 0;
  let debounce = null;
  let opened = false;

  function setOpen(next) {
    opened = next;
    els.searchPanel.classList.toggle('hidden', !next);
    if (next) {
      els.searchPanelInput.focus();
      els.searchPanelInput.select();
      if (els.searchPanelInput.value.trim()) void runSearch();
    }
  }

  function buildRegex(query, forReplace = false) {
    let src = query;
    if (!opts.regex) src = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (opts.wholeWord) src = `\\b(?:${src})\\b`;
    return new RegExp(src, opts.caseSensitive ? 'g' : 'gi');
  }

  async function collect(query) {
    let re;
    try {
      re = buildRegex(query);
    } catch (err) {
      throw new Error('正则表达式无效：' + err.message);
    }
    const vault = activeVault();
    const scan = await fs.scanFiles();
    const files = (scan || []).filter((f) => {
      const p = normalizePath(f.path);
      if (!isMarkdown(p)) return false;
      if (toVaultRel(p, vault) === null) return false;
      if (isInOtherVault(p, vault)) return false;
      return true;
    });
    const groups = [];
    let total = 0;
    for (const file of files) {
      const path = normalizePath(file.path);
      let cached = contentCache.get(path);
      if (!cached || cached.hash !== file.hash) {
        try {
          const read = await fs.read(path);
          cached = { hash: read.hash, content: read.content };
          contentCache.set(path, cached);
        } catch (_) {
          continue;
        }
      }
      const lines = cached.content.split('\n');
      const matches = [];
      for (let i = 0; i < lines.length; i++) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(lines[i])) !== null) {
          if (m[0].length === 0) { re.lastIndex += 1; continue; }
          matches.push({ line: i + 1, col: m.index, match: m[0], lineText: lines[i] });
        }
      }
      if (matches.length) {
        total += matches.length;
        groups.push({ path, rel: toVaultRel(path, vault) || path, matches, content: cached.content });
      }
    }
    groups.sort((a, b) => b.matches.length - a.matches.length || a.rel.localeCompare(b.rel));
    return { groups, total, fileCount: groups.length };
  }

  function renderGroups(groups, total, fileCount) {
    clear(els.searchResults);
    els.searchSummary.textContent = total
      ? `${fileCount} 篇笔记 · ${total} 处匹配`
      : '';
    const MAX_GROUPS = 30;
    const MAX_PER_GROUP = 8;
    groups.slice(0, MAX_GROUPS).forEach((group) => {
      const groupEl = h('div', { class: 'search-group' },
        h('div', { class: 'search-group-head' },
          h('span', { class: 'search-group-path', text: group.rel }),
          h('span', { class: 'search-group-count', text: `${group.matches.length} 处` })),
      );
      group.matches.slice(0, MAX_PER_GROUP).forEach((m) => {
        const before = m.lineText.slice(0, m.col);
        const after = m.lineText.slice(m.col + m.match.length);
        const row = h('button', {
          class: 'search-hit-row',
          title: `${group.rel}:${m.line}`,
          onclick: () => onOpen(group.path, m.line, m.col),
        },
        h('span', { class: 'search-hit-line', text: String(m.line) }),
        h('span', { class: 'search-hit-text' },
          before.length > 40 ? '…' + before.slice(-40) : before,
          h('mark', { text: m.match }),
          after.length > 60 ? after.slice(0, 60) + '…' : after));
        groupEl.appendChild(row);
      });
      if (group.matches.length > MAX_PER_GROUP) {
        groupEl.appendChild(h('div', { class: 'search-more', text: `还有 ${group.matches.length - MAX_PER_GROUP} 处…` }));
      }
      els.searchResults.appendChild(groupEl);
    });
    if (groups.length > MAX_GROUPS) {
      els.searchResults.appendChild(h('div', { class: 'search-more', text: `还有 ${groups.length - MAX_GROUPS} 个文件…` }));
    }
  }

  async function runSearch() {
    const query = els.searchPanelInput.value.trim();
    const seq = ++searchSeq;
    if (!query) {
      lastGroups = [];
      clear(els.searchResults);
      els.searchSummary.textContent = '';
      return;
    }
    try {
      const { groups, total, fileCount } = await collect(query);
      if (seq !== searchSeq) return;
      lastGroups = groups;
      renderGroups(groups, total, fileCount);
    } catch (err) {
      if (seq !== searchSeq) return;
      lastGroups = [];
      clear(els.searchResults);
      els.searchSummary.textContent = err.message || String(err);
    }
  }

  async function replaceAll() {
    const query = els.searchPanelInput.value.trim();
    const replacement = els.searchPanelReplaceInput.value;
    if (!query) return;
    let re;
    try {
      re = buildRegex(query);
    } catch (err) {
      els.searchSummary.textContent = '正则表达式无效：' + err.message;
      return;
    }
    if (beforeMutate) {
      const can = await beforeMutate();
      if (can === false) return;
    }
    // Refresh contents after flush so we never replace against stale text.
    contentCache.clear();
    let plan;
    try {
      plan = await collect(query);
    } catch (err) {
      els.searchSummary.textContent = err.message || String(err);
      return;
    }
    if (!plan.total) {
      els.searchSummary.textContent = '没有可替换的匹配';
      return;
    }
    const ok = await confirmModal({
      title: '全部替换',
      message: `将在 ${plan.fileCount} 篇笔记中替换 ${plan.total} 处「${query}」为「${replacement}」。\n替换后无法自动撤销（回收站不适用）。`,
      confirmLabel: '全部替换',
      danger: true,
    });
    if (!ok) return;

    let replaced = 0;
    let failed = 0;
    for (const group of plan.groups) {
      const fileRe = buildRegex(query);
      const next = opts.regex
        ? group.content.replace(fileRe, replacement)
        : group.content.replace(fileRe, () => replacement);
      if (next === group.content) continue;
      try {
        const res = await fs.write(group.path, next);
        contentCache.set(group.path, { hash: res && res.hash, content: next });
        updateIndexedFile(group.path, next, {
          hash: res && res.hash,
          size: res && res.size,
          updatedAt: res && res.updated_at,
        });
        replaced += group.matches.length;
      } catch (err) {
        failed += 1;
        console.warn('[notes] replace failed for', group.path, err);
      }
    }
    if (toast) {
      toast(`已替换 ${replaced} 处${failed ? `，${failed} 个文件失败` : ''}`);
    }
    if (onFilesChanged) await onFilesChanged();
    await runSearch();
  }

  // --- wiring -----------------------------------------------------------
  els.searchPanelInput.addEventListener('input', () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => { debounce = null; void runSearch(); }, 220);
  });
  els.searchPanelInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
    if (e.key === 'Enter') { e.preventDefault(); void runSearch(); }
  });
  els.searchPanelReplaceInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); void replaceAll(); }
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
  });
  els.searchPanelClose.addEventListener('click', () => setOpen(false));
  els.searchPanel.querySelectorAll('.toggle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const opt = btn.getAttribute('data-opt');
      opts[opt] = !opts[opt];
      btn.classList.toggle('active', !!opts[opt]);
      void runSearch();
    });
  });
  if (els.searchReplaceAll) {
    els.searchReplaceAll.addEventListener('click', () => { void replaceAll(); });
  }

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(!opened),
    isOpen: () => opened,
    refresh: () => { if (opened) void runSearch(); },
    _collect: collect, // exported for tests
  };
}
