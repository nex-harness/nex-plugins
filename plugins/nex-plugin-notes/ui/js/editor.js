// CodeMirror 6 editor wrapper (mounted inside #editor-host).
// Markdown highlighting, wikilink/tag decorations, autocompletion, formatting
// commands, paste handling and per-tab state save/restore.

import * as lib from '../vendor/notes-lib.js';

const {
  EditorState,
  EditorView,
  Compartment,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  rectangularSelection,
  history,
  historyKeymap,
  defaultKeymap,
  markdown,
  markdownKeymap,
  syntaxHighlighting,
  HighlightStyle,
  tags,
  indentOnInput,
  bracketMatching,
  search,
  searchKeymap,
  openSearchPanel,
  highlightSelectionMatches,
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
  indentWithTab,
  placeholder,
  ViewPlugin,
  Decoration,
  WidgetType,
  RangeSetBuilder,
} = lib;

const lightTheme = EditorView.theme(baseThemeSpec(), { dark: false });
const darkTheme = EditorView.theme(baseThemeSpec(), { dark: true });

function baseThemeSpec() {
  return {
    '&': {
      height: '100%',
      backgroundColor: 'var(--bg)',
      color: 'var(--text)',
      fontSize: 'var(--editor-font-size, 14px)',
    },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      lineHeight: '1.7',
      overflow: 'auto',
    },
    '.cm-content': {
      padding: '14px 0 80px',
      caretColor: 'var(--accent)',
    },
    '.cm-line': { padding: '0 16px' },
    '.cm-gutters': {
      backgroundColor: 'var(--surface)',
      color: 'var(--muted)',
      border: 'none',
      borderRight: '1px solid var(--border)',
    },
    '.cm-activeLine': { backgroundColor: 'var(--cm-active-line)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text)' },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--cm-selection)',
    },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
    '.cm-panels': {
      backgroundColor: 'var(--surface)',
      color: 'var(--text)',
      borderColor: 'var(--border)',
    },
    '.cm-panel input, .cm-panel button': {
      color: 'var(--text)',
      backgroundColor: 'var(--bg)',
      border: '1px solid var(--border)',
      borderRadius: '4px',
    },
    '.cm-searchMatch': { backgroundColor: 'rgba(250, 204, 21, 0.32)' },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'rgba(250, 204, 21, 0.62)' },
    '.cm-selectionMatch': { backgroundColor: 'var(--accent-soft)' },
    '.cm-tooltip': {
      backgroundColor: 'var(--bg)',
      border: '1px solid var(--border)',
      color: 'var(--text)',
    },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
      backgroundColor: 'var(--accent)',
      color: '#fff',
    },
    '.cm-wikilink': { color: 'var(--accent)' },
    '.cm-inline-tag': { color: 'var(--accent)' },
    '.cm-placeholder': { color: 'var(--muted)' },
  };
}

const highlightStyle = HighlightStyle.define([
  { tag: tags.heading1, fontSize: '1.55em', fontWeight: '700' },
  { tag: tags.heading2, fontSize: '1.32em', fontWeight: '700' },
  { tag: tags.heading3, fontSize: '1.16em', fontWeight: '700' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--accent)' },
  { tag: tags.url, color: 'var(--muted)' },
  { tag: tags.monospace, color: 'var(--accent)' },
  { tag: tags.quote, color: 'var(--muted)' },
  { tag: tags.list, color: 'var(--muted)' },
  { tag: tags.meta, color: 'var(--muted)' },
  { tag: tags.processingInstruction, color: 'var(--muted)' },
  { tag: tags.contentSeparator, color: 'var(--muted)' },
]);

class TaskCheckboxWidget extends WidgetType {
  constructor(from, checked) {
    super();
    this.from = from;
    this.checked = checked;
  }

  eq(other) {
    return other instanceof TaskCheckboxWidget && other.from === this.from && other.checked === this.checked;
  }

  toDOM(view) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'cm-task-checkbox';
    box.checked = this.checked;
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => {
      e.preventDefault();
      const next = this.checked ? '[ ]' : '[x]';
      view.dispatch({ changes: { from: this.from, to: this.from + 3, insert: next } });
    });
    return box;
  }

  ignoreEvent() {
    return true;
  }
}

