# Changelog

All notable changes to Vizmaster are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.27] - 2026-12-24

### Fixed
- VizApp's VizShows shelf can submit any ready local VizShow build for curator
  approval, including custom lessons with no shipped catalogue intent. The
  desktop captures a poster, uploads the pinned build artefact, records the
  human public-listing consent, and tracks the resulting registry status.
- Published build-backed records now play in the hosted VizShows shelf at
  `https://vizmaster.app/play/#/vizshows`: the listing keeps them, the record
  exposes its build entry URL, and the play surface embeds it in a sandboxed
  build viewer.

## [1.1.26] - 2026-12-10

### Changed
- Updates are manual: VizApp never checks, downloads, or installs a release in
  the background. The footer carries one "Get latest VizApp" control, and a
  read-only probe of the signed release index only reports whether a newer
  version exists.
- The explicit update dialog walks through quitting VizApp, downloading the
  latest build from vizmaster.app, replacing the app in Applications, and
  reopening it, and states that local VizShows, settings, and credentials live
  outside the app and are preserved by a manual replacement.
- A newer release raises a dismissible sidebar alert naming its version. The
  dismissal is recorded per version, so the alert stays hidden until a later
  release supersedes it.

### Rehearsal
- This cut is an arm64-only, unsigned rehearsal built from VizApp commit
  `2f39139b`. No x64 build, no Windows build, and no signing identity are part
  of it; the version moves to 1.1.26 so the rehearsal cannot be mistaken for a
  signed public release.

## [1.1.25] - 2026-12-09

### Changed
- Vendored `@vclawhub/agent` (vclaw-sdk) 3.1.5 from agent-sdk tag
  `agent-sdk-v3.1.5` (commit `1198deae`): an unexpected fabric close is non-fatal,
  and `AGENT_CARDS` read grants are mirrored for claimed agents. The app version
  moves to 1.1.25; the vendored archive and shipped extension bundle stay pinned
  by revision and digest.

## [1.1.23] - 2026-12-05

### Added
- The VizShows shelf sources are Mine, Published, Shared (Members-only): Shared
  lists shows actively shared with the signed-in member via the registry's
  `shared-with-me` read (sign-in required). Public left the shelf — the Browser
  pane remains the public surface.

### Fixed
- A stored loopback Browser home (`localhost` / `127.0.0.1` / `::1`) self-heals
  to the public default on startup. The bundled payload's play surface keeps
  its chrome-less focus fixes (scene title clear of the focus pill, player
  controls aligned to the scene, `← Back/Esc`).


### Added — People & Rooms (opt-in)

A shared-room layer on top of the existing project workspaces, plus a standalone omp
extension package. Everything below is **default-off** in Electron main: the native People
pane still ships unchanged while the flag-off/flag-on trees coexist behind environment
switches.

- **Rooms and focus stream (S1–S3)** — open rooms bound to a project, share focus with a
  two-client socket pair (one writer wins, no double-post), project room frames into the omp
  conversation as display-only context (`excludeFromContext`, wrappers marked untrusted), and
  an invariant-checked roster/board (`/api/rooms*`, `/api/roster*`).
- **Sharing view (S4)** — share-reference rows are pointer-only (`+arc.tikoly.com/ref`);
  prompt shares are refused until the vclaw SDK ships `sig2`.
- **Scheduler (S5)** — one-time and recurring schedules per harness, project, or session with
  model, reasoning level, timezone, Fast mode, dry-run, pause/resume, run history, and
  deterministic retry ids; `/api/scheduler*` is mounted only when the backend exists.
- **Delegation (S6)** — `@vclawhub/people`'s extension registers four scoped tools
  (`vclaw_room_crawl`, `vclaw_room_publish`, `vclaw_kb_search`, `vclaw_dom_to_kb`) only when
  granted. Four modes: `off` (tool set empty), `observer` (read tools only), `copilot`
  (writes require a native approval dialog, Deny preselected, fail-closed without Electron),
  `autonomous` (rolling-hour caps). Every outcome is audited exactly once (one line per run,
  ok/refused/approved/denied/capped); crawl turns shrink `bash`/`write` until turn end;
  revocations push on change and on connect.

### Added — published package

- `@vclawhub/people@0.1.0` on JSR — exports the library entry (`.`), the omp extension
  (`./omp-extension`), and ships the prebuilt People & Rooms pane. Manifest is `deno.json`.
  The loopback server, ARC client, scheduler engine, and policy store remain in Electron main
  (single mesh holder); moving them into the package is an open decision (PRD §8.5).

### Environment switches

| Flag | Enables |
|---|---|
| `VIZMASTER_ROOMS=1` | room endpoints and focus bridging |
| `VIZMASTER_SHARE=1` | sharing view |
| `VIZMASTER_SCHEDULER=1` | `/api/scheduler*` |
| `VIZMASTER_DELEGATION=1` | scoped delegation tools + `/api/delegation*` |
| `VIZMASTER_SAG=1` | SAG adapter |

