// Builds the omp extension bundle: people/dist/pi-extension/index.bundled.js.
// Run from the VizApp repo root: `node people/scripts/build-extension.mjs`.
//
// The bundle stays standalone ESM: only Node builtins may remain as runtime
// imports, and the module keeps its `export default peopleExtension` shape so
// omp's `omp.extensions` loader can call the factory.
import { mkdir, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(here, '..')
const outDir = join(packageRoot, 'dist', 'pi-extension')
const outfile = join(outDir, 'index.bundled.js')

await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

await build({
  entryPoints: [join(packageRoot, 'src', 'extension.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node20'],
  minify: false,
  sourcemap: false,
  logLevel: 'info',
  banner: {
    js: '// @vclawhub/people — omp extension bundle (standalone ESM; default export is the factory)',
  },
})

const { size } = await stat(outfile)
console.log(`people extension built at ${outfile} (${size} bytes)`)
