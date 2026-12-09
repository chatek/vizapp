# VizApp basic pre-release e2e - 2026-12-09 (round 2, post-decision)

Worker: `vclaw-c3920c` (current-project e2e owner). Lead decision: **authorize the
test/fixture/driver fixes; keep the hardened release gate.** This record
supersedes the round-1 findings where it differs. The spec, skill, and launcher
landed in `dc543227` (`fix(vclaw): align vclaw-sdk 3.1.5 and complete e2e
gates`); this evidence record is committed and pushed on the same branch.

Worktree: `/private/tmp/vizapp-pin-315` (branch `bump/vclaw-sdk-3.1.5`).
Commits for this work: `dc543227` (spec, skill, launcher, dependency pins),
`aa74e2d0` (final dual-gate record), plus follow-up evidence corrections on top;
all pushed to `origin`. Base: `a98e1c12 feat(vclaw): vendor
vclaw-sdk 3.1.5`. App `1.1.25`, vclaw-sdk
`3.1.5` (pin revision `1198deae…`, shipped extension
`c9df3fe573044e61673fd1b4d8c830def00a28e0ec99f888bf9c16736018b3c0`).
Node `24.15.0`, npm `12.0.2`, Playwright `1.62.1`, macOS arm64 real display.

## What changed after the decision (landed in `dc543227`)

- The **correction agent's `packaged-goal.spec.ts` work was preserved**: fuse
  classification, the documented `--packaged-smoke` readiness gate
  (`vclaw-packaged-smoke-ready`, renderer URL, package version, exit 0), the
  asynchronous-seeding poll and awaited teardown.
- Extended only its **opt-in full-goal path** (`VCLAW_E2E_FULL_GOAL=1`):
  - driven **over CDP** (`--remote-debugging-port`) against the packaged
    executable, so the same **hardened** package can be exercised with **no fuse
    changes** (RunAsNode and CLI-inspect stay disabled);
  - clean-home fixture now installs the seeded provider keys through the app's
    supported bridge (`providers.saveApiKey`) - copying `provider-keys/*.key`
    alone measured `available: 0`;
  - selects a model **from a provider that was just keyed** (the automatic
    fallback can pick a model with no credential in a clean home);
  - keeps the clean-home assertions (seeded `BUILD.json`, `.omp/tools/
    build-vizshow.ts`, done build + standalone render) and awaits app teardown
    before `rmSync`.
- Default release gate unchanged: hardened (or any) package without
  `VCLAW_E2E_FULL_GOAL=1` runs the packaged-smoke gate only.
- Fuses in the shipped app were **not** weakened, no RunAsNode re-enable, no
  fuse-relaxed copy used as release evidence.

## Complete routine suite (default release gate) - GREEN

Command (from the worktree):

```sh
VCLAW_E2E_APP=/private/tmp/vizapp-pin-315/release/mac/arm64/mac-arm64/VizMaster.app \
  npm run test:e2e
```

Result: **rc=0, 7 passed, 1 skipped, 17.4 s** (`npm run build` typecheck +
bundle, then Playwright). Log `/tmp/viz315-e2e-r4.log`.

| Test | Status |
|---|---|
| `app.spec.ts` (6 feature tests: boot, preload 24-group surface, seeded VizShows, OMP prompt routing, sidebar persistence, console clean) | PASS |
| `landing-share.spec.ts` owner grants/revokes | SKIP (expected env skip: standalone worktree has no `/private/tmp/cloud/landing` workspace) |
| `packaged-goal.spec.ts` release gate | **PASS** - `E2E: packaged app hardened=true`; `E2E: vclaw-packaged-smoke-ready prime-work://app/index.html (version 1.1.25)` (1.9-2.1 s) |

Packaged app used: built from this branch with
`npm run package:mac:local-qa -- --skip-verify` (`pkg_rc=0`); version `1.1.25`;
`app.asar` `7d32528a4c0c22c5ff81b64d419c102948054883c1196d1cf0c9317eb8029d06`;
extension `c9df3fe573044e61673fd1b4d8c830def00a28e0ec99f888bf9c16736018b3c0`
(== pin); dmg `267,890,764 B`
`be9d0952fe5a6c359228daa3df87c6a42198d4df47d1c5e81b5859e5cb6275e9`;
zip `e14a4456949355560ee360970211b2be456b62b4048fc3a367c587f54e87d68a`.
Note: the QA package command used `--skip-verify`, so `verify-package` gates were
not part of this build.

## Opt-in full goal (CDP) - method and measured state

Command:

```sh
VCLAW_E2E_APP=…/release/mac/arm64/mac-arm64/VizMaster.app VCLAW_E2E_FULL_GOAL=1 \
  npx playwright test tests/e2e/packaged-goal.spec.ts
```

Method: spawn the hardened executable with `--remote-debugging-port`, attach
`chromium.connectOverCDP`, take `prime-work://app`, poll seeding (~3 s measured),
install provider keys via `providers.saveApiKey`, select a model from an
installed provider, submit one prompt, poll `~/.vizmaster/vizshow/*/BUILD.json`
for `status: done`, assert the standalone render, then close CDP and await app
exit before cleanup.

Measured fixture facts (clean home, operator auth.json + provider keys copied):

