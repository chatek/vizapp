import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'
import { createCoverageInventory, familyCoverageThresholds } from './scripts/release/coverage-inventory'

const projectRoot = fileURLToPath(new URL('.', import.meta.url))
const coverageInventory = createCoverageInventory(projectRoot)

export default defineConfig({
  root: projectRoot,
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${fileURLToPath(new URL('./src', import.meta.url))}/` },
      // Same A2UI pins as electron.vite.config.ts. Anchored regexes so string
      // subpath imports never bleed into the bare alias.
      { find: /^@a2ui\/react$/, replacement: fileURLToPath(new URL('../MiniApp/a2ui/node_modules/@a2ui/react/index.js', import.meta.url)) },
      { find: /^@a2ui\/web_core$/, replacement: fileURLToPath(new URL('../MiniApp/a2ui/node_modules/@a2ui/web_core/src/index.js', import.meta.url)) },
      { find: /^@a2ui\/web_core\/catalogs\/basic\/v1$/, replacement: fileURLToPath(new URL('../MiniApp/a2ui/node_modules/@a2ui/web_core/src/catalogs/basic/v1/index.js', import.meta.url)) },
      { find: /^@a2ui\/web_core\/v1_0$/, replacement: fileURLToPath(new URL('../MiniApp/a2ui/node_modules/@a2ui/web_core/src/v1_0/index.js', import.meta.url)) },
      // The VizMaster component APIs live in the MiniApp contract source.
      { find: /^@vizmaster\/a2ui\/components$/, replacement: fileURLToPath(new URL('../MiniApp/a2ui/src/components.ts', import.meta.url)) },
      { find: /^@vizmaster\/a2ui\/catalog$/, replacement: fileURLToPath(new URL('../MiniApp/a2ui/src/catalog.ts', import.meta.url)) },
      // web_core validates schemas with zod 3; VizApp's zod is v4.
      { find: /^zod$/, replacement: fileURLToPath(new URL('../MiniApp/a2ui/node_modules/zod', import.meta.url)) },
      // One React: share VizApp's instance with the A2UI packages.
      { find: /^react$/, replacement: fileURLToPath(new URL('./node_modules/react/index.js', import.meta.url)) },
      { find: /^react\/jsx-runtime$/, replacement: fileURLToPath(new URL('./node_modules/react/jsx-runtime.js', import.meta.url)) },
      { find: /^react\/jsx-dev-runtime$/, replacement: fileURLToPath(new URL('./node_modules/react/jsx-dev-runtime.js', import.meta.url)) },
      { find: /^react-dom$/, replacement: fileURLToPath(new URL('./node_modules/react-dom/index.js', import.meta.url)) },
      { find: /^react-dom\/client$/, replacement: fileURLToPath(new URL('./node_modules/react-dom/client.js', import.meta.url)) },
    ],
  },
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'node',
    // Process the pinned A2UI packages through Vite (aliases) instead of
    // loading them straight through Node, which cannot see the subpath aliases.
    server: { deps: { inline: [/MiniApp\/a2ui\/node_modules\//] } },
    include: ['tests/**/*.test.{ts,tsx}'],
    // tests/e2e belongs to Playwright (playwright.config.ts testDir, docs/AGENTS.md). Playwright's
    // default testMatch also accepts `*.test.ts`, so without this a name added there would run
    // twice — once with no Electron window, as a plain Node test.
    exclude: [...configDefaults.exclude, 'tests/e2e/**'],
    coverage: {
      provider: 'v8',
      include: coverageInventory.includePatterns,
      reporter: ['text', 'html', 'json-summary'],
      reportOnFailure: true,
      thresholds: {
        statements: 65,
        branches: 50,
        functions: 70,
        lines: 75,
        ...familyCoverageThresholds(),
      },
    },
  },
})
