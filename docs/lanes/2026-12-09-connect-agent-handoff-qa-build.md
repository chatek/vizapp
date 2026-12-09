# VizApp QA build handoff — human sign-in → agent claim (2026-12-09)

The `/vclaw` panel's `Sign in` quick action and composer normalization force
`--wait 600000` so the SDK binds its loopback listener (`127.0.0.1:41720`)
instead of printing an authorize URL and exiting. `Connect your agent` is a
two-step flow — human OIDC sign-in first, then the agent claim — with `auth` /
`claim` / `authenticated` / `error` steps streamed over IPC to the renderer,
which opens each URL in the Browser pane. The final build tip is
`4747d0e8` — the `cdc721d3` code fix plus the tracked-driver correction that
aligns row 2 with `--wait 600000`. It repairs the two-step waits, claim
surfacing, refresh and cancel paths. No packaged build has been produced at
that tip yet: this document is the next-build/QA instruction, not a result
record. The older result sections (232df96c+de615244, 5bf86f8f, and
dc543227/aa74e2d0) are **superseded** and must not be reused as evidence.

## Branch and exact tip (B0)

- Branch: `bump/vclaw-sdk-3.1.5`
- **Final build tip: `4747d0e8714ba97132358ab56cc7081f583418b6`** —
  `fix(qa): expect corrected signin wait in CDP driver` (contains the
  `cdc721d3` connect-flow fix and the corrected driver assertion).
- Code semantics commit: `cdc721d36afe30f78e2c8bc2aebe9505a6c73703` —
  `fix(vclaw): repair two-step connect waits, claim surfacing, and refresh`
- History on this lane: `9b91631f` (two-step flow), `41081cd3` (loopback
  listener), `de615244` (commander packaging closure), `cdc721d3` (semantics
  fix), `4747d0e8` (driver expectation fix).
- `232df96c` is the OLD documentation/build pin from the previous handoff and
  is stale. Do not check out or build it.

Before any build, from the checkout that carries this document:

```bash
git fetch origin && git fetch github
git checkout bump/vclaw-sdk-3.1.5
git rev-parse HEAD          # record this exact value
git merge-base --is-ancestor 4747d0e8714ba97132358ab56cc7081f583418b6 HEAD \
  && echo "final tip 4747d0e8 contained"
git merge-base --is-ancestor cdc721d36afe30f78e2c8bc2aebe9505a6c73703 HEAD \
  && echo "cdc721d3 contained"
git status --porcelain      # must be empty
node -v                     # must satisfy >=24.15.0 (.nvmrc: 24.15.0)
npm -v                      # must satisfy >=12.0.2
```

The build commit is `4747d0e8` itself or a descendant that contains it where
the only additional commits are documentation (for example the commit that
adds this handoff). Record its exact `git rev-parse HEAD`; anything that does
not contain `4747d0e8` is a stale checkout and cannot be used as evidence.

## What changed at cdc721d3

- **Correct sign-in units.** `signin --wait` takes MILLISECONDS. The panel
  quick action is `/vclaw signin --wait 600000`; `normalizeVclawCommand`
  appends `--wait 600000` (not `600`) to a bare `/vclaw signin`. The SDK cap is
  600000 ms.
- **Sign-in port preflight.** The sign-in port comes from `oidc.signin-port` in
  the SDK config (default `41720`). Before running `signin`, the main process
  probes it with a bind-and-release; a busy port fails as
  `signin_listener_busy` **before** the SDK can overwrite the winner's pending
  OIDC state.
- **Listener-confirmed auth URL.** The SDK prints the authorize URL before it
  binds. The main process waits (bounded, ~3 s) for `127.0.0.1:<port>` to
  accept a TCP connection, then emits the `auth` step and opens the pane. A
  non-zero `signin` exit suppresses the URL; `EADDRINUSE` classifies as
  `signin_listener_busy`, anything else as `signin_failed`, and a non
  `signed-in` human as `signin_timeout`.
