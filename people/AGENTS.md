# AGENTS.md — authoring & validation contract for `@vclawhub/people`

This package is agent-authored. Read this before changing it.

## Architecture rule (non-negotiable)

- `src/extension.ts` and `src/tools.ts` are a **thin omp adapter**. The extension holds
  **no business logic**: no roster, consent, spool, rooms, scheduler, policy or share
  decisions. State and policy live in the app core / Electron main
  (`VizApp/electron/main/people/`), reached through the focus and delegation sockets.
- Do not import host-private modules (`electron/…`, repo `../src/…`) from the extension
  or from anything esbuild bundles into it. The bundle must remain standalone ESM
  (Node builtins only).
- Capability flags (`VIZMASTER_ROOMS`, `VIZMASTER_SHARE`, `VIZMASTER_SCHEDULER`,
  `VIZMASTER_DELEGATION`, `VIZMASTER_SAG`) default **off**; flag off means zero
  connections, timers and writes for that capability.
- Contract constants duplicated from `electron/main/people/` are copied by hand and must
  stay byte-compatible; change both sides together.

## Build

Run from `VizApp/people/` (or prefix with `people/` from the VizApp root):

```bash
node scripts/build-extension.mjs   # -> dist/pi-extension/index.bundled.js
node scripts/build-ui.mjs          # -> dist/ui/
```

Both scripts import `esbuild`; it must stay declared in `devDependencies`. `build` must
produce exactly the bundle `package.json` (`omp.extensions`) and `miniapp.json`
(`entry.extension`) name.

## Validate

The package has no local test script; tests live in the VizApp repo harness. From
`VizApp/`:

```bash
npx vitest run tests/frontend/people-*.test.ts tests/backend/people-*.test.ts
```

Version is single-sourced in `src/index.ts` and asserted against `package.json` and
`deno.json` by `tests/frontend/people-package-version.test.ts`; bump all three together.

For the published surface (JSR manifest exports `.` and `./omp-extension`), from
`VizApp/people/`:

```bash
deno check src/index.ts src/extension.ts src/tools.ts
```

Keep `deno.json`'s `publish.include` sufficient for every export: no `file:`/`workspace:`
deps, no `node_modules`, no imports outside the package.

## Publish

- Never print, copy, or commit the JSR token. It lives in `MiniApp/.env`; the publish
  script reads it and prints only the key name.
- Always dry-run first, from the repo root:

```bash
node scripts/miniapp/publish.mjs --only people --dry-run
node scripts/miniapp/publish.mjs --only people
```

- Do not republish an existing version (0.1.0 is already on JSR). Bump the version in
  `package.json`, `deno.json` and `src/index.ts` first.
- Do not document `omp install jsr:@vclawhub/people` as working: `omp install` has no
  `jsr:` branch (measured 2026-12-03). The verified install path is
  `omp --extension ./dist/pi-extension/index.bundled.js`.

## Docs to keep in sync

Changing surface, flags, install or publish behaviour means updating `README.md` (status
matrix, flags, install, layout) and `miniapp.json` (`commands`, `tools`, `flags`, `entry`)
in the same change.
