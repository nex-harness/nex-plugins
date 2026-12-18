// Right-hand inspector panel: outline, links (outgoing / backlinks / unlinked
// mentions), tags, and frontmatter properties.

import { clear, h } from './dom.js';
import { parseNote, replaceFrontmatter } from './markdown.js';
import { backlinksFor, tagIndex } from './indexer.js';
import { basename, fs, isMarkdown, normalizePath, stripMd } from './fs.js';
import { activeVault, isInOtherVault, toVaultRel } from './vaults.js';
import { scheduleWorkspaceSave, workspace } from './state.js';

let els = {};
let cfg = {
  getDoc: () => ({ path: '', content: '' }),
  onJumpLine: () => {},
  onOpenNote: () => {},
  onOpenWikilink: () => {},
  onEditContent: () => {},
};

const TABS = [
  { id: 'outline', label: '大纲' },
  { id: 'links', label: '链接' },
  { id: 'tags', label: '标签' },
  { id: 'props', label: '属性' },
];

const panelState = { open: false, tab: 'outline' };
const contentCache = new Map(); // scopePath -> { hash, content }

export function initSidePanel(options, elements) {
  cfg = { ...cfg, ...options };
  els = elements;
  const saved = workspace.ui.sidePanel;
  if (saved && typeof saved === 'object') {
    panelState.open = !!saved.open;
    if (TABS.some((t) => t.id === saved.tab)) panelState.tab = saved.tab;
  }
  els.panelToggleBtn.addEventListener('click', () => toggleSidePanel());
  applyVisibility();
}

function persist() {
  workspace.ui.sidePanel = { open: panelState.open, tab: panelState.tab };
  scheduleWorkspaceSave();
}

function applyVisibility() {
  els.sidePanel.classList.toggle('hidden', !panelState.open);
  if (els.panelToggleBtn) els.panelToggleBtn.classList.toggle('active', panelState.open);
}

export function toggleSidePanel() {
  panelState.open = !panelState.open;
  applyVisibility();
  persist();
  if (panelState.open) refreshSidePanel();
}

export function openSidePanel(tab) {
  if (tab && TABS.some((t) => t.id === tab)) panelState.tab = tab;
  panelState.open = true;
  applyVisibility();
  persist();
  refreshSidePanel();
}

export function isSidePanelOpen() {
  return panelState.open;
}

export function refreshSidePanel() {
  if (!els.sidePanel || !panelState.open) return;
  renderTabs();
  renderBody();
}

function renderTabs() {
  clear(els.sidePanelTabs);
  TABS.forEach((tab) => {
    els.sidePanelTabs.appendChild(h('button', {
      class: `side-tab${panelState.tab === tab.id ? ' active' : ''}`,
      text: tab.label,
      onclick: () => {
        panelState.tab = tab.id;
        persist();
        refreshSidePanel();
      },
    }));
  });
}

function renderBody() {
  clear(els.sidePanelBody);
  const doc = cfg.getDoc() || { path: '', content: '' };
  if (!doc.path) {
    els.sidePanelBody.appendChild(h('div', { class: 'panel-empty', text: '没有打开的笔记' }));
    return;
  }
  if (panelState.tab === 'outline') renderOutline(doc);
  else if (panelState.tab === 'links') renderLinks(doc);
  else if (panelState.tab === 'tags') renderTags(doc);
  else if (panelState.tab === 'props') renderProps(doc);
}

// --- Outline -------------------------------------------------------------

function renderOutline(doc) {
  const { headings } = parseNote(doc.content);
  if (!headings.length) {
    els.sidePanelBody.appendChild(h('div', { class: 'panel-empty', text: '当前笔记还没有标题（# 开头）' }));
    return;
  }
  headings.forEach((hd) => {
    els.sidePanelBody.appendChild(h('button', {
      class: `outline-item outline-level-${hd.level}`,
      text: hd.text,
      title: `第 ${hd.line} 行`,
      onclick: () => cfg.onJumpLine(hd.line),
    }));
  });
}

// --- Links ---------------------------------------------------------------