- **Claim link is immediate.** After sign-in, `login --wait 0` is a probe, not
  a 90 s wait. A pending claim's re-issued link is emitted as `claim` at once;
  `signup --wait 0` (SECONDS) also mints its link immediately. Approval is then
  polled with `login --wait 300000` (ms). An approved poll becomes
  `authenticated`; a timed-out poll retains the first valid link.
- **Refresh without restart.** A `claim` step refreshes the inbox snapshot; an
  `authenticated` step forces a refresh. The renderer's linked state and the
  `Connect your agent` affordance follow that snapshot. A pending claim (no
  spool) reports **unlinked**, so the button stays while approval is pending.
- **Bounded cancel.** `vclawIdentity.cancel()` aborts the UI wait. The
  in-process verb cannot be interrupted; it holds the refcounted profile SDK
  env pin until it settles. The flow returns `code: 'cancelled'`, which the
  renderer does not toast.
- **One profile pin for overlapping verbs.** Identity connect, roster polls and
  fabric intents share `VCLAW_HOME` / `VCLAW_CREDS_DIR` through a refcounted
  pin (`vclaw-profile-env.ts`); the last holder restores the baseline. A
  cancelled long `signin` cannot be un-pinned by a later short verb.
- **Verification contexts never mint.** `--packaged-smoke` or
  `VIZMASTER_VERIFICATION=1` / `VCLAW_VERIFICATION=1` skips human sign-in and
  always refuses signup (`signup_refused_in_verification`). `--allow-unapproved`
  is no longer supported: it logs a notice and is ignored. There is no escape
  hatch.

## Build

Run from the repo root on a macOS host, once per arch (`arm64`, `x64`). The
repository floors are Node `24.15.0` (`engines.node >=24.15.0`, `.nvmrc`) and
npm `12.0.2` (`engines.npm >=12.0.2`).

```bash
nvm install && nvm use
npm run toolchain:bootstrap

# only when node_modules/ is absent, stale, or a symlink into another checkout
npm ci
```

A symlinked `node_modules` from the main checkout is not a valid build tree;
`npm ci` from this branch's lock is.

ARM64 (host Electron dist):

```bash
VCLAW_ELECTRON_DIST=node_modules/electron/dist \
  node scripts/release/package.mjs --qa --platform mac --arch arm64 --skip-verify
```

X64 (an arm64 host cannot produce an x86_64 package without an x64 Electron
dist):

```bash
# unpack electron-v<ver>-darwin-x64.zip into /tmp/electron-x64-dist first
VCLAW_ELECTRON_DIST=/tmp/electron-x64-dist \
  node scripts/release/package.mjs --qa --platform mac --arch x64 --skip-verify
```

### The `--skip-verify` decision (explicit, logged)

Without `--skip-verify`, `package.mjs` runs `release:verify` (lint, typecheck,
coverage, bundle, hermetic e2e) as a pre-gate, then runs the post-package
verifier itself. On this tree the pre-gate is red repo-wide: Biome 2.5.8
reports 38,123 errors / 56,909 warnings across 904 files (`tests/` supplies
38,120; the connect-flow files lint to 2 warnings / 0 errors), and the config
is byte-identical to `main`'s. `--skip-verify` is acceptable **only** as a
recorded decision that those pre-gates are already known-red and out of scope
for this QA build. It does **not** relax any post-package gate: the verifier
and smoke commands below are mandatory and are run by hand.

If the pre-gate is fixed before the build, drop `--skip-verify` and let
`package.mjs` invoke the verifier; still record its rc and the smoke result.

## Artifact paths (B1)

`package.mjs` writes `release/mac/<arch>/` and mirrors every top-level file to
`build/mac-<arch>/`:

| Arch | Release directory | Mirror | App bundle inside release dir |
|---|---|---|---|
| arm64 | `release/mac/arm64/` | `build/mac-arm64/` | `release/mac/arm64/mac-arm64/VizMaster.app` |
| x64 | `release/mac/x64/` | `build/mac-x64/` | `release/mac/x64/mac/VizMaster.app` |