function decorationPlugin() {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = buildDecorations(view);
      }
      update(update) {
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
          this.decorations = buildDecorations(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}

// Live-preview-lite: hide ** / __ / ~~ / == / ` markers on lines without the
// cursor, style the revealed text, and render task checkboxes as widgets.
function buildDecorations(view) {
  const doc = view.state.doc;
  const ranges = [];

  const activeLines = new Set();
  for (const sel of view.state.selection.ranges) {
    const a = doc.lineAt(sel.from).number;
    const b = doc.lineAt(sel.to).number;
    for (let n = a; n <= b && n - a < 200; n++) activeLines.add(n);
  }

  const pushMark = (from, to, cls) => {
    if (to > from) ranges.push({ from, to, deco: Decoration.mark({ class: cls }) });
  };
  const pushHide = (from, to) => {
    if (to > from) ranges.push({ from, to, deco: Decoration.replace({}) });
  };

  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to && pos <= doc.length) {
      const line = doc.lineAt(pos);
      const text = line.text;
      processLine(line, text, activeLines, ranges, pushMark, pushHide);
      if (line.to >= doc.length) break;
      pos = line.to + 1;
    }
  }

  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  const builder = new RangeSetBuilder();
  let lastTo = -1;
  for (const r of ranges) {
    if (r.from < lastTo) continue; // skip overlaps to keep builder order valid
    builder.add(r.from, r.to, r.deco);
    lastTo = r.to;
  }
  return builder.finish();
}

