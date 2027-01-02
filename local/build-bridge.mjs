// Build-time dependencies only. The installed bridge runs from a private directory,
// without npm, the source tree or access to the Desktop application bundle.
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const license = await readFile(new URL('LICENSE', import.meta.resolve('acorn/package.json')), 'utf8')
await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints: ['bridge.mjs'], outfile: 'dist/bridge.mjs', bundle: true,
  format: 'esm', platform: 'node', target: 'node22', minify: true,
  banner: { js: '/*! Acorn\n' + license + ' */' },
})