Per arch, the directory contains:

- `VizMaster-1.1.25-vizmaster-<arch>.dmg`
- `VizMaster-1.1.25-vizmaster-<arch>.zip`
- `*.dmg.blockmap`, `*.zip.blockmap`
- `latest-mac.yml`, `builder-debug.yml`
- the unpacked app bundle directory above

Do not look under `VizApp/build/release-<sha>/` or any other sha-suffixed
path: those were invented by the previous handoff and do not exist.

## Per-arch gates (B3)

Run these separately from the build, after `--skip-verify`, on the exact
artifacts produced above. `rc=0` for each is a gate.

```bash
node scripts/release/verify-package.mjs --mode qa --arch arm64 \
  --release-directory release/mac/arm64
node scripts/release/verify-package.mjs --mode qa --arch x64 \
  --release-directory release/mac/x64
```

The verifier checks archive integrity, the contained app, the exact native
unpack allowlist and architectures, Electron fuses, and size budgets. Record
the asar bytes and app payload bytes it prints.

Packaged boot smoke, one marker file per arch:

```bash
release/mac/arm64/mac-arm64/VizMaster.app/Contents/MacOS/VizMaster \
  --packaged-smoke=/tmp/vizqa-315-smoke-arm64.json \
  --user-data-dir=/tmp/vizqa-315-smoke-arm64-ud

release/mac/x64/mac/VizMaster.app/Contents/MacOS/VizMaster \
  --packaged-smoke=/tmp/vizqa-315-smoke-x64.json \
  --user-data-dir=/tmp/vizqa-315-smoke-x64-ud
```

Wait for exit and parse the marker. It must contain
`"event":"vclaw-packaged-smoke-ready"`, `"url":"prime-work://app/index.html"`,
`"version":"1.1.25"`, and the product block. A packaged smoke run is a
verification context: it never mints an identity and it does not exercise the
human sign-in.

Artifact/identity assertions, both arches:

```bash
shasum -a 256 \
  release/mac/arm64/VizMaster-1.1.25-vizmaster-arm64.dmg \
  release/mac/arm64/VizMaster-1.1.25-vizmaster-arm64.zip \
  release/mac/x64/VizMaster-1.1.25-vizmaster-x64.dmg \
  release/mac/x64/VizMaster-1.1.25-vizmaster-x64.zip

# app.asar and the shipped extension inside each app
shasum -a 256 \
  release/mac/arm64/mac-arm64/VizMaster.app/Contents/Resources/app.asar \
  release/mac/x64/mac/VizMaster.app/Contents/Resources/app.asar
shasum -a 256 \
  release/mac/arm64/mac-arm64/VizMaster.app/Contents/Resources/extensions/vclaw-agent.js \
  release/mac/x64/mac/VizMaster.app/Contents/Resources/extensions/vclaw-agent.js
```

The shipped `extensions/vclaw-agent.js` sha256 must equal
`scripts/release/dependency-pins.json`
`artifacts.vclawhub-agent.shipped.sha256`
(`c9df3fe573044e61673fd1b4d8c830def00a28e0ec99f888bf9c16736018b3c0`,
1,610,412 B). Both apps are `1.1.25` with `@vclawhub/agent` `3.1.5`; the
machine must be thin (`lipo -archs` reports exactly `arm64` / `x86_64`).

## Matrix prerequisites (B8)

Record each prerequisite as met/blocked before a row is attempted.

- **P1 — operator IdP credentials and timing.** Rows 4–5 need a human at
  `https://auth.vclawhub.com/` and an approval at
  `https://login.vclawhub.com/a/<hash>`. Agents must not enter credentials or
  approve claims on the operator's behalf. Rows 4–5 are operator-blocked until
  the operator is present.
- **P2 — isolated profile.** Every row uses a throwaway `HOME` and Chromium
  `--user-data-dir` through `scripts/qa/vclaw-panel-launch.sh` (or the driver,
  which calls it). Never the operator's default profile. Delete stale
  `Singleton*` files in the throwaway ud dir before relaunch.
