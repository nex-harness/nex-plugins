#!/usr/bin/env node
// Bundles CodeMirror 6 + markdown-it + highlight.js into ui/vendor/notes-lib.js.
// The output is committed, so packing/publishing the plugin needs no build step.

import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await build({
  absWorkingDir: root,
  entryPoints: ['src/vendor-entry.js'],
  bundle: true,
  format: 'esm',
  target: ['es2020'],
  minify: true,
  legalComments: 'none',
  outfile: 'ui/vendor/notes-lib.js',
  logLevel: 'info',
});