| Measurement | Result |
|---|---|
| Catalog with copied key files only | `available: 0` (total 1139) - UI "No model available" |
| After `providers.saveApiKey('zai', key)` via the app bridge | `available: 4` (zai GLM models) |
| Prompt with no model selected | no session directory created |
| Prompt after explicit model selection | session created in ~5 s |
| Auto-fallback model chosen (clean home) | `anthropic/claude-fable-5` -> OMP log `No credential for anthropic/claude-fable-5`; turn fails |
| Explicit GLM model of the VizMaster gateway | `No credential for vclaw/glm/glm-5.3-flash`; turn fails |

An earlier opt-in run with the **copy-only** fixture failed after the full
8-minute build poll (`/tmp/viz315-fullgoal.log`; no build). With the key-install
fixture above, the full goal is now green - see below.

## `/vclaw` panel probes (packaged app, isolated profiles) - GREEN

Launcher: `bash scripts/qa/vclaw-panel-launch.sh --port 9601/9602/9604
--profile-dir /tmp/viz315-panel*-home --ud-dir /tmp/viz315-panel*-ud --app
…/VizMaster.app` (`launch_rc=0`, composer enabled without an existing session).

| Probe | Chip | Evidence (first lines) | Class |
|---|---|---|---|
| `/vclaw status` | failed | `identity not onboarded`, `claim —`, `site absent (optional)`, `tier P unavailable` | PASS (expected sterile state) |
| `/vclaw status --deep` | failed | same fields + `inbox 0 unread`, 8 providers, `peers 0 cached`, `next … login` | PASS (expected state; completes ~16 s) |
| `/vclaw peers` | failed | `no identity and no cached roster — run vclaw-agent vclaw login first` | PASS (expected state) |
| `/vclaw capabilities` | ok | `room.durable: yes`, `room.history.replay: yes`, `room.history.readmarker: absent …` | PASS |

Captures: `/tmp/viz315-panel/` (screenshots + `results.json`; `status --deep`
re-probe screenshot `status_deep2.png`).

## Known robustness defect (pre-existing, logged not accepted-as-regression)

Submitting a prompt with no model available **closes the window** instead of
surfacing an error (reproduced on this `1.1.25` branch and on the installed
`1.1.24`, so it predates 3.1.5). Evidence: `/tmp/viz315-goal3`,
`/tmp/viz315-fixture-probe`, app exits code 0 under the Electron driver; page-only
close over CDP.

## Evidence paths

- Suite: `/tmp/viz315-e2e-r4.log` (green), `/tmp/viz315-e2e-r2.log` (earlier
  green smoke run), `/tmp/viz315-e2e-r3.log` (typecheck red before the test-code
  fix)
- Goal runs: `/tmp/viz315-fullgoal.log` (copy-only fixture, 8 min no build),
  `/tmp/viz315-turn`, `/tmp/viz315-glm`, `/tmp/viz315-zai` (fixture/model
  measurements), `/tmp/viz315-fixture-probe`, `/tmp/viz315-avail`
- Panel: `/tmp/viz315-panel/`, `/tmp/viz315-panel-launch.log`
- Packaging: `/tmp/viz315-package.log`
- Test changes: `tests/e2e/packaged-goal.spec.ts` landed in `dc543227`
  (`fix(vclaw): align vclaw-sdk 3.1.5 and complete e2e gates`), which also
  carried the skill, panel launcher, and dependency pins. This evidence file's
  final update is committed on top.


## Opt-in full goal (CDP) - GREEN (final)

Command:

```sh
VCLAW_E2E_APP=…/release/mac/arm64/mac-arm64/VizMaster.app VCLAW_E2E_FULL_GOAL=1 \
  npx playwright test tests/e2e/packaged-goal.spec.ts
```

Result: **rc=0, 1 passed, 2.6 min** (`/tmp/viz315-fullgoal2.log`):

```
E2E: packaged app hardened=true
E2E: model selected: Model: DeepSeek V4 Flash
E2E: build 20261208T192654Z-build-me-a-vizshow-a-bar-3308 at …/.vizmaster/vizshow/…
```

- Driven over CDP against the **original hardened package**; fuses unchanged
  (`RunAsNode` / CLI-inspect remain disabled), no fuse-relaxed copy used.
- Fixture: operator auth.json + provider keys copied, keys installed through
  `providers.saveApiKey`, model chosen from an installed provider; clean-home
  seeding and teardown assertions kept (poll ~3 s seeding, await app exit before
  `rmSync`).
- The turn wrote `src/tutorials/quarterly-revenue-bar.tsx`, then produced the
  done vizshow build; the spec asserted `BUILD.json status=done` and the
  standalone render.
- Prototype evidence that the fixture is the difference: copy-only keys ->
  `available: 0`; `saveApiKey` -> `available: 4`; no selection -> no session;
  selection -> session in ~5 s (zai GLM-4.7 run had agent writes but needed more
  than the 5-minute manual window; the spec's 8-minute poll covers it).

## Final status

- Default release gate (hardened packaged-smoke): **GREEN** - complete routine
  suite `7 passed, 1 expected skip`, rc=0 (`/tmp/viz315-e2e-r4.log`).
- Opt-in CDP full goal on the same hardened package: **GREEN** (above).
- `/vclaw` panel probes: **GREEN** (above).
- Known pre-existing robustness defect remains logged: prompt submission with no
  model available closes the window instead of surfacing an error (1.1.24 too).
- Versions under test: app `1.1.25`, `vclaw-sdk 3.1.5` on
  `bump/vclaw-sdk-3.1.5`.
- Specs and gates: `dc543227`; this evidence file committed on top. No working
  tree left behind.