- **P3 — host-global port 41720 is serialized.** The callback port is fixed
  (unless `oidc.signin-port` reconfigures it). Only one sign-in may run across
  all apps, arches and lanes at a time. Before each row:
  `lsof -nP -iTCP:41720 -sTCP:LISTEN` must show either nothing or the listener
  this row intentionally started. A pre-existing listener is a prerequisite
  failure; do not kill another lane's process.
- **P4 — unique CDP ports.** Pick unused ports per arch/row (e.g. arm64
  9605/9606, x64 9607/9608); 14222 is refused by the helper (operator NATS)
  and 9555–9557/9560 are commonly taken. A busy CDP port kills the launch.
- **P5 — explicit app.** Pass `--app` to both the helper and the tracked
  driver. The driver's default
  `/Users/chance/Applications/VizMaster.app` is not this build; relying on it
  silently tests a stale app. The driver fails if the bundle/binary is missing,
  but a present stale install still passes that check.
- **P6 — tracked driver.** The driver is now checked in at
  `scripts/qa/vclaw-drive.mjs` (there is no untracked copy). It needs
  `playwright` from the repo's `node_modules`.
- **P7 — skip-verify decision.** Recorded per build, above. It never replaces
  the explicit `verify-package` and smoke gates.
- **P8 — no foreign listener ownership.** A listener on 41720 is PASS-owned
  only when its PID is the launched app or a descendant of that app's main
  PID. Any foreign PID is a FAIL for the row even if the port is technically
  live.

## End-to-end matrix (B2/B4/B5)

Every row is backed by observable evidence: DOM text, `lsof`/`ps` ancestry,
CDP target URLs, the IPC step log, or backend JSON. "Looks right" is not
evidence. Run the same rows on both arches with separate profiles/ports.

| # | Surface | Action | Pass criterion | Prereq |
|---|---|---|---|---|
| 1 | `/vclaw` panel, `Sign in` quick action | Click `Sign in` | Command row is exactly `> /vclaw signin --wait 600000`; panel shows `listening on http://localhost:41720/callback (up to 600s)`; `lsof -nP -iTCP:41720 -sTCP:LISTEN` lists exactly one listener whose PID descends from this run's `APP_PID`. A foreign listener fails. | P2, P3, P5, P8 |
| 2 | `/vclaw` composer | Type `signin`, press Enter | Appended command row is exactly `> /vclaw signin --wait 600000` (millisecond cap, not `600`); the listener that follows is app-owned. | P2, P3, P5, P8 |
| 3 | Top-right `Connect your agent` | Click the button | An `auth` step / pane target carries `https://auth.vclawhub.com/oauth2/authorize?…redirect_uri=http%3A%2F%2Flocalhost%3A41720%2Fcallback…code_challenge=`; the URL appears only after the loopback listener accepts (≤3 s from the progress line, or the documented slow-bind fallback); listener is app-owned. | P2, P3, P5, P8 |
| 4 | Same flow, after IdP sign-in | Complete the human sign-in at the IdP | The claim link `https://login.vclawhub.com/a/<hash>` surfaces within **<2 s** of the human sign-in completing (the IdP callback / `signin` verb resolving) — the `login --wait 0` probe / `signup --wait 0` mint emits it immediately; there is no 90 s or 300 s pre-wait before the link. Source is the IPC `claim` step or the pane target. | P1, P2, P3, P8 |
| 5 | Same flow, claim approval | Approve the claim, then leave the focus pane | Inbox snapshot flips to linked and `Connect your agent` disappears without a restart (button count 0); `/vclaw who` (or the identity read) reports the identity. A still-rendered button or an unlinked snapshot fails. | P1, P2, P4 |
| 6 | Timeout | Dispatch `/vclaw signin --wait 1` | The verb terminates with its own timeout text / `signin_timeout`; the listener closes; no claim URL is surfaced; no identity is minted. | P2, P3 |
| 7 | Replay / negative | While row 1's listener holds 41720, start a second `Connect your agent` (or a second `signin --wait`); also replay an expired pending attempt | The second attempt is refused before `signin` runs as `signin_listener_busy` (the preflight) or, if it reaches the SDK, terminates with `invalid_state`/timeout; the first attempt's pending state is not overwritten; no claim URL and no mint from the loser. | P2, P3 |
| 8 | Verification context | Launch with `--packaged-smoke=<abs>` and click `Connect your agent` | Human sign-in is skipped; flow is login-only; signup is refused as `signup_refused_in_verification`; `--allow-unapproved` is ignored with its stderr notice; no identity is minted. Marker proves boot only. | P2, P5 |

