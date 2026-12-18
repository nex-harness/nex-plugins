// Reading-view renderer: markdown-it + task lists + wikilinks/tags + highlight.js.
// html: false means raw HTML in notes is escaped (safe by construction); link and
// image URLs additionally go through a scheme allow-list.

import { MarkdownIt, taskLists, hljs } from '../vendor/notes-lib.js';
import { parseWikilinkInner } from './markdown.js';

const SAFE_LINK_RE = /^(https?:|mailto:|#)/i;
const RELATIVE_LINK_RE = /^(\.{0,2}\/)/;

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: false,
  typographer: false,
  highlight(code, lang) {
    if (lang && hljs.getLanguage(lang)) {
      try {
        const value = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
        return `<pre class="hljs"><code class="language-${escapeAttr(lang)}">${value}</code></pre>`;
      } catch (_) {
        /* fall through to plain */
      }
    }
    return `<pre class="hljs"><code>${escapeAttr(code)}</code></pre>`;
  },
});

function escapeAttr(str) {
  return md.utils.escapeHtml(String(str === null || str === undefined ? '' : str));
}

md.validateLink = (url) => {
  const trimmed = String(url || '').trim();
  if (!trimmed) return false;
  return SAFE_LINK_RE.test(trimmed) || RELATIVE_LINK_RE.test(trimmed);
};

md.use(taskLists, { enabled: true, label: false });

// --- [[wikilink]] inline rule -------------------------------------------
md.inline.ruler.before('link', 'wikilink', (state, silent) => {
  const start = state.pos;
  const src = state.src;
  if (src.charCodeAt(start) !== 0x5b || src.charCodeAt(start + 1) !== 0x5b) return false;
  const end = src.indexOf(']]', start + 2);
  if (end < 0) return false;
  const inner = src.slice(start + 2, end);
  if (!inner || inner.length > 300 || /[\[\]\n]/.test(inner)) return false;
  if (!silent) {
    const token = state.push('wikilink', '', 0);
    token.meta = { inner };
  }
  state.pos = end + 2;
  return true;
});

md.renderer.rules.wikilink = (tokens, idx) => {
  const { inner } = tokens[idx].meta;
  const parsed = parseWikilinkInner(inner);
  const label = parsed.alias || (parsed.target + (parsed.heading ? '#' + parsed.heading : ''));
  const headingAttr = parsed.heading ? ` data-wikilink-heading="${escapeAttr(parsed.heading)}"` : '';
  return `<a href="#" class="wikilink-inline" data-wikilink="${escapeAttr(parsed.target)}"${headingAttr}>[[${escapeAttr(label)}]]</a>`;
};

// --- #tag inline rule ----------------------------------------------------
md.inline.ruler.before('emphasis', 'tag', (state, silent) => {
  const pos = state.pos;
  const src = state.src;
  if (src.charCodeAt(pos) !== 0x23) return false;
  const prev = pos === 0 ? '' : src[pos - 1];
  if (prev && !/[\s(（【「『,，;；:：]/.test(prev)) return false;
  const m = /^#([A-Za-z0-9_\-\u4e00-\u9fff][\w\-\u4e00-\u9fff/]*)/.exec(src.slice(pos, pos + 120));
  if (!m) return false;
  const name = m[1].replace(/\/+$/, '');
  if (!name || /^\d+$/.test(name)) return false;
  if (!silent) {
    const token = state.push('tag', '', 0);
    token.meta = { name };
  }
  state.pos = pos + 1 + m[1].length;
  return true;
});

md.renderer.rules.tag = (tokens, idx) => {
  const { name } = tokens[idx].meta;
  return `<span class="inline-tag">#${escapeAttr(name)}</span>`;
};

// --- ==highlight== inline rule --------------------------------------------
md.inline.ruler.before('emphasis', 'mark', (state, silent) => {
  const src = state.src;
  const pos = state.pos;
  if (src.charCodeAt(pos) !== 0x3d || src.charCodeAt(pos + 1) !== 0x3d) return false;
  const slice = src.slice(pos, state.posMax);
  const match = /^==([^=\n]+)==/.exec(slice);
  if (!match) return false;
  const end = pos + match[0].length;
  if (silent) {
    state.pos = end;
    return true;
  }
  state.push('mark_open', 'mark', 1);
  const oldMax = state.posMax;
  state.pos = pos + 2;
  state.posMax = pos + 2 + match[1].length;
  state.md.inline.tokenize(state);
  state.posMax = oldMax;
  state.push('mark_close', 'mark', -1);
  state.pos = end;
  return true;
});

// --- > [!note] callouts ----------------------------------------------------
md.core.ruler.after('inline', 'callouts', (state) => {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'blockquote_open') continue;
    const paraOpen = tokens[i + 1];
    const inline = tokens[i + 2];
    if (!paraOpen || paraOpen.type !== 'paragraph_open' || !inline || inline.type !== 'inline') continue;
    const firstLine = (inline.content.split('\n')[0] || '').trim();
    const m = /^\[!([A-Za-z0-9_-]+)\][+-]?\s*(.*)$/.exec(firstLine);
    if (!m) continue;
    const type = m[1].toLowerCase();
    const title = (m[2] || m[1]).trim();
    tokens[i].attrJoin('class', 'callout');
    tokens[i].attrJoin('class', `callout-${type}`);

    const titleToken = new state.Token('callout_title', 'div', 0);
    titleToken.block = true;
    titleToken.content = title;

    const children = inline.children || [];
    let removedMarker = false;
    const next = [];
    for (const child of children) {
      if (!removedMarker && child.type === 'text' && child.content.trimStart().startsWith('[!')) {
        removedMarker = true;
        const nl = child.content.indexOf('\n');
        if (nl >= 0 && child.content.slice(nl + 1).trim()) {
          next.push({ ...child, content: child.content.slice(nl + 1) });
        }
        continue;
      }
      if (removedMarker && child.type === 'softbreak' && next.length === 0) continue;
      next.push(child);
    }
    if (!removedMarker) continue; // marker wasn't in a plain text token; leave as normal quote
    inline.children = next;

    if (next.length === 0) {
      // Only the marker line: drop the empty paragraph, keep the title.
      tokens.splice(i + 1, 3, titleToken);
      i += 1;
    } else {
      tokens.splice(i + 1, 0, titleToken);
      i += 1;
    }
  }
});

md.renderer.rules.callout_title = (tokens, idx) =>
  `<div class="callout-title">${escapeAttr(tokens[idx].content)}</div>\n`;

// --- links / images ------------------------------------------------------
const defaultLinkOpen = md.renderer.rules.link_open;
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const href = token.attrGet('href') || '';
  if (/^https?:\/\//i.test(href)) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer');
  }
  if (defaultLinkOpen) return defaultLinkOpen(tokens, idx, options, env, self);
  return self.renderToken(tokens, idx, options);
};

md.renderer.rules.image = (tokens, idx) => {
  const token = tokens[idx];
  const src = token.attrGet('src') || '';
  const alt = token.content || src;
  const title = token.attrGet('title');
  if (/^https?:\/\//i.test(src)) {
    return `<img src="${escapeAttr(src)}" alt="${escapeAttr(alt)}"${title ? ` title="${escapeAttr(title)}"` : ''} loading="lazy" />`;
  }
  // Vault files have no browser-readable URL yet (host backlog): show a placeholder.
  return `<span class="image-placeholder" title="${escapeAttr(src)}">🖼 ${escapeAttr(alt || src)}</span>`;
};

export function renderMarkdown(content) {
  return md.render(String(content || ''));
}