function section(title, count) {
  return h('div', { class: 'panel-section-title' },
    h('span', { text: title }),
    typeof count === 'number' ? h('span', { class: 'panel-count', text: String(count) }) : null);
}

function renderLinks(doc) {
  const vault = activeVault();
  const note = parseNote(doc.content);

  // Outgoing links
  const seen = new Set();
  const outgoing = [];
  note.links.forEach((l) => {
    if (!l.target || seen.has(l.target)) return;
    seen.add(l.target);
    outgoing.push(l);
  });
  els.sidePanelBody.appendChild(section('出链', outgoing.length));
  if (!outgoing.length) {
    els.sidePanelBody.appendChild(h('div', { class: 'panel-empty small', text: '没有出链' }));
  }
  outgoing.forEach((link) => {
    const resolved = cfg.resolve(targetWithHeading(link));
    els.sidePanelBody.appendChild(h('button', {
      class: `panel-link${resolved ? '' : ' unresolved'}`,
      title: resolved || '未创建 — 点击创建',
      text: `[[${link.target}${link.heading ? '#' + link.heading : ''}]]`,
      onclick: () => cfg.onOpenWikilink(link.target, link.heading),
    }));
  });

  // Backlinks
  const incoming = backlinksFor(doc.path, vault);
  els.sidePanelBody.appendChild(section('入链', incoming.length));
  if (!incoming.length) {
    els.sidePanelBody.appendChild(h('div', { class: 'panel-empty small', text: '还没有笔记链接到这里' }));
  }
  incoming.forEach((scopePath) => {
    els.sidePanelBody.appendChild(h('button', {
      class: 'panel-link',
      title: scopePath,
      text: toVaultRel(scopePath, vault) || scopePath,
      onclick: () => cfg.onOpenNote(scopePath),
    }));
  });

  // Unlinked mentions (async)
  const mentionsSection = h('div', { class: 'panel-section' });
  mentionsSection.appendChild(section('未链接提及', undefined));
  const mentionList = h('div', { class: 'panel-mentions' }, h('div', { class: 'panel-empty small', text: '扫描中…' }));
  mentionsSection.appendChild(mentionList);
  els.sidePanelBody.appendChild(mentionsSection);
  void fillUnlinkedMentions(mentionList, doc, vault, incoming);
}

function targetWithHeading(link) {
  return link.heading ? `${link.target}#${link.heading}` : link.target;
}

