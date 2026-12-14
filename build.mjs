import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

// Ship only the selected encoding. Launcher installations get a self-contained bundle.
await build({
  entryPoints: ['brief-budget.mjs'], outfile: 'dist/brief-budget.mjs', bundle: true,
  platform: 'node', format: 'esm', target: 'node22', minify: true,
  banner: { js: '/*! ' + await readFile('node_modules/gpt-tokenizer/LICENSE', 'utf8') + ' */' },
});

await build({
  entryPoints: ['src/bridge.mjs', 'src/project-tools.mjs'], outdir: 'dist', outExtension: { '.js': '.mjs' }, bundle: true,
  platform: 'node', format: 'esm', target: 'node22', legalComments: 'inline',
  banner: { js: 'import { createRequire as __foundocsCreateRequire } from "node:module"; const require = __foundocsCreateRequire(import.meta.url);' },
});
