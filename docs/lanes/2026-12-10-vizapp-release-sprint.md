# VizApp release sprint — public 1.1.25 and the manual-update cutover

Date: 2026-12-10. Branch: `bump/vclaw-sdk-3.1.5` at `2f39139b` (the release worktree).
This records the shipped 1.1.25 rehearsal, the two post-release commits, the gap that
keeps them out of the public build, and the R1 plan for 1.1.26.

## Commits in scope

| Commit | What it changes |
|---|---|
| `ed041884` | Removes the auto-updater and makes updates manual; adds the local-data preservation harness. |
| `2f39139b` | Adds the dismissible read-only update alert on top of `ed041884`. |

Both commits are on `bump/vclaw-sdk-3.1.5`, after the public 1.1.25 build.

## Public 1.1.25 — unsigned macOS rehearsal

- **Release index.** `https://vizmaster.app/app-release.json` (and the R2 `latest.json`
  it mirrors) reports `vclawVersion: "1.1.25"`, `vclawCommit: "03770b5f"`,
  `builtAt: "2026-12-09T15:30:37.102Z"`, and
  `signing: { status: "unsigned", identity: null, rehearsal: true }`.
  The index carries four artifacts, all `platform: "macos"`: arm64 and x64 DMG/ZIP.
  Artifact URLs point at `https://assets.vizmaster.app/releases/`.
- **Release-notes page.** `cloud/landing` gained a public `/release-notes` route
  (`ReleaseNotesView.tsx`, route + footer entry in `App.tsx`, landing README contract).
  The page is version-keyed to 1.1.25 and always discloses “macOS only · Unsigned
  rehearsal build”, including the Gatekeeper right-click/Open Anyway path and “This is
  not the signed public release.” Version, build date, signing block, and download
  links come from `/app-release.json`; a manifest naming another version shows a
  mismatch notice instead of presenting 1.1.25 notes as current, and an unreachable
  manifest omits the links.
- **Links verified.** The published DMGs and ZIPs were downloaded and their bytes and
  SHA-256 checked against the index:

  | Artifact | Bytes | SHA-256 |
  |---|---|---|
  | `VizMaster-1.1.25-vizmaster-arm64.dmg` | 284,088,126 | `fcc6f9aee960906feae9cf3ab13f8ad8d84a840dd57e4dd233334f6a420be447` |
  | `VizMaster-1.1.25-vizmaster-arm64.zip` | 276,024,906 | `6e4940dc01b184f9ec19a316027edd5d94504b4da18ccacff8f57a2c3b92b0b3` |
  | `VizMaster-1.1.25-vizmaster-x64.dmg` | 295,227,900 | `90c9e60db2fe972d5589aa99b7d2af0b2fe33bba2ccf141226489702ba866f12` |
  | `VizMaster-1.1.25-vizmaster-x64.zip` | 287,163,499 | `aec2487f0ce78ca147c6ecfc7491eb4ca9bc6e9caed6c5b1c6772e4d220a66dc` |

  The x64 files are published, but x64 acceptance is not claimed (below).
- **x64 QA held.** The lead decision of 2026-12-09 accepted **arm64 QA only**:
  verifier and packaged smoke were green, but x64 rows 2 (composer `signin`
  normalization) and 6 (negative timeout/replay) failed under Rosetta, alongside OMP
  model-catalog timeouts and audio-service glitches. That is a separate x64 triage
  backlog, not a dual-arch acceptance.
- **Windows absent.** The public index has no Windows artifact. The release-notes view
  filters to `kind` `dmg`/`zip` with `platform !== "windows"` even if the index later
  carries Windows rows.

## Manual update cutover — `ed041884`

- **Removed.** `electron/main/updates.ts` (`UpdateService`, `getAutoUpdater`,
  `createManualUpdateCheck`), the `updates:get-state`, `updates:check`, and
  `updates:download-and-install` IPC handlers, the preload `updates` bridge, the
  `updates:changed` event, `AppUpdateState`, `useAppUpdates`, and the update phases in
  the sidebar/application menu.
- **Replaced.** The sidebar keeps a persistent `Get latest VizApp` control that opens
  `https://vizmaster.app/` externally, plus a “Manual update” dialog with four steps
  (quit, download, replace in Applications, reopen) and the explicit statement that
  local VizShows, settings, and credentials live outside the app and are preserved.
  VizApp never checks, downloads, or installs an update itself.
- **Preservation harness.** `scripts/qa/manual-upgrade-preservation.mjs` seeds seven
  representative files under an isolated HOME (VizShow `BUILD.json` and `index.html`,
  `config/human.json`, `config/credentials.json`, legacy
  `.config/vclaw/credentials.json`, `prime-work-state-v4.json`, and
  `agent-message-signing.key`), replaces the app bundle as a human would, launches the
  new bundle once with the packaged-smoke marker, and re-hashes every seeded root.
  Recorded run: **7/7 files unchanged**; any byte/hash change, deletion, or unexpected
  file fails the run. The test suite also covers the tamper-fail and not-newer-refusal
  paths.

## Dismissible alert — `2f39139b`