async function readVaultMd(vault) {
  let scan = [];
  try {
    scan = await fs.scanFiles();
  } catch (_) {
    return [];
  }
  const out = [];
  for (const f of scan || []) {
    const p = normalizePath(f.path);
    if (!isMarkdown(p)) continue;
    if (toVaultRel(p, vault) === null) continue;
    if (isInOtherVault(p, vault)) continue;
    let cached = contentCache.get(p);
    if (!cached || cached.hash !== f.hash) {
      try {
        const read = await fs.read(p);
        cached = { hash: read.hash, content: read.content };
        contentCache.set(p, cached);
      } catch (_) {
        continue;
      }
    }
    out.push({ path: p, rel: toVaultRel(p, vault) || p, content: cached.content });
  }
  return out;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fillUnlinkedMentions(container, doc, vault, incoming) {
  const title = stripMd(basename(doc.path));
  if (!title || title.length < 2) {
    clear(container);
    container.appendChild(h('div', { class: 'panel-empty small', text: '标题太短，跳过未链接提及' }));
    return;
  }
  const linked = new Set(incoming);
  const files = await readVaultMd(vault);
  const re = new RegExp(escapeRegExp(title), 'i');
  const hits = [];
  for (const file of files) {
    if (file.path === doc.path || linked.has(file.path)) continue;
    if (!re.test(file.content)) continue;
    const links = parseNote(file.content).links;
    const pointsHere = links.some((l) => {
      const norm = stripMd(l.target).toLowerCase();
      return norm === title.toLowerCase() || norm === stripMd(toVaultRel(doc.path, vault) || '').toLowerCase();
    });
    if (pointsHere) continue;
    hits.push(file);
    if (hits.length >= 20) break;
  }
  clear(container);
  if (!hits.length) {
    container.appendChild(h('div', { class: 'panel-empty small', text: '没有未链接的提及' }));
    return;
  }
  hits.forEach((file) => {
    container.appendChild(h('button', {
      class: 'panel-link',
      title: file.path,
      text: file.rel,
      onclick: () => cfg.onOpenNote(file.path),
    }));
  });
}

// --- Tags ----------------------------------------------------------------

function renderTags() {
  const vault = activeVault();
  const map = tagIndex(vault);
  const tags = Object.entries(map)
    .map(([tag, files]) => ({ tag, files }))
    .sort((a, b) => b.files.length - a.files.length || a.tag.localeCompare(b.tag));
  if (!tags.length) {
    els.sidePanelBody.appendChild(h('div', { class: 'panel-empty', text: '还没有标签（正文里写 #tag）' }));
    return;
  }
  tags.forEach(({ tag, files }) => {
    const group = h('div', { class: 'tag-group' });
    const list = h('div', { class: 'tag-notes hidden' });
    files.forEach((rel) => {
      list.appendChild(h('button', {
        class: 'panel-link',
        text: rel,
        title: rel,
        onclick: () => cfg.onOpenNote(cfg.toScopePath(rel)),
      }));
    });
    const head = h('button', {
      class: 'tag-row',
      onclick: () => list.classList.toggle('hidden'),
    },
    h('span', { class: 'tag-name', text: `#${tag}` }),
    h('span', { class: 'panel-count', text: String(files.length) }));
    group.appendChild(head);
    group.appendChild(list);
    els.sidePanelBody.appendChild(group);
  });
}

// --- Properties (frontmatter) --------------------------------------------

function asList(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return value.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

function renderProps(doc) {
  const note = parseNote(doc.content);
  const data = { ...note.frontmatter };
  const others = Object.keys(data).filter((k) => !['title', 'aliases', 'tags'].includes(k));

  const titleInput = h('input', { class: 'text-input small', type: 'text', value: typeof data.title === 'string' ? data.title : '', placeholder: '（未设置）' });
  const aliasesInput = h('input', { class: 'text-input small', type: 'text', value: asList(data.aliases).join(', '), placeholder: '别名1, 别名2' });
  const tagsInput = h('input', { class: 'text-input small', type: 'text', value: asList(data.tags).join(', '), placeholder: 'tag1, tag2' });

  const form = h('div', { class: 'props-form' },
    h('label', { class: 'form-label', text: 'title' }),
    titleInput,
    h('label', { class: 'form-label', text: 'aliases' }),
    aliasesInput,
    h('label', { class: 'form-label', text: 'tags' }),
    tagsInput,
  );

  if (others.length) {
    form.appendChild(h('div', { class: 'section-title', text: '其他字段' }));
    others.forEach((key) => {
      form.appendChild(h('div', { class: 'prop-readonly' },
        h('span', { class: 'prop-key', text: key }),
        h('span', { class: 'prop-value', text: asList(data[key]).join(', ') || String(data[key] || '') })));
    });
  }

  const saveBtn = h('button', {
    class: 'btn small primary-btn',
    text: '保存属性',
    onclick: () => {
      const next = { ...data };
      const title = titleInput.value.trim();
      const aliases = asList(aliasesInput.value);
      const tags = asList(tagsInput.value);
      if (title) next.title = title; else delete next.title;
      if (aliases.length) next.aliases = aliases; else delete next.aliases;
      if (tags.length) next.tags = tags; else delete next.tags;
      const content = replaceFrontmatter(doc.content, next);
      cfg.onEditContent(content);
      if (cfg.toast) cfg.toast('已更新 frontmatter 属性');
      setTimeout(() => refreshSidePanel(), 30);
    },
  });

  els.sidePanelBody.appendChild(form);
  els.sidePanelBody.appendChild(h('div', { class: 'props-actions' }, saveBtn));
}

export function noteTagMap() {
  return tagIndex(activeVault());
}
