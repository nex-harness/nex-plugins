// Markdown parsing helpers (links/tags/headings/frontmatter/tasks) shared by the
// indexer and the editor toolbar. Rendering lives in preview.js (markdown-it).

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
  const tasks = [];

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

    const task = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+/);
    if (task) {
      tasks.push({ line: i + 1, checked: task[1].toLowerCase() === 'x' });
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
    tasks,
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

export function countWords(text) {
  const body = String(text || '').trim();
  if (!body) return 0;
  const cjk = (body.match(/[\u4e00-\u9fff]/g) || []).length;
  const words = (body.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_']+/g) || []).length;
  return cjk + words;
}

// --- Frontmatter writing ---------------------------------------------------

function yamlScalar(value) {
  const str = String(value === null || value === undefined ? '' : value);
  if (str === '') return '';
  if (/^[A-Za-z0-9_][\w .\-/]*$/.test(str) && !/^(true|false|null|yes|no|\d+(\.\d+)?)$/i.test(str)) {
    return str;
  }
  return JSON.stringify(str);
}

/** Build a simple YAML frontmatter block from a flat key/value object. */
export function buildFrontmatter(data) {
  const lines = ['---'];
  Object.keys(data || {}).forEach((key) => {
    const value = data[key];
    if (value === null || value === undefined || value === '') return;
    if (Array.isArray(value)) {
      const items = value.map((v) => String(v || '').trim()).filter(Boolean);
      if (!items.length) return;
      lines.push(`${key}:`);
      items.forEach((item) => lines.push(`  - ${yamlScalar(item)}`));
    } else {
      lines.push(`${key}: ${yamlScalar(value)}`);
    }
  });
  lines.push('---');
  return lines.join('\n');
}

/** Replace (or insert) the frontmatter block of a note, returning new content. */
export function replaceFrontmatter(content, data) {
  const text = String(content || '');
  const lines = text.split('\n');
  const fm = parseFrontmatter(lines);
  const hasContent = Object.keys(data || {}).some((k) => {
    const v = data[k];
    return Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined && v !== '';
  });
  const bodyLines = fm.end >= 0 ? lines.slice(fm.end + 1) : lines;
  const body = bodyLines.join('\n').replace(/^\n+/, '');
  if (!hasContent) return body;
  return `${buildFrontmatter(data)}\n\n${body}`;
}