function processLine(line, text, activeLines, ranges, pushMark, pushHide) {
  // Wikilinks + tags
  let m;
  const wl = /\[\[[^\[\]\n]{1,300}\]\]/g;
  while ((m = wl.exec(text)) !== null) {
    pushMark(line.from + m.index, line.from + m.index + m[0].length, 'cm-wikilink');
  }
  const tagRe = /(^|[\s(（【「『,，;；:：])#([A-Za-z0-9_\-\u4e00-\u9fff][\w\-\u4e00-\u9fff/]*)/g;
  while ((m = tagRe.exec(text)) !== null) {
    const start = line.from + m.index + m[1].length;
    const end = line.from + m.index + m[0].length;
    if (m[2] && !/^\d+$/.test(m[2])) pushMark(start, end, 'cm-inline-tag');
  }

  // Task checkbox widget
  const task = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/.exec(text);
  if (task) {
    const start = line.from + task[1].length;
    ranges.push({
      from: start,
      to: start + 3,
      deco: Decoration.replace({ widget: new TaskCheckboxWidget(start, task[2].toLowerCase() === 'x') }),
    });
  }

  if (activeLines.has(line.number)) return; // reveal raw markdown on the cursor line

  const inline = [
    { re: /\*\*([^*\n]+)\*\*/g, len: 2, inner: null },
    { re: /__([^_\n]+)__/g, len: 2, inner: null },
    { re: /~~([^~\n]+)~~/g, len: 2, inner: 'cm-strike' },
    { re: /==([^=\n]+)==/g, len: 2, inner: 'cm-highlight' },
    { re: /`([^`\n]+)`/g, len: 1, inner: null },
  ];
  for (const { re, len, inner } of inline) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(text)) !== null) {
      const start = line.from + match.index;
      const end = start + match[0].length;
      pushHide(start, start + len);
      pushHide(end - len, end);
      if (inner) pushMark(start + len, end - len, inner);
    }
  }
}

function wrapSelection(view, before, after) {
  const { from, to } = view.state.selection.main;
  const doc = view.state.doc;
  const selected = doc.sliceString(from, to);
  const beforeStart = from - before.length;
  const afterEnd = to + after.length;
  const wrappedBefore = beforeStart >= 0 && doc.sliceString(beforeStart, from) === before;
  const wrappedAfter = afterEnd <= doc.length && doc.sliceString(to, afterEnd) === after;
  if (wrappedBefore && wrappedAfter) {
    view.dispatch({
      changes: { from: beforeStart, to: afterEnd, insert: selected },
      selection: { anchor: beforeStart, head: beforeStart + selected.length },
    });
    return true;
  }
  const insert = before + selected + after;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + before.length, head: from + before.length + selected.length },
  });
  return true;
}

function insertLink(view) {
  const { from, to } = view.state.selection.main;
  const text = view.state.sliceDoc(from, to) || '链接文本';
  const url = 'url';
  const insert = `[${text}](${url})`;
  const urlStart = from + 1 + text.length + 2;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: urlStart, head: urlStart + url.length },
  });
  return true;
}

function completionSource(getNotes, getTags) {
  return (context) => {
    const pos = context.pos;
    const line = context.state.doc.lineAt(pos);
    const before = line.text.slice(0, pos - line.from);

    const wl = before.match(/\[\[([^\[\]]*)$/);
    if (wl) {
      const q = wl[1].toLowerCase();
      const options = getNotes()
        .filter((n) => !q || n.label.toLowerCase().includes(q) || (n.detail || '').toLowerCase().includes(q))
        .slice(0, 40)
        .map((n) => ({ label: n.label, detail: n.detail || '', type: 'text' }));
      return { from: pos - wl[1].length, options };
    }

    const tag = before.match(/(^|[\s(（【「『,，;；:：])#([\w\-\u4e00-\u9fff/]*)$/);
    if (tag) {
      const q = tag[2].toLowerCase();
      const options = getTags()
        .filter((tg) => !q || tg.toLowerCase().includes(q))
        .slice(0, 30)
        .map((tg) => ({ label: tg, type: 'keyword' }));
      return { from: pos - tag[2].length, options };
    }
    return null;
  };
}

export function createEditor(options) {
  const {
    parent,
    initialDoc = '',
    onChange,
    extraKeymap = [],
    getNotes = () => [],
    getTags = () => [],
    placeholderText = '# 开始写 Markdown…',
  } = options;

  const themeCompartment = new Compartment();
  const keymapCompartment = new Compartment();

  const notesKeymap = [
    { key: 'Mod-b', run: (view) => wrapSelection(view, '**', '**') },
    { key: 'Mod-i', run: (view) => wrapSelection(view, '*', '*') },
    { key: 'Mod-k', run: (view) => insertLink(view) },
    { key: 'Mod-Enter', run: (view) => wrapSelection(view, '`', '`') },
  ];

  const pasteHandlers = EditorView.domEventHandlers({
    paste(event, view) {
      const data = event.clipboardData;
      if (!data) return false;
      const text = data.getData('text/plain') || '';
      if (!text) return false;
      const trimmed = text.trim();
      if (!/^https?:\/\/\S+$/.test(trimmed)) return false;
      event.preventDefault();
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to);
      const insert = selected ? `[${selected}](${trimmed})` : `[${trimmed}](${trimmed})`;
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
      });
      return true;
    },
  });

  const state = EditorState.create({
    doc: initialDoc,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      history(),
      drawSelection(),
      dropCursor(),
      rectangularSelection(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      markdown(),
      syntaxHighlighting(highlightStyle),
      decorationPlugin(),
      search({ top: true }),
      highlightSelectionMatches(),
      autocompletion({
        override: [completionSource(getNotes, getTags)],
        activateOnTyping: true,
      }),
      pasteHandlers,
      EditorView.updateListener.of((update) => {
        if (update.docChanged && typeof onChange === 'function') {
          onChange(update.state.doc.toString());
        }
      }),
      EditorView.lineWrapping,
      placeholder(placeholderText),
      themeCompartment.of(lightTheme),
      keymapCompartment.of(keymap.of([...extraKeymap, ...notesKeymap])),
      keymap.of([
        ...markdownKeymap,
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...completionKeymap,
        indentWithTab,
      ]),
    ],
  });

  const view = new EditorView({ state, parent });

  return {
    view,
    getValue: () => view.state.doc.toString(),
    setValue(text) {
      const current = view.state.doc.toString();
      if (current === text) return;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: Math.min(view.state.selection.main.head, text.length) },
      });
    },
    setTheme(dark) {
      view.dispatch({ effects: themeCompartment.reconfigure(dark ? darkTheme : lightTheme) });
    },
    saveState: () => view.state,
    restoreState(nextState) {
      view.setState(nextState);
    },
    focus: () => view.focus(),
    getCursor() {
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      return { line: line.number, ch: head - line.from };
    },
    setCursor(lineNumber, ch = 0) {
      const doc = view.state.doc;
      const n = Math.min(Math.max(1, lineNumber), doc.lines);
      const line = doc.line(n);
      const pos = Math.min(line.from + ch, line.to);
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
      view.focus();
    },
    setExtraKeymap(bindings) {
      view.dispatch({ effects: keymapCompartment.reconfigure(keymap.of([...bindings, ...notesKeymap])) });
    },
    openSearch() {
      openSearchPanel(view);
    },
    insertText(text) {
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
      });
    },
    wrapSelection(before, after) {
      return wrapSelection(view, before, after);
    },
    destroy() {
      view.destroy();
    },
  };
}
