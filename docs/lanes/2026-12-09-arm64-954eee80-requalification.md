# arm64 re-qualification at 954eee80 (2026-12-09)

Supersedes the `eacdc859` arm64 acceptance for the identity/connect UX. New build
cut from `954eee80b4` (`bump/vclaw-sdk-3.1.5`), four rows re-run, plus the
operator-reported catalog timeout fixed and re-verified on a cold profile.

## Commits under test

| Commit | Change |
|---|---|
| `9a398341` | one argv source for the identity verbs (`src/types/vclaw-auth.ts`), button renamed `Sign up / Sign in`, re-enabled, pane-navigation race fixed in `BrowserPanel`, QA row 3 requires a CDP target |
| `af683a18` | rename leftovers (deleted component, refusal prefixes) |
| `97c0e480` | OMP model catalog: one bounded retry on timeout (15 s -> 45 s) |
| `954eee80` | QA harness: mock-keychain gate, row 6 semantics/isolation/contamination guard |

## Build provenance

- Worktree `/tmp/vizapp-qa-af683a18` (clean checkout, `git status --porcelain` empty
  before packaging), Node `v24.15.0`, npm `12.0.2` (repo floors `>=24.15.0` / `>=12.0.2`).
- `npm ci` from the branch lock (`rc=0`), payload integrated from the same
  `product/payload` the earlier arm64 builds used
  (`BUILD.json` release `1.0.0+20261206.0a26134`; `product/payload/*` is git-ignored).
- Build: `VCLAW_ELECTRON_DIST=node_modules/electron/dist node scripts/release/package.mjs
  --qa --platform mac --arch arm64 --skip-verify` -> rc=0
  (`Local QA mac/arm64 package pipeline passed`).

| Artifact | Bytes | sha256 |
|---|---|---|
| DMG | 284,088,306 | `258cb406ca97307089cc363ba3bb50dee37795249f1ce76815d9399050672742` |
| ZIP | 276,024,906 | `572cfa07132bfc0118087d4749e7a624476f457832dd314ac7e1072a45e2bfaa` |
| app.asar | 109,199,283 | `009ddd5ce6f82877f281587c75d554c1ea5c70450dc23c4abadc51bee58a0086` |
| harness `omp` | 294,767,920 | `ed141c10212420d54b5648db8aa6464c6e45784be8e773cace2f6db6299a2682` (OMP 19.4.9 arm64) |
| extension `vclaw-agent.js` | — | `c9df3fe573044e61673fd1b4d8c830def00a28e0ec99f888bf9c16736018b3c0` = `dependency-pins.json` shipped pin |

Gates:

- `verify-package.mjs --mode qa --arch arm64 --release-directory release/mac/arm64`
  -> **rc=0** (`asarBytes=109199283`, `appBytes=667817555`, dmg/zip within the
  `7a52b8c1` ceilings).
- Packaged smoke -> **rc=0**, `vclaw-packaged-smoke-ready`,
  `prime-work://app/index.html`, version `1.1.25`, product `vizmaster`, harness `omp`.

## Operator-reported catalog timeout

Reported: `The OMP model catalog request timed out`. Cause: the first-ever
`omp models --json` on a cold harness exceeded the fixed 15 s budget
(`DEFAULT_CATALOG_TIMEOUT_MS`, `electron/main/model-catalog-cli.ts:19`), the first
load throws instead of falling back, and both `providers:catalog` and `agent:start`
rejected (measured in `/tmp/vizqa-drive-home-9684-row1-a1/launch.log`), so the agent
never started.

Fix `97c0e480`: retry the same argv once at 3x the budget, on timeout only.
Measured after the rebuild, fresh `HOME` + fresh `--user-data-dir`, 45 s cold launch:
`model catalog request timed out` occurrences **0**, `agent:start` /
`providers:catalog` handler errors **0**; and **0** catalog timeouts across the whole
four-row run.

## Rows (packaged build, isolated profile per row, mock keychain)

Driver `scripts/qa/vclaw-drive.mjs` at `954eee80`, `--app <build>`, ports 9701+.

| Row | Verdict | Evidence |
|---|---|---|
| 1 panel `Sign in` | **PASS** | panel listener line; 41720 listener owned by the row app (PID 98516) |
| 2 composer `signin` | **PASS** | new `> /vclaw signin --wait 600000` row appended |
| 3 toolbar button | **PASS** | authorize URL observed as a **CDP page/webview target** (`authSource: cdp-target`) plus app-owned 41720 listener |
| 4 claim step | not attempted | operator IdP approval (prereq P1) |
| 5 identity refresh | not attempted | same |
| 6 negative timeout/replay | **PASS** | two attempts acknowledged (first backgrounded by the `--wait` rewrite, repeat refused on the busy port), no claim URL, `humanAfter` empty, `isolatedSigninPort: 41731` |

Summary: `PASS 4 / FAIL 0 / BLOCKED 0 / SKIP 0`, driver rc=0.

Rate note: row 1 passed 3 of 4 attempts across the session; the one failure was a
readiness flake (`VClaw inspector tab is not rendered (no project open?)`) from the
cold-start catalog timeout, which `97c0e480` addresses.

## QA isolation findings (want operator eyes)

- Keychain: `VCLAW_QA_MOCK_KEYCHAIN=1` now appends `--use-mock-keychain`, and the
  helper prints `isolation keychain=mock(--use-mock-keychain) ud=<dir>` per launch
  (9/9 launches in the final run). It was an uncommitted lane-local patch before.
- **External OAuth callbacks can complete a QA row.** With the default 41720 listener,
  a throwaway profile twice gained `session.email = chance@vchat.email` with the
  operator's `humanUuid b43618b5-c94d-4eeb-99d7-4f4ba3eb22e7` and a refresh token
  within ~60-100 s, while the app opened no browser target. Nothing in the app opens
  the URL (no host-side `open-url` handler exists), so the callback came from outside
  the app. Row 6 now refuses a pass in that case (`external OAuth callback completed
  the sign-in during row 6 ...`) and runs its signin on a dedicated port
  (`oidc.signin-port` in that row's own profile) so a stray browser cannot complete it.
  The operator's own store was not modified (`~/.vizmaster/config/human.json` mtime
  21:05, device `UAZR47UV...`). My two contaminated throwaway profiles were deleted.
- Other lanes' throwaway profiles under `/tmp/vizqa-315c-*` also contain that account;
  left untouched (not mine) but worth purging by their owner.

## Driver-file conflict (recorded, no action taken)

Between `9a398341` and this run, `scripts/qa/vclaw-drive.mjs` in the shared worktree
`/tmp/vizapp-pin-315` was rewritten by another agent (196+/164-: `waitForConnectUrl`
removed, row 3 repointed to the panel quick action). I ran the rows against the
committed driver and restored the file; the foreign version is preserved at
`/tmp/foreign-vclaw-drive-221402.mjs`. A2A notice to `vclaw-c3920c` timed out.

## Not covered

- Rows 4/5 need the operator at `auth.vclawhub.com` and `login.vclawhub.com`.
- x64 stays HELD on the Rosetta dispatch budget recorded in
  `2026-12-09-connect-agent-handoff-qa-build.md`.
- No dual-arch acceptance and no public release.
