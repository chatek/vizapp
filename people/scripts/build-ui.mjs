// Builds the loopback People UI bundle: people/dist/ui/{app.js,index.html,app.css}.
// Run from the VizApp repo root: `node people/scripts/build-ui.mjs`.
import { cp, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(here, '..')
const srcDir = join(packageRoot, 'src', 'ui')
const outDir = join(packageRoot, 'dist', 'ui')

await rm(outDir, { recursive: true, force: true })
await mkdir(outDir, { recursive: true })

await build({
  entryPoints: [join(srcDir, 'app.ts')],
  outfile: join(outDir, 'app.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2020'],
  minify: false,
  sourcemap: false,
  logLevel: 'info',
})

await cp(join(srcDir, 'index.html'), join(outDir, 'index.html'))
await cp(join(srcDir, 'app.css'), join(outDir, 'app.css'))

console.log(`people UI built at ${outDir}`)
