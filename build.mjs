import { assetText, skillSources } from './src/skill-assets.mjs';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

// Ship only the selected encoding. Launcher installations get a self-contained bundle.
await build({
  entryPoints: ['brief-budget.mjs'], outfile: 'dist/brief-budget.mjs', bundle: true,
  platform: 'node', format: 'esm', target: 'node22', minify: true,
  banner: { js: '/*! ' + await readFile('node_modules/gpt-tokenizer/LICENSE', 'utf8') + ' */' },
});

const paths = new Set([
  'templates/knowledge-policy.md', 'templates/FOUNDOCS.md', 'templates/initial-import.html',
  ...[false, true].flatMap(preview => skillSources(preview).map(source => source.path)),
]);
const assets = Object.fromEntries([...paths].map(path => [path, assetText(path)]));
await build({
  define: { __FOUNDOCS_ASSETS__: JSON.stringify(assets) },
  entryPoints: ['src/bridge.mjs', 'src/project-tools.mjs'], outdir: 'dist', outExtension: { '.js': '.mjs' }, bundle: true,
  platform: 'node', format: 'esm', target: 'node22', legalComments: 'inline',
  banner: { js: 'import { createRequire as __foundocsCreateRequire } from "node:module"; const require = __foundocsCreateRequire(import.meta.url);' },
});