- **Read-only probe.** New `electron/main/manual-update.ts` exposes
  `manual-update:latest` / preload `manualUpdate.latest()`. It fetches
  `https://vizmaster.app/app-release.json` with `cache: "no-store"` and an 8-second
  abort deadline, accepts only `vclawVersion`, and turns every failure (network,
  timeout, HTTP status, JSON, missing version) into `available: false` rather than a
  renderer error. It never downloads or installs.
- **Per-version dismissal.** The sidebar shows `VizApp <version> is available` only
  when the published version is newer than the installed one and differs from the
  version stored under `vizapp.manual-update.dismissed`. Dismiss persists only that
  version; a later release re-shows the alert. The primary control opens the same
  manual-update dialog.
- **Tests.** Recorded targeted run: **162/162** tests across the manual-update,
  preservation, preload-contract, sidebar, and application-menu suites.
- **Not in public 1.1.25.** The public index was built from `03770b5f` at
  2026-12-09T15:30Z, before this commit (2026-12-10T11:05+08:00). The installed
  1.1.25 therefore has neither the manual cutover nor the alert.

## Current gap

1. **The public build predates the cutover.** `app-release.json` names
   `vclawCommit: "03770b5f"` and `builtAt: 2026-12-09T15:30:37Z`; `ed041884` and
   `2f39139b` landed 2026-12-10. The public DMG/ZIP still contain the old updater and
   no update alert.
2. **The shared checkout is dirty.** At record time the release worktree
   `bump/vclaw-sdk-3.1.5` had uncommitted changes to `package.json`,
   `package-lock.json`, `CHANGELOG.md`,
   `docs/lanes/2026-12-09-connect-agent-handoff-qa-build.md`,
   `.agents/skills/vclaw-panel-e2e/SKILL.md`, `electron/main/process-utils.ts`, and
   `electron/main/vclaw-sdk-root.ts`. The enclosing estate checkout is also dirty
   (including the `VizApp` submodule pointer and `package.json`). A release must be
   cut from a clean, isolated worktree at an exact commit.
3. **Release docs are absent in VizApp docs.** The branch has no lane record of the
   1.1.25 publication; the release-candidate record exists only in the QA worktree
   (`/private/tmp/vizapp-qa-af683a18/docs/lanes/2026-12-09-release-candidate-1.1.25.md`),
   and `CHANGELOG.md` stops at the `[1.1.25]` SDK section. This file is the VizApp-side
   record.
4. **S4 fork/pin is open.** `scripts/release/dependency-pins.json` names
   `omp: v19.4.9-vclaw.2`, but its own note records that the bundled bytes are the
   **official 19.4.9 build with the vclaw patch level NOT applied**: `publish-kb`,
   `session_command`, and `command_scoped_abort` are absent. Base RPC v2 panel commands
   work, but the fork additions the vclaw.2 release name implies are not in the binary.
5. **Packaging race is open.** Release builds share `release/mac/<arch>/` and
   `build/mac-<arch>/`; `docs/RELEASE_FLOW.md` states one writer per output directory
   because two builds in the same release directory overwrite each other.
   `docs/RELEASE_HOSTING.md` records the same class for `latest-mac.yml`: the second
   mac build overwrites the first per-arch feed. Builds therefore have to be serialized
   or run in separate worktrees, and every artifact must be re-hashed against its exact
   HEAD.

## R1 plan — 1.1.26

- **Scope:** one **arm64-only, unsigned rehearsal** build of **1.1.26**, cut from
  `2f39139b` (or a direct descendant containing only the version bump and docs).
- **Updates:** manual only. The build carries the `ed041884` cutover and the
  `2f39139b` read-only alert; no auto-updater, no download/install IPC, no update
  polling beyond the single mount-time version probe.
- **Local data:** preserved. The `ed041884` preservation harness must stay 7/7 against
  the new bundle before publication, and the manual dialog keeps the out-of-app storage
  statement.
- **Out of scope:** x64 acceptance, Windows artifacts, and Apple Developer ID signing /
  notarization. The release remains an unsigned macOS rehearsal; the release-notes
  page and `app-release.json` must say so.

## Evidence paths

- Public index snapshot: `/private/tmp/vizrelease-download-test/live-latest.json`
  (1.1.25, `03770b5f`, unsigned rehearsal); downloaded artifacts and hashes in the same
  directory and `/private/tmp/vizverify-release-1125/`.
- Release candidate / site copy: `/private/tmp/vizapp-qa-af683a18/docs/lanes/2026-12-09-release-candidate-1.1.25.md`.
- x64 hold: `docs/lanes/2026-12-09-connect-agent-handoff-qa-build.md` (lead verdict,
  rows 2 and 6 fail under Rosetta) and
  `docs/lanes/2026-12-09-arm64-954eee80-requalification.md`.
- Fork/pin note: `scripts/release/dependency-pins.json` → `artifacts.omp.note`.
- Packaging serialization: `docs/RELEASE_FLOW.md` §2 and `docs/RELEASE_HOSTING.md`.
- Implementation: `electron/main/manual-update.ts`, `src/types/manual-update.ts`,
  `src/components/Sidebar.tsx`, `scripts/qa/manual-upgrade-preservation.mjs`,
  `tests/backend/manual-update.test.ts`,
  `tests/frontend/manual-update-alert.test.tsx`,
  `tests/backend/manual-upgrade-preservation.test.ts`.
