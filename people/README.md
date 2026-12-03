# @vclawhub/people — People & Rooms app for omp

**Status (2026-12-03, v0.1.2):** all six People & Rooms surfaces are landed in the VizApp
tree and **off until their flag is set**. This package ships the **omp extension** —
focus-socket room projection, the Ask wrapper, and the four scoped delegation tools —
plus the **prebuilt People & Rooms pane** (`dist/ui`). The ARC client, loopback UI server,
scheduler engine and policy store live in the VizApp Electron main process (the single
mesh holder). Hosting that core here is an **open decision** (B3 / PRD §8.5), not a shipped
claim. Prompt shares are refused until the SDK ships `sig2`; show-reference shares are
pointer-only (`+arc.tikoly.com/ref`).

## Status

| Surface | Flag | State |
|---|---|---|
| S1 rooms / focus | `VIZMASTER_ROOMS` | landed · flag-off |
| S2 pane (loopback UI) | `VIZMASTER_ROOMS` | landed · flag-off |
| S3 roster / board | `VIZMASTER_ROOMS` | landed · flag-off |
| S4 sharing | `VIZMASTER_ROOMS` (pane view) | landed · flag-off |
| S5 scheduler | `VIZMASTER_SCHEDULER` | landed · flag-off |
| S6 delegation | `VIZMASTER_DELEGATION` | landed · flag-off |

Flags default **off**. Only `VIZMASTER_DELEGATION` is **package-owned** (read by `src/tools.ts`); `VIZMASTER_ROOMS`, `VIZMASTER_SCHEDULER` and `VIZMASTER_SAG` are **host-side** gates enforced in Electron main. `requires.identity/network` are `false`: the package is **load-only** — it loads and reports version/socket state without identity or network, and every room/roster/share tool degrades to a calm disabled state when the host socket is absent. The extension
itself reads only `VIZMASTER_PEOPLE_FOCUS_SOCKET` (set by the app, not a capability flag)
and `VIZMASTER_DELEGATION`; all other capabilities stay inert until the core enables them.
`VIZMASTER_SAG` gates SAG2 delivery in the core, outside this package's shipped surface.

## What the package ships

- Loads as an **omp extension** via the native `omp.extensions` key
  (`./dist/pi-extension/index.bundled.js`), or an explicit `--extension` path.
- Connects to the focus socket when the Electron app provides
  `VIZMASTER_PEOPLE_FOCUS_SOCKET`; projects display-only room frames as
  `custom_message` entries with `excludeFromContext`, and wraps Ask turns in
  `<untrusted_peer_context>`.
- Registers the `vclaw-people` command (version/status) and logs load and socket state
  on `session_start`.
- With `VIZMASTER_DELEGATION=1`: registers the four scoped tools (`vclaw_room_crawl`,
  `vclaw_room_publish`, `vclaw_kb_search`, `vclaw_dom_to_kb`), activates only what the
  room's grant allows, and shrinks `bash`/`write` for the rest of a delegated crawl turn.
- Exports `describe()` from the library entry — typed package facts for callers.
- Ships the prebuilt People & Rooms UI (`dist/ui`) for the Electron loopback server; the
  package does not start a server itself.

## Install

### Verified local path (use this)

```bash
omp --extension ./dist/pi-extension/index.bundled.js
```

### JSR install (blocked)

`omp install jsr:@vclawhub/people` does **not** work and must not be documented as
working: `omp install` classifies local path / marketplace / npm only — it has no `jsr:`
branch (measured 2026-12-03; the verb rejects the `jsr:` form). The package is published at
`@vclawhub/people`, but use the local bundle above until the upstream installer verb lands
or an npm mirror is tested.

## Run

1. Build (below), then load the extension with the verified command above.
2. `/vclaw-people` reports the loaded version and socket state.
3. In VizMaster, the People & Rooms pane opens from the app's People view and is served by
   the Electron loopback server; enable it with `VIZMASTER_ROOMS=1` plus the per-capability
   flags you need.

## Build

Run from `VizApp/people/` (or prefix with `people/` from the VizApp root):

```bash
node scripts/build-extension.mjs   # src/extension.ts -> dist/pi-extension/index.bundled.js
node scripts/build-ui.mjs          # src/ui/ -> dist/ui/
```

`esbuild` is the only build tool and is declared in `devDependencies`. The extension
bundle is standalone ESM: Node builtins only, default export is the factory omp loads.

## Test

The package has no local test script; its tests live in the VizApp repo harness. From
`VizApp/`:

```bash
npx vitest run tests/frontend/people-*.test.ts tests/backend/people-*.test.ts
```

`tests/frontend/people-package-version.test.ts` keeps `package.json`, `deno.json` and
`src/index.ts` on one version.

## Publish (JSR)

The JSR manifest is `deno.json` (the equivalent of `jsr.json`): it exports `.` and
`./omp-extension`, both resolving inside `publish.include`. The published surface imports
only Node builtins and package-local files — no `file:`/`workspace:` deps, no
`node_modules`, no imports outside the package.

From the repo root:

```bash
node scripts/miniapp/publish.mjs --only people --dry-run   # check first
node scripts/miniapp/publish.mjs --only people             # publish
```

The JSR token is read from `MiniApp/.env` and only its key name is printed; never print,
copy, or commit the token. `0.1.0` is already published — do not republish it.

## Layout

```
miniapp.json                   MiniApp manifest (standard vizapp-miniapp/1)
deno.json                      JSR manifest (name, version, exports, publish include)
package.json                   extension manifest (omp.extensions) + build script
src/index.ts                   library entry (VERSION, PACKAGE_NAME, describe())
src/extension.ts               omp extension entry (focus socket, room projection, Ask)
src/tools.ts                   S6 delegation tools (registered by the extension)
src/ui/                        People & Rooms pane source (app.ts, app.css, index.html)
dist/pi-extension/index.bundled.js   the bundle omp loads (built from src/extension.ts)
dist/ui/                       prebuilt pane assets served by Electron
scripts/build-extension.mjs    esbuild bundle for the extension
scripts/build-ui.mjs           esbuild bundle for the pane
AGENTS.md                      authoring / validation contract
LICENSE                        MIT
```

## Hosting migration (open decision)

B3 would move roster, consent, spool, rooms, scheduler and delegation from the Electron
main process into this package's extension, leaving Electron as window chrome. In this
release the core stays in Electron main (single mesh holder) and the extension is a thin
adapter; the migration is **open** (PRD §8.5, `VizApp/docs/2026-12-03-people-rooms-rulings-notes.md`).

## Design inputs

- Sprint plan: `docs/lanes/2026-12-03-people-rooms-sprint-plan.md` (parent repo)
- Rulings: `VizApp/docs/2026-12-03-people-rooms-rulings-notes.md`
- PRD: `VizApp/docs/people_rooms_ts_web_app_in_gooeypi_vclaw_sdk.md`
- README review: `VizApp/docs/people_readme_review.md`
- Standard: `MiniApp/README.md` (`vizapp-miniapp/1`)
- Boards: `vizapp-people-rooms`, `vizapp-room-stream`, `vizapp-scheduler`,
  `vizapp-delegation`, `vizapp-share-flow` (`UI_mockup`, port 5188)
