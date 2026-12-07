import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// `URL#pathname` keeps percent-escapes and carries a leading slash on Windows, so a checkout
// under a path with a space (or any non-ASCII character) would silently resolve `@/` elsewhere.
// Same derivation as vitest.config.ts and tsconfig.web.json's `paths`.
const rendererAlias = fileURLToPath(new URL('./src', import.meta.url))

// A2UI lives in the MiniApp checkout, not in VizApp's dependencies. Pin the
// renderer to those copies so build, tests, and TS resolve one instance each.
const a2uiPkg = (name: string) => fileURLToPath(new URL(`../MiniApp/a2ui/node_modules/${name}`, import.meta.url))

// Anchored regex aliases: string aliases prefix-bleed into subpaths
// (`@a2ui/web_core` would also rewrite `@a2ui/web_core/universal`, landing on a
// nonexistent package-root path). The packages' own internal subpath imports
// resolve natively from the MiniApp node_modules.
const a2uiAliases = [
  { find: /^@a2ui\/react$/, replacement: `${a2uiPkg('@a2ui/react')}/index.js` },
  { find: /^@a2ui\/web_core$/, replacement: `${a2uiPkg('@a2ui/web_core')}/src/index.js` },
  { find: /^@a2ui\/web_core\/catalogs\/basic\/v1$/, replacement: `${a2uiPkg('@a2ui/web_core')}/src/catalogs/basic/v1/index.js` },
  { find: /^@a2ui\/web_core\/v1_0$/, replacement: `${a2uiPkg('@a2ui/web_core')}/src/v1_0/index.js` },
  // The VizMaster component APIs live in the MiniApp contract source; the
  // renderer consumes them instead of redefining (and drifting from) them.
  { find: /^@vizmaster\/a2ui\/components$/, replacement: fileURLToPath(new URL('../MiniApp/a2ui/src/components.ts', import.meta.url)) },
  { find: /^@vizmaster\/a2ui\/catalog$/, replacement: fileURLToPath(new URL('../MiniApp/a2ui/src/catalog.ts', import.meta.url)) },
  // The contract source (and web_core) validate schemas with zod 3; VizApp's
  // own zod is v4 and would fail its `instanceof ZodSchema` checks.
  { find: /^zod$/, replacement: a2uiPkg('zod') },
]

// One React across the app: the A2UI packages carry their own React 19.3.1
// copy; the renderer must share VizApp's instance so hooks/context work.
// `resolve.dedupe` covers this for the build; tests and the dev server need
// explicit aliases.
const appNodeModules = fileURLToPath(new URL('./node_modules', import.meta.url))
const reactAliases = [
  { find: /^react$/, replacement: `${appNodeModules}/react/index.js` },
  { find: /^react\/jsx-runtime$/, replacement: `${appNodeModules}/react/jsx-runtime.js` },
  { find: /^react\/jsx-dev-runtime$/, replacement: `${appNodeModules}/react/jsx-dev-runtime.js` },
  { find: /^react-dom$/, replacement: `${appNodeModules}/react-dom/index.js` },
  { find: /^react-dom\/client$/, replacement: `${appNodeModules}/react-dom/client.js` },
]

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    // Fully minify production code: Electron never consumes readable output,
    // and less source is faster for V8 to read, parse, and compile at startup.
    build: { lib: { entry: 'electron/main/index.ts' }, minify: 'esbuild' },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      lib: { entry: 'electron/preload/index.ts', formats: ['cjs'] },
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.js' } },
    },
  },
  renderer: {
    root: '.',
    plugins: [react()],
    resolve: {
      alias: [{ find: /^@\//, replacement: `${rendererAlias}/` }, ...reactAliases, ...a2uiAliases],
      // VizApp and the A2UI packages each depend on React; share one instance
      // so hooks and context cross the boundary.
      dedupe: ['react', 'react-dom'],
    },
    // Full minification, but function names survive so the React component
    // stacks ErrorBoundary logs stay readable; no sourcemap can restore those,
    // since React reads them from the function names at runtime. Costs ~4% of
    // renderer bytes, far less than keeping every identifier (~40%).
    esbuild: { keepNames: true },
    build: {
      minify: 'esbuild',
      rollupOptions: {
        input: resolve('index.html'),
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined
            // A2UI runtime and its transitive deps. Must stay before the
            // `/react/` rule, and only ever loads lazily through the
            // SurfaceHost's dynamic import (never referenced by index.html).
            if (
              id.includes('/@a2ui/') ||
              id.includes('/lit/') ||
              id.includes('/@lit/') ||
              id.includes('/markdown-it/') ||
              id.includes('/clsx/') ||
              id.includes('/zod') ||
              id.includes('/signals-core/') ||
              id.includes('/validate-color/')
            )
              return 'a2ui-vendor'
            if (id.includes('/@xterm/')) return 'terminal-vendor'
            if (id.includes('/react-markdown/') || id.includes('/remark-') || id.includes('/unified/')) return 'markdown-vendor'
            if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) return 'react-vendor'
            if (id.includes('/lucide-react/')) return 'icons-vendor'
            return undefined
          },
        },
      },
    },
  },
})