### Driver note (B6)

Driver command per arch:

```bash
node scripts/qa/vclaw-drive.mjs \
  --app "$PWD/release/mac/arm64/mac-arm64/VizMaster.app" \
  --port 9605 \
  --profile-dir /tmp/vizqa-315-arm64-home \
  --ud-dir /tmp/vizqa-315-arm64-ud \
  --probes all \
  --out /tmp/vizqa-315-arm64-report.json \
  --shots /tmp/vizqa-315-shots-arm64

node scripts/qa/vclaw-drive.mjs \
  --app "$PWD/release/mac/x64/mac/VizMaster.app" \
  --port 9607 \
  --profile-dir /tmp/vizqa-315-x64-home \
  --ud-dir /tmp/vizqa-315-x64-ud \
  --probes all \
  --out /tmp/vizqa-315-x64-report.json \
  --shots /tmp/vizqa-315-shots-x64
```

Add `--human-wait <seconds>` with the operator present for rows 4–5; without
it those rows are recorded BLOCKED and the driver exits 2 (0 = all selected
rows PASS, 1 = FAIL/fatal, 2 = BLOCKED/SKIP only). The driver's six numbered
probes cover matrix rows 1–3 (probes 1–3), 4, 5, and 6+7 combined (probe 6
runs both the timeout and replay cases); row 8 is a manual
`--packaged-smoke`/verification run.

At `4747d0e8` the tracked driver's `expectedEcho` and its probe-1/2 evidence
strings expect `> /vclaw signin --wait 600000`, matching the renderer's
normalization. Probe 2 is a gate: `600` is NOT an acceptable echo and
must never be recorded as PASS. The earlier `--wait 600` mismatch in the
driver is closed by `4747d0e8`; no local driver edits are part of this
handoff.

## Evidence to record

Per arch, in this lane doc (or an appended dated result section):

- Exact `git rev-parse HEAD` and empty `git status --porcelain`, captured
  before the build; Node and npm versions observed.
- Build command, `--skip-verify` decision and its reason, rc, duration.
- dmg/zip/app.asar sha256 and bytes for each arch; the two app bundle paths.
- Shipped `extensions/vclaw-agent.js` sha256 and size versus the dependency
  pin.
- `verify-package` rc and printed payload sizes for each arch.
- Smoke marker JSON for both arches.
- Each matrix row as PASS/FAIL/BLOCKED with the actual probe output
  (command row text, panel lines, `lsof` line plus PID ancestry to `APP_PID`,
  CDP targets, IPC steps, inbox JSON, byte timestamps proving the <2 s claim
  emission), screenshots, and report JSON paths.
- Every skipped row with its unmet prerequisite named, and who owns it
  (operator for P1; build host for P3/P4).

## Known risks and residual constraints

- The callback port is fixed at 41720 (host-global) unless `oidc.signin-port`
  changes it. A second sign-in is refused by the preflight; a foreign process
  holding the port blocks all sign-ins.
- The sign-in window is 10 minutes. After it closes the listener is gone and
  the printed URL is dead; the human must restart the flow.
- The listener is IPv4-only (`127.0.0.1`); `[::1]:41720` refuses, so a browser
  resolving `localhost` to IPv6 only can miss the callback.
- The SDK prints the authorize URL before binding; the app's ~3 s listener
  confirmation narrows that race. A bind slower than the confirmation window
  falls back to emitting the URL (observable neither way), so a pathological
  slow bind can still open the pane before the port accepts.
