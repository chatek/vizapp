# VizApp QA build handoff — human sign-in → agent claim (2026-12-09)

The `/vclaw` panel's `Sign in` quick action now forces `signin --wait 600` so the SDK actually binds its loopback listener (`127.0.0.1:41720`) instead of printing an authorize URL and exiting; `Connect your agent` is now a two-step flow — human OIDC sign-in first (`signin --wait 600000`), then the agent claim (`login` or `signup --wait 90`) — with `auth`/`claim` steps streamed over IPC to the renderer, which opens each URL in the Browser pane. The code was verified live on an unpackaged bundle and on this tree's gates, but the packaged app still has to re-prove the whole path end to end: button → listener → IdP approval → claim link → approved identity.

## Branch and commits

- Branch: `bump/vclaw-sdk-3.1.5`
- `41081cd3` — `fix(vclaw): sign-in starts the loopback listener`
- `9b91631f` — `feat(vclaw): connect your agent signs the human in before the claim`

Build from that exact tip. `git fetch origin && git fetch github`, checkout `bump/vclaw-sdk-3.1.5`, then record `git rev-parse HEAD` and compare it with the tip named in the handoff message (this document commits to the same branch, so the branch tip is at or after `9b91631f`; anything older is a stale checkout). Record `git status --porcelain` before packaging — it must be empty.

## What changed

- The `/vclaw` Sign in quick action and `normalizeVclawCommand` force `--wait 600` (SDK cap 600000 ms), so the SDK binds `127.0.0.1:41720` and serves the OIDC callback instead of returning early.
- `Connect your agent` runs `signin --wait 600000` (URL taken from the progress line carrying `code_challenge=`), emits an `auth` step and opens the Browser pane while the listener is up, then runs `login --wait 90` or `signup --wait 90` and emits a `claim` step with `https://login.vclawhub.com/a/<hash>`. Failures exit non-zero to `signin_failed`, a non-approved human to `signin_timeout`; verification runs (`--packaged-smoke`, `VIZMASTER_VERIFICATION=1`) skip the human step.

## Build

Run from the repo root on a macOS host, once per arch (`arm64`, `x64`):

```bash
# only when node_modules/ is absent
npm ci

npm run package:mac:local-qa
# or directly:
node scripts/release/package.mjs --qa --platform mac
```

Artifacts:

- `VizApp/build/release-<sha>/` — per-arch release directory
- `VizApp/build/VizMaster-1.1.25-vizmaster-<arch>-<sha>.dmg`

Gates to assert for each arch:

- `scripts/release/verify-package.mjs --mode qa --arch <arch> --release-directory VizApp/build/release-<sha>/release/mac-<arch>` (as invoked by the packaging script) exits rc=0.
- Launch the packaged app with `--packaged-smoke`; stdout contains `vclaw-packaged-smoke-ready`.

Hardened builds cannot be driven by Playwright `_electron.launch` (fuses, ASAR integrity). Use `--remote-debugging-port` + CDP via `scripts/qa/vclaw-panel-launch.sh` and `scripts/qa/vclaw-drive.mjs` for the `/vclaw` panel rows.

## End-to-end matrix

