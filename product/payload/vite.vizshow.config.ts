import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * Single-lesson build config for a per-prompt VizShow artefact.
 *
 * Driven entirely by environment, because the entry and the destination are
 * per-build (the `buildVizShow` OMP tool fills both in):
 *
 *   VIZSHOW_ENTRY   absolute path to the generated index.html (Vite only emits
 *                   an HTML page when the Rollup input IS an HTML file)
 *   VIZSHOW_OUTDIR  absolute destination directory (a staging dir; the tool
 *                   renames it into ~/.vizmaster/vizshow/<build-id> on success)
 *
 * `base: './'` makes the artefact relocatable: the desktop serves it at
 * `http://127.0.0.1:<port>/<build-id>/` and the hashed assets resolve
 * relative to the document, so no port or mount path is baked in.
 */
const entry = process.env.VIZSHOW_ENTRY;
const root = process.env.VIZSHOW_ROOT;
const outDir = process.env.VIZSHOW_OUTDIR;

if (!entry || !outDir) {
  throw new Error('VIZSHOW_ENTRY and VIZSHOW_OUTDIR are required for a VizShow build');
}

export default defineConfig({
  // The generated build directory is the project root so Vite emits the page as
  // `index.html` at the output root (with the app root, an entry nested under
  // it would be emitted at that nested path instead). Bare and relative imports
  // still resolve from the importing file, which lives inside the project.
  ...(root === undefined ? {} : { root: resolve(root) }),
  plugins: [react()],
  base: './',
  build: {
    target: 'es2022',
    sourcemap: false,
    outDir: resolve(outDir),
    // The destination lives outside the project root, so Rollup refuses to clear
    // it unless asked. Every build owns a fresh staging directory, so clearing is
    // both safe and required (a stale asset must never survive into a new build).
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(entry),
    },
  },
  // `vectorplay` ships ESM sources under `src/` and points its `module` field
  // there, but its `main` field references a `dist/vectorplay.js` that the
  // tarball does not contain. Pre-bundling keeps resolution on the working ESM
  // entry — same constraint the app's own config documents.
  optimizeDeps: {
    include: ['three', 'vectorplay', '@elucim/core', 'react', 'react-dom', 'react-dom/client'],
  },
});