- Cancel releases the UI but does not interrupt the in-process verb. Until it
  settles it keeps the profile env pin, and an immediate retry can be refused
  as `signin_listener_busy` while the old listener closes.
- A pending claim reports unlinked by design (signup writes credentials before
  approval); the Connect button stays visible until the `authenticated` step
  forces the refresh.
- `signup --wait` is SECONDS; `signin`/`login --wait` are MILLISECONDS. A
  seconds value in a login poll, or a milliseconds value in signup, changes
  the behavior without any error.
- Verification contexts never mint. `--allow-unapproved` no longer restores
  the old escape hatch.
- x64 under Rosetta is slow on first composer dispatch (model-catalog
  timeout); it must still land the exact normalized argv. Compare artifact
  architectures with `lipo`, not with the host.

## Superseded result records (B7)

These were real results for older commits and are **not** evidence for the
`4747d0e8` build. Do not copy their hashes or PASS rows forward.

| Record | Source | Artifacts / hashes | Status |
|---|---|---|---|
| Previous section of this doc | `232df96c` + `de615244` | arm64 dmg `09b32bae…`, zip `f8141326…`, asar `83df9027…`; x64 dmg `b930730a…`, zip `40d76c82…`, asar `ca59180a…` (still present in `release/mac/<arch>/` and `build/mac-<arch>/`) | **SUPERSEDED by 4747d0e8**; rebuild overwrites these paths |
| `2026-12-09-vizapp-315.md` N9AG section | `5bf86f8f` | arm64 dmg `aa97a1d0…`, zip `4689be10…`; x64 dmg `e1edd3ca…`, zip `333c4a05…` | **SUPERSEDED by 4747d0e8**; historical only |
| `2026-12-09-vizapp-basic-e2e.md` packaged gate | `dc543227` / `aa74e2d0` | arm64 dmg `be9d0952…` (267,890,764 B), zip `e14a4456…`, asar `7d32528a…` | **SUPERSEDED by 4747d0e8**; it used `--skip-verify` and did not run `verify-package` |
| Any `/Users/chance/Applications/VizMaster.app` (1.1.24 or a stale 1.1.25 install) | older install | shipped extension `3e8b2944…` (1.1.24) or the 1.1.25 pin | Not this build; always pass explicit `--app` |

The 1.1.25 artifact names are unchanged across these builds; only the hashes
differ. This is exactly why the build commit and hashes must be recorded
together.

## Reviewed backlog (B0–B8)

| Item | Status | Evidence in this doc |
|---|---|---|
| B0 stale `232df` pin | closed | Final build tip `4747d0e8`, code semantics `cdc721d3`; HEAD/status/node/npm capture commands; ancestor guard |
| B1 wrong artifact paths | closed | `release/mac/<arch>/`, `build/mac-<arch>/`, exact file names and app bundle paths |
| B2 matrix rewrite | closed | Rows 1–8 above, per-row evidence and prerequisites |
| B3 verify vs `--skip-verify` | closed | Separate per-arch `verify-package` commands; explicit skip decision and limits |
| B4 prompt claim / refresh / button | closed | Row 4 (<2 s claim), row 5 (refresh, button disappears) |
| B5 timeout / replay / negative rows | closed | Rows 6, 7, and the verification row 8 |
| B6 driver path, app default, toolchain, x64 dist | closed | Tracked `scripts/qa/vclaw-drive.mjs` at `4747d0e8` expects `--wait 600000`; explicit `--app`; Node/npm floors; `VCLAW_ELECTRON_DIST` for x64 |
| B7 stale 1.1.25 artifacts | closed | Superseded table with the older hash sets, including the `--skip-verify` basic-e2e build |
| B8 prerequisites / operator blocks | closed | P1–P8, including isolated HOME, serialized 41720, unique CDP ports, operator IdP, driver, skip-verify |