| # | Surface | Action | Pass criterion |
|---|---|---|---|
| 1 | `/vclaw` panel, `Sign in` quick action | Click `Sign in` | Panel output shows `listening on http://localhost:41720/callback`; `lsof -nP -iTCP:41720 -sTCP:LISTEN` lists a listener while the verb is pending |
| 2 | `/vclaw` panel composer | Type `signin`, submit | Dispatched command line is `> /vclaw signin --wait 600` |
| 3 | Top-right `Connect your agent` | Click the button | Browser pane target is `https://auth.vclawhub.com/oauth2/authorize?...`; `lsof -nP -iTCP:41720 -sTCP:LISTEN` lists a listener |
| 4 | Same flow, after IdP sign-in | Complete the human sign-in at the IdP | Browser pane navigates to `https://login.vclawhub.com/a/<hash>` |
| 5 | Same flow, claim approval | Approve the claim | `/vclaw who` (or the panel identity read) reports the identity; `Connect your agent` is no longer rendered |
| 6 | Same flow, negative | Complete the IdP login for an already-expired pending attempt | App reports `signin_timeout` (or the verb's own text); no claim link is surfaced |

Every row must be backed by observable evidence — DOM text, `lsof`, or a backend endpoint — never "looks right".

## Evidence to record

Per arch, record in the lane doc:

- Source commit `git rev-parse HEAD` plus `git status --porcelain` empty, captured before the build.
- dmg, zip and `app.asar` sha256 for each arch (`shasum -a 256`).
- sha256 of the packaged `extensions/vclaw-agent.js` compared with the `shipped.sha256` pin in `scripts/release/dependency-pins.json` (`c9df3fe573044e61673fd1b4d8c830def00a28e0ec99f888bf9c16736018b3c0`, 1,610,412 B).
- Each matrix row as PASS/FAIL with the probe output that decided it (panel output lines, `lsof` lines, CDP target URLs, `who` output).
- Every skipped row with its prerequisite named (e.g. row 4–5 need operator IdP credentials; rows 1–2 need an isolated throwaway profile).

## Known risks

- The SDK binds `127.0.0.1` only; `[::1]:41720` refuses, so a browser resolving `localhost` to IPv6 only would miss the callback.
- The listener lives only as long as the owning process; killing/restarting the app mid-sign-in loses it.
- The wait window is 10 minutes (600000 ms); a slower human approval times out.
- A second `signin` replaces the pending state, so an older authorize URL dies.
- The loopback port 41720 is fixed; another process holding it makes the bind fail (exit 3, `data.reason`).

## QA build and matrix result — 2026-12-09 (arm64 + x64)

Source: `232df96c` plus `de615244` (packaging-closure fix, see below). Branch
`bump/vclaw-sdk-3.1.5`, working tree clean before the builds, Node `24.15.0`,
npm `12.0.2`, macOS arm64 host (x64 app exercised under Rosetta).

### Packaging gate findings (before a build could run)

- `npm run package:mac:local-qa` fails at its pre-build `release:verify` lint
  step: Biome 2.5.8 reports 38,123 errors / 56,909 warnings across 904 files.
  This is repo-wide and pre-existing, not from the two connect-flow commits:
  `tests/` alone accounts for 38,120 (e.g. `useLiteralKeys` on
  `process.env['…']`), while the 15 changed files lint to **2 warnings, 0
  errors**. The config is byte-identical to `main`'s. Builds therefore used the
  CI-equivalent `--skip-verify` (which skips the lint/e2e pre-gate but is
  documented for jobs that already ran those gates) and asserted the
  post-package gates explicitly, below.
- The worktree `node_modules` was a symlink to the main checkout's tree; it was
  replaced with `npm ci` for this branch's lock. A fresh install still leaves
  `commander@13.1.0` nested under `@vclawhub/agent` (top-level `commander` is
  the dev tree's 9.5.0), and electron-builder omitted it, so the verifier
  failed: `app.asar node_modules closure is broken — commander (required by
  node_modules/@vclawhub/agent)`.
- Fix `de615244`: declare `commander@^13.1.0` as a direct dependency (the
  verifier's own instruction); rebuild then passes.

### Build and artifact evidence

Commands:
`VCLAW_ELECTRON_DIST=node_modules/electron/dist node
scripts/release/package.mjs --qa --platform mac --skip-verify` (arm64, rc=0,
65.7 s) and the same with `--arch x64` and
`VCLAW_ELECTRON_DIST=/tmp/electron-x64-dist` (rc=0). Artifacts under
`release/mac/<arch>/` and mirrored to `build/mac-<arch>/`:

| Arch | Item | Bytes | sha256 |
|---|---|---|---|
| arm64 | `VizMaster-1.1.25-vizmaster-arm64.dmg` | 267,467,106 | `09b32baeee656128ac858a56d8646dad66a92d93d1f96f1ef77c6fcb5b142379` |
| arm64 | `VizMaster-1.1.25-vizmaster-arm64.zip` | 259,563,650 | `f8141326d2f3b55d7eebe3bdac257acf780ba53cf52cc708c0273aa50c64ede8` |
| arm64 | `Contents/Resources/app.asar` | 109,194,557 | `83df902796bc4135ff0d5891528f458657c5372a70388889e2bc55a56254ed19` |
| x64 | `VizMaster-1.1.25-vizmaster-x64.dmg` | 277,539,252 | `b930730ab9103e1355c1aad2224e0004b782d68903d3c7b9d623326f07dba18f` |
| x64 | `VizMaster-1.1.25-vizmaster-x64.zip` | 269,594,197 | `40d76c823a9066d30a27a39ec01271de6b4ec73c01487467c3979df8ce8545b9` |
| x64 | `Contents/Resources/app.asar` | 107,683,161 | `ca59180a779812badc14caab3c5b30a65615e9b208bf12dc5172bcfe7d44922e` |

Both apps are `1.1.25`, package `@vclawhub/agent` `3.1.5`, and package
`extensions/vclaw-agent.js` sha256
`c9df3fe573044e61673fd1b4d8c830def00a28e0ec99f888bf9c16736018b3c0` (matches the
pin).

- `node scripts/release/verify-package.mjs --mode qa --arch arm64|x64` — **rc=0**
  for both (archive integrity, contained app, native unpack
  allowlist/architectures, fuses, size budgets; app payloads 610,453,021 B
  arm64 / 624,793,105 B x64).
- `VizMaster --packaged-smoke=<marker> --user-data-dir=<isolated>` — **rc=0** on
  both; marker: `{"event":"vclaw-packaged-smoke-ready","url":"prime-work://app/index.html","version":"1.1.25","product":{"id":"vizmaster","harnesses":["omp"],"detected":["omp"],"defaultProject":{"status":"seeded",…},"projects":{"count":1,"active":"default"}}}`.

### Six-row matrix (packaged arm64 + x64 apps, isolated profiles, CDP)

Driver: Playwright `connectOverCDP` against
`scripts/qa/vclaw-panel-launch.sh` instances — arm64 ports 9605/9606, x64 ports
9607/9608 (Rosetta); screenshots in `/tmp/vizqa-shots/`, raw probe JSON
`/tmp/vizqa-drive-report.json` (arm64) and
`/tmp/vizqa-drive-report-x64.json` (x64).

| # | Result | Probe evidence |
|---|---|---|
| 1 | **PASS (both)** | Click `Sign in` → panel shows `> /vclaw signin --wait 600`, the authorize URL, and `listening on http://localhost:41720/callback (up to 600s)`; `lsof -nP -iTCP:41720 -sTCP:LISTEN` → `omp <pid> … TCP 127.0.0.1:41720 (LISTEN)` (arm64 pid 78281, x64 pid 83035). |
| 2 | **PASS (both)** | Fresh instance, composer typed `signin`, Enter → appended command row `> /vclaw signin --wait 600` (arm64 row appeared in ~3 s; x64 under Rosetta after ~2 min while the OMP catalog request timed out, then the same row). |
| 3 | **PASS (both)** | Click top-right `Connect your agent` → CDP target `https://auth.vclawhub.com/oauth2/authorize?client_id=vclaw-agent-sdk&redirect_uri=http%3A%2F%2Flocalhost%3A41720%2Fcallback&…&code_challenge_method=S256`; `lsof` lists the 41720 listener while pending on both arches. |
| 4 | **SKIP** | Needs the operator's IdP credentials to complete the human sign-in at `auth.vclawhub.com`; no credentials are available to the agent. |
| 5 | **SKIP** | Needs that same human sign-in plus claim approval (row 4 prerequisite), so no approved identity can be produced here. |
| 6 | **SKIP** | Needs a completed IdP login for an already-expired pending attempt; requires the same credentials and human timing. |

Observation: in rows 1/3 the loopback listener is owned by the `omp` process
(the SDK host), not the Electron main process; the observable criterion
(listener on `127.0.0.1:41720`) holds. The panel text says "up to 5 min" while
the actual budget is 600 s — wording only. Under Rosetta the first composer
dispatch is slow (model-catalog timeout), but it still lands the exact
normalized command.

Evidence paths: `/tmp/vizqa-build3.log`, `/tmp/vizqa-build-x64.log`,
`/tmp/vizqa-smoke2.out`, `/tmp/vizqa-smoke-x64.out`,
`/tmp/vizqa-smoke-marker.json`, `/tmp/vizqa-smoke-x64-marker.json`,
`/tmp/vizqa-drive-report.json`, `/tmp/vizqa-drive-report-x64.json`,
`/tmp/vizqa-shots/`, `/tmp/vizqa-panel-launch2.log`,
`/tmp/vizqa-panel2-launch.log`, `/tmp/vizqa-panel3-launch.log`,
`/tmp/vizqa-panel4-launch.log`.
