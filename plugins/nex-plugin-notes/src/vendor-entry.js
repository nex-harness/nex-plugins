// Vendor entry point: re-exports the pieces of CodeMirror 6, markdown-it and
// highlight.js that the Notes UI uses. Bundled by scripts/build.mjs.

export {
  EditorState,
  EditorSelection,
  Compartment,
  RangeSetBuilder,
  Prec,
} from '@codemirror/state';

export {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  dropCursor,
  rectangularSelection,
  placeholder,
  ViewPlugin,
  Decoration,
  WidgetType,
} from '@codemirror/view';

export {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';

export { markdown, markdownKeymap } from '@codemirror/lang-markdown';

export {
  syntaxHighlighting,
  HighlightStyle,
  indentOnInput,
  bracketMatching,
} from '@codemirror/language';

export {
  search,
  searchKeymap,
  openSearchPanel,
  closeSearchPanel,
  highlightSelectionMatches,
} from '@codemirror/search';

export {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
} from '@codemirror/autocomplete';

export { tags } from '@lezer/highlight';

export { default as MarkdownIt } from 'markdown-it';
export { default as taskLists } from 'markdown-it-task-lists';
export { default as hljs } from './hljs.js';