No code or driver item is left open in this backlog. B0–B8 are closed for the
`4747d0e8` handoff; the remaining rows are operator-blocked only where P1
(human IdP sign-in/claim approval) applies, and every build/QA result is still
to be produced and recorded against the exact tip above.


## SUPERSEDED - 9a2d result

The 9a2d QA result recorded here previously is superseded and must not be used:
the 9a2d source predates the OMP 19.4.9 harness and the per-row isolated driver.
It is retained only as history; no artifact, hash or row from 9a2d is cited by the
eacdc result below.

## Result - QA build from eacdc859 with OMP 19.4.9 (2026-12-09, vclaw-c3920c)

Build source: two isolated worktrees at **`eacdc859c6c186552f8d35b87c247f7dbe39c66c`**,
clean before the build, both remotes agreeing; app `1.1.25`; payload
`1.0.0+20261206.0a26134`; Node `v24.15.0`, npm `12.0.2`. Built with
`scripts/release/package.mjs --qa --platform mac --arch <arch> --skip-verify`
(then the separate verifier gate). Verifier/gate budget file is the explicit
**`7a52b8c1`** raise ("raise x64 package budget for OMP 19.4.9"), not the
pre-fix 645 MiB ceiling. No 9a2d artifact, hash or row is reused.

| | arm64 | x64 |
|---|---|---|
| Build rc | 0 | 0 |
| Arch / version | arm64 / 1.1.25 | x86_64 / 1.1.25 |
| OMP harness | 19.4.9, `ed141c10212420d54b5648db8aa6464c6e45784be8e773cace2f6db6299a2682`, 294,767,920 B | 19.4.9, `52d2b2e6d6783ab2e68f829068b47ea60c428c17bd551c698ea3ae67924d5f82`, 308,231,840 B |
| appBytes | 667,816,820 B (636.88 MiB) | 682,817,484 B (651.19 MiB) |
| DMG | 284,087,432 B - `a7bed638ac9152a82e81c8c3cbc0b02ec36226a780f97ed2a5fd95b4d4901a2b` | 295,228,804 B - `dcc38a93146a517dd4ac747ab5adf350769ec12e891ee2502b9792fd6348eb92` |
| ZIP | 276,024,503 B - `5fddeb4dd00fd96714477e6dfa52951c0209e23962694ea562c262b99bb030d4` | 287,162,976 B - `a25460f0b92d044ca47634b0b8f13e3eddd174692a0467446020a3aa7209641f` |
| app.asar | 109,198,564 B - `ba06adad284ab7b652ea56f36f28ea95b4b7a395deeed85bd3830b6fc27f671c` | 107,687,164 B - `f29b49e8b4a09cd4236cfd462878ac005fd3741887dccfe6a817b93a8fa132b3` |
| verify-package (7a52 budget) | **rc=0** (asar 104.14 / app 636.88 / dmg 270.93 / zip 263.24 MiB) | **rc=0** (asar 102.70 / app 651.19 / dmg 281.55 / zip 273.86 MiB) |
| packaged smoke | **rc=0**, `vclaw-packaged-smoke-ready`, `prime-work://app/index.html`, 1.1.25 | **rc=0**, same |

### x64 6.3 MB budget failure: attribution

The pre-raise verifier failed the x64 **application bundle**:
`682,817,484 B (651.19 MiB) > 676,331,520 B (645.00 MiB)` by **6,485,964 B**.
The dmg/zip were also above the old ceilings (281.55 > 275 MiB; 273.86 > 265 MiB).

Attribution is exact: the x64 app grew by **58,020,384 B** over the 9a2d x64 build
(624,797,100 -> 682,817,484), and the official OMP x64 binary grew by exactly
**58,020,384 B** (250,211,456 -> 308,231,840). The app.asar is unchanged
(107,687,164 B in both). So the overrun is the larger official OMP 19.4.9 x64
harness, not app code. `7a52b8c1` raises the shared ceilings to the next 5 MiB
steps with the measured cause recorded: app 655, dmg 285, zip 275 MiB; all
eacdc x64 metrics fit, and arm remains inside the same ceilings.

