// Markdown parsing helpers (links/tags/headings/frontmatter) + a temporary
// preview renderer (to be replaced by markdown-it in P1).

import { escapeHTML } from './dom.js';

const WIKILINK_RE = /\[\[([^\[\]\n]+)\]\]/g;
const TAG_RE = /(^|[\s(（【「『,，;；:：])#([A-Za-z0-9_\-\u4e00-\u9fff][\w\-\u4e00-\u9fff/]*)/g;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

export function parseWikilinkInner(inner) {
  const pipe = inner.indexOf('|');
  const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : '';
  const targetPart = pipe >= 0 ? inner.slice(0, pipe) : inner;
  const hash = targetPart.indexOf('#');
  const heading = hash >= 0 ? targetPart.slice(hash + 1).trim() : '';
  const target = (hash >= 0 ? targetPart.slice(0, hash) : targetPart).trim();
  return { target, alias, heading };
}

export function parseFrontmatter(lines) {
  if (!lines.length || lines[0].trim() !== '---') return { data: {}, end: -1 };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break; }
  }
  if (end < 0) return { data: {}, end: -1 };
  const data = {};
  let currentKey = null;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      data[currentKey].push(stripQuotes(listMatch[1].trim()));
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    currentKey = kv[1].toLowerCase();
    const rawValue = kv[2].trim();
    if (rawValue === '') {
      data[currentKey] = [];
    } else if (/^\[.*\]$/.test(rawValue)) {
      data[currentKey] = rawValue.slice(1, -1).split(',').map((s) => stripQuotes(s.trim())).filter(Boolean);
    } else {
      data[currentKey] = stripQuotes(rawValue);
    }
  }
  return { data, end };
}

function stripQuotes(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function stripInlineCode(line) {
  return line.replace(/`[^`]*`/g, ' ');
}

export function parseNote(content) {
  const text = String(content || '');
  const lines = text.split('\n');
  const fm = parseFrontmatter(lines);
  const bodyStart = fm.end >= 0 ? fm.end + 1 : 0;
  const links = [];
  const tags = new Set();
  const headings = [];

  const fmTags = fm.data.tags;
  if (Array.isArray(fmTags)) fmTags.forEach((t) => tags.add(String(t).replace(/^#/, '').toLowerCase()));
  else if (typeof fmTags === 'string' && fmTags) tags.add(fmTags.replace(/^#/, '').toLowerCase());

  let inFence = false;
  let fenceMarker = '';
  for (let i = bodyStart; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      const marker = fence[1][0];
      if (!inFence) { inFence = true; fenceMarker = marker; }
      else if (marker === fenceMarker) { inFence = false; fenceMarker = ''; }
      continue;
    }
    if (inFence) continue;

    const heading = line.match(HEADING_RE);
    if (heading) {
      headings.push({ level: heading[1].length, text: heading[2].trim(), line: i + 1 });
    }

    const scan = stripInlineCode(line);
    let m;
    WIKILINK_RE.lastIndex = 0;
    while ((m = WIKILINK_RE.exec(scan)) !== null) {
      const parsed = parseWikilinkInner(m[1]);
      if (!parsed.target) continue;
      links.push({
        target: parsed.target,
        alias: parsed.alias || null,
        heading: parsed.heading || null,
        raw: m[0],
      });
    }
    TAG_RE.lastIndex = 0;
    while ((m = TAG_RE.exec(scan)) !== null) {
      const tag = m[2].replace(/\/+$/, '');
      if (tag && !/^\d+$/.test(tag)) tags.add(tag.toLowerCase());
    }
  }

  const fmTitle = typeof fm.data.title === 'string' ? fm.data.title : '';
  const aliases = Array.isArray(fm.data.aliases)
    ? fm.data.aliases.filter(Boolean)
    : typeof fm.data.aliases === 'string' && fm.data.aliases
      ? [fm.data.aliases]
      : [];

  return {
    frontmatter: fm.data,
    title: fmTitle,
    aliases,
    links,
    tags: Array.from(tags),
    headings,
  };
}

export function extractWikilinks(content) {
  const seen = new Set();
  const out = [];
  parseNote(content).links.forEach((l) => {
    if (seen.has(l.target)) return;
    seen.add(l.target);
    out.push(l.target);
  });
  return out;
}

// --- Temporary preview renderer (replaced in P1 by markdown-it) -----------

const SAFE_URL_RE = /^(https?:|mailto:|#|\/)/i;

function renderInline(line) {
  let out = escapeHTML(line);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\[\[([^\[\]\n]+)\]\]/g, (_, inner) => {
    const { target, alias, heading } = parseWikilinkInner(inner.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
    const label = alias || (target + (heading ? '#' + heading : ''));
    return `<a href="#" class="wikilink-inline" data-wikilink="${escapeHTML(target)}">[[${escapeHTML(label)}]]</a>`;
  });
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) => {
    if (!SAFE_URL_RE.test(url)) return m;
    return `<span class="image-placeholder">🖼 ${escapeHTML(alt || url)}</span>`;
  });
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, url) => {
    if (!SAFE_URL_RE.test(url)) return m;
    return `<a href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/(^|\s)#([A-Za-z0-9_\-\u4e00-\u9fff][\w\-\u4e00-\u9fff/]*)/g, '$1<span class="inline-tag">#$2</span>');
  return out;
}

export function renderMarkdown(md) {
  const lines = String(md || '').split('\n');
  const html = [];
  let inCode = false;
  let codeLang = '';
  let inList = false;
  let listTag = 'ul';

  const closeList = () => {
    if (inList) { html.push(`</${listTag}>`); inList = false; }
  };

  lines.forEach((line) => {
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w-]*)/);
    if (fence) {
      if (!inCode) {
        closeList();
        inCode = true;
        codeLang = fence[2] || '';
        html.push(`<pre><code${codeLang ? ` class="language-${escapeHTML(codeLang)}"` : ''}>`);
      } else {
        inCode = false;
        html.push('</code></pre>');
      }
      return;
    }
    if (inCode) {
      html.push(escapeHTML(line) + '\n');
      return;
    }

    const trimmed = line.trim();
    if (trimmed === '') { closeList(); return; }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) { closeList(); html.push('<hr />'); return; }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = heading[1].length;
      html.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      return;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) { closeList(); html.push(`<blockquote>${renderInline(quote[1])}</blockquote>`); return; }

    const task = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (task) {
      if (!inList || listTag !== 'ul') { closeList(); listTag = 'ul'; html.push('<ul class="task-list">'); inList = true; }
      const checked = task[1].toLowerCase() === 'x' ? ' checked' : '';
      html.push(`<li class="task-item"><input type="checkbox" disabled${checked} /> ${renderInline(task[2])}</li>`);
      return;
    }

    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      if (!inList || listTag !== 'ul') { closeList(); listTag = 'ul'; html.push('<ul>'); inList = true; }
      html.push(`<li>${renderInline(bullet[1])}</li>`);
      return;
    }

    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ordered) {
      if (!inList || listTag !== 'ol') { closeList(); listTag = 'ol'; html.push('<ol>'); inList = true; }
      html.push(`<li>${renderInline(ordered[1])}</li>`);
      return;
    }

    closeList();
    html.push(`<p>${renderInline(line)}</p>`);
  });

  if (inCode) html.push('</code></pre>');
  closeList();
  return html.join('');
}

export function countWords(text) {
  const body = String(text || '').trim();
  if (!body) return 0;
  const cjk = (body.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (body.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_']+/g) || []).length;
  return cjk + words;
}
