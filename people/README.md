# @vclawhub/people — People & Rooms app for omp

**Status (2026-12-03):** the package is not self-contained yet. The extension (S3 focus +
Ask) and the prebuilt People & Rooms UI (S2 pane, S4 sharing, S5 scheduler view) are in
this tree. The S1–S5 backend is FLAG-OFF in Electron main (`VIZMASTER_ROOMS` /
`VIZMASTER_SCHEDULER`); the S5 scheduler engine has landed. S6 delegation is TARGET. The loopback server still lives in
Electron main; moving it here is an open decision (PRD §8.5). Prompt shares are refused
until the SDK ships `sig2`; show-reference shares ship pointer-only.

## What this seed does

- Loads as an **omp extension** via `omp.extensions` (preferred) or the legacy
  `pi.extensions` manifest (`./dist/pi-extension/index.bundled.js`), or an explicit
  `--extension` path.
- Connects to the focus socket when the Electron app provides
  `VIZMASTER_PEOPLE_FOCUS_SOCKET`; projects display-only room frames as
  `custom_message` entries with `excludeFromContext`, and wraps Ask turns in
  `<untrusted_peer_context>`.
- Registers the `vclaw-people` command (version/status) and logs load and socket state
  on `session_start`.
- Exports `describe()` from the library entry — typed package facts for callers.
- Ships the prebuilt People & Rooms UI (`dist/ui`) for the Electron loopback server; the
  package does not start a server itself.

## What it does not do yet

- No S6 delegation (policy store, scoped tools, native approvals).
- No loopback UI server in the package; the server lives at
  `electron/main/people/ui-server.ts` (hosting migration open, PRD §8.5).
- No `@vclawhub/agent` import: the pinned SDK 2.5.0 has no JSR release. `@vclawhub/agent`
  3.0.5 **is** on JSR; adopting it is a contract-compatibility decision, not availability.
- Prompt shares are refused until the SDK ships `sig2`; show-reference shares are
  pointer-only (`+arc.tikoly.com/ref`), never a proof.

## Install

### Verified

```bash
omp --extension ./dist/pi-extension/index.bundled.js
```

### JSR install (blocked)

There is no `jsr:` route in `omp install` today; the package is published at
`@vclawhub/people` but cannot be installed by that verb. Use the local bundle until the
installer or an npm mirror lands.

## Build

```bash
node people/scripts/build-extension.mjs   # src/extension.ts -> dist/pi-extension/
node people/scripts/build-ui.mjs          # src/ui/ -> dist/ui/
```

Tests live in the repo harness (`tests/frontend/people-*.test.ts`); there is no
package-local test script.

## Layout

```
jsr.json                       JSR manifest (name, version, exports, publish include)
package.json                   extension manifest (omp.extensions / legacy pi.extensions)
src/index.ts                   library entry (VERSION, PACKAGE_NAME, describe())
src/extension.ts               omp extension entry (focus socket, room projection, Ask)
src/ui/                        People & Rooms pane source (app.ts, app.css, index.html)
dist/pi-extension/index.bundled.js   the bundle omp loads (built from src/extension.ts)
dist/ui/                       prebuilt pane assets served by Electron
scripts/build-extension.mjs    esbuild bundle for the extension
scripts/build-ui.mjs           esbuild bundle for the pane
LICENSE                        MIT
```

## Design inputs

- Sprint plan: `docs/lanes/2026-12-03-people-rooms-sprint-plan.md` (parent repo)
- Rulings: `VizApp/docs/2026-12-03-people-rooms-rulings-notes.md`
- PRD: `VizApp/docs/people_rooms_ts_web_app_in_gooeypi_vclaw_sdk.md`
- README review: `VizApp/docs/people_readme_review.md`
- Boards: `vizapp-people-rooms`, `vizapp-room-stream`, `vizapp-scheduler`,
  `vizapp-delegation`, `vizapp-share-flow` (`UI_mockup`, port 5188)