### OMP 19.4.9 affected paths (official build, fork patches absent)

Bundled harness is `omp/19.4.9` (hashes above). The documented vclaw-fork
additions are absent in the official build: binary string probes return 0 for
`publish-kb`, `session_command`, and `command_scoped_abort`. Base RPC v2 panel
commands work (rows below). SDK compatibility note: agent-sdk 3.1.5, source
build `1198deae`.

### QA safe-storage isolation (observable per row)

QA-only, worktree-local launch-helper/driver changes (NOT committed): setting
`VCLAW_QA_MOCK_KEYCHAIN=1` appends Chromium `--use-mock-keychain`; the helper
prints, per launch, `isolation keychain=mock(--use-mock-keychain) ud=<fresh per-row UD>
local-state-before=absent copied=no` and the launched argv. The tracked eacdc
driver already gives each row a fresh launch/stop with its own suffixed
HOME/UD; no Local State is copied; no `security`/keychain command is run; the
operator login/Chromium keychain is never read, reset or entered. All 8 row
launches (4 arm + 4 x64) carry the isolation line and argv flag. For x64
(Rosetta cold start) only the cosmetic readiness waits were extended
(tab 10s->120s, panel 60s, composer 120s); pass criteria unchanged; arm used the
stock waits.

### Matrix (driver `scripts/qa/vclaw-drive.mjs`, explicit `--app`, 41720 serialized)

| Row | arm64 | x64 |
|---|---|---|
| 1 Sign in listener | **PASS** (app-owned PID 57438) | **PASS** (app-owned PID 27643) |
| 2 Composer `signin` normalization | **PASS** (`> /vclaw signin --wait 600000`; listener PID 59524) | **FAIL** - composer did not append the command row (before=0, after=0); screenshot `02-row2-composer.png` |
| 3 Connect your agent auth URL | **PASS** (ipc-step URL; listener PID 61599) | **PASS** (ipc-step URL; listener PID 31079) |
| 6 Negative timeout/replay | **PASS** (both attempts terminated, no claim URL) | **FAIL** - a `signin --wait 1` attempt produced no completed output row within 120s; screenshot `06-row6-negative.png` |
| 4-5 | **BLOCKED** (operator IdP/claim; no credentials entered or approvals) | **BLOCKED** (same) |

**Verdict (lead decision, 2026-12-09):**
- **ACCEPTED - arm64 QA only.** eacdc arm64 gates are green and rows 1,2,3,6 PASS;
  this is the arm64 QA evidence of record.
- **HELD - x64.** Not a dual-arch release: verifier/smoke are green under the
  explicit 7a52 budget, but x64 rows 2 and 6 FAIL under Rosetta. Together with the
  observed OMP model-catalog timeouts and audio-service glitches, these are the
  **remaining release blocker** and a separate x64 triage backlog.
- Safe-storage isolation accepted as the QA method (8/8 launches: mock keychain,
  fresh per-row UD, no Local State copy, operator keychain untouched).
- The 9a2d section above remains SUPERSEDED; this eacdc result is the current record.
- No public release, no dual-arch acceptance, and no commit/push beyond the
  already-pushed `7a52b8c1` budget commit.

### Evidence paths

- Builds/verifiers: `/tmp/viz315c-arm64/`, `/tmp/viz315c-x64/`; logs
  `/tmp/viz315c-{arm64,x64}-build.log`, `-verify2.log`; smoke markers in temp dirs.
- Matrix: `/tmp/vizqa-315c-arm64-report.json`, `/tmp/vizqa-315c-x64-report3.json`;
  per-row launch logs `/tmp/vizqa-315c-{arm64,x64}-home*-row*/launch.log`;
  screenshots `/tmp/vizqa-315c-shots-arm64/`, `/tmp/vizqa-315c-shots-x64c/`.
- x64 budget attribution: `/tmp/viz315c-x64-verify.log` (pre-raise failure) and
  `/tmp/viz315c-x64-verify2.log` (7a52 pass).
