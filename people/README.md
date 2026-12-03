# @vclawhub/people — People & Rooms app for omp

**Status: S0 packaging seed (v0.0.1).** This package exists to prove the JSR →
omp-extension route and to hold the future People & Rooms app. It is deliberately
small and honest about what it does not do yet.

## What this seed does

- Loads as an **omp extension** via the `pi.extensions` manifest
  (`./dist/pi-extension/index.bundled.js`) or an explicit `--extension` path.
- Logs one line on `session_start`.
- Registers the `vclaw-people` command, which reports the package version and states
  explicitly that **no loopback UI server is configured in this seed**.
- Exports `describe()` from the library entry — typed package facts for callers.

## What it does not do (S1–S6, per the sprint plan)

- No roster, rooms, consent, spool, scheduler or delegation logic.
- No loopback UI server (the hardened server exists in the VizApp tree as
  `electron/main/people/loopback-server.ts`, proven in S0 Spike B; it moves here
  in S2).
- No `@vclawhub/agent` import: SDK 2.5.0 is not published on JSR, so a JSR package
  cannot depend on it yet. When the SDK ships, the seam grows here.

## Install

```bash
omp install jsr:@vclawhub/people   # once the omp install verb is confirmed (S0 Spike C)
# or, locally:
#   download this package and pass ./dist/pi-extension/index.bundled.js to --extension
```

## Layout

```
jsr.json                       JSR manifest (name, version, exports, publish include)
package.json                   pi.extensions manifest for local/omp loading
src/index.ts                   library entry (VERSION, PACKAGE_NAME, describe())
src/extension.ts               omp extension entry (session_start log, vclaw-people command)
dist/pi-extension/index.bundled.js   the bundle omp loads (built from src/extension.ts)
```

## Design inputs

- Sprint plan: `docs/lanes/2026-12-03-people-rooms-sprint-plan.md` (parent repo)
- Rulings: `VizApp/docs/2026-12-03-people-rooms-rulings-notes.md`
- PRD: `VizApp/docs/people_rooms_ts_web_app_in_gooeypi_vclaw_sdk.md`
