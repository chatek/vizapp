---
name: vclaw-panel-e2e
description: Run end-to-end tests of in-app /vclaw commands on the packaged VizMaster desktop app — launch an isolated profile, drive the VClaw inspector-tab chat over CDP, capture ARC response rows, handle signin/claim, and classify every non-pass against the backend. Use when verifying /vclaw against a new vclaw-sdk build, checking the VClaw panel UI, or reproducing a reported /vclaw error.
---

# VClaw panel E2E

`/vclaw` commands exist only inside the **VClaw inspector tab's own chat** (its
composer + the vclaw ARC response rows). The left/default composer is the
user's local OMP agent chat — never drive it for `/vclaw` tests.

This skill complements `.cursor/skills/verify-vclaw/` (sidebar, Settings,
Capabilities). Here the surface is the panel chat and the SDK verbs.

## What you can prove

- Command dispatch and argument validation for the full verb surface
  (`status`, `status --deep`, `doctor`, `who`, `peers`, `list`, `capabilities`,
  `inbox`, `registry`, `pears`, `config show|path|validate`, `provider list`,
  `init`, room verbs `names|join|history|me|notice|msg|topic`, `send`, `dm`,
  `chain`, `buddy`, `follow|approve|revoke`, `share`, `fetch`, `publish-kb`,
  `bind`, `reauth`, `up`, `down`, `login`, `signup`, `signin`, `arc`).
- State gates and their backend truth (claim pending → `403 agent_not_claimed`;
  claim approved → `steward` line; `who` roster vs the fabric).
- Packaging identity: shipped `extensions/vclaw-agent.js` sha256 ==
  `dependency-pins.json` `artifacts.vclawhub-agent.shipped.sha256` (the SDK pin).

## Dependencies

- Packaged app (installed `/Users/chance/Applications/VizMaster.app`, or a QA
  build under `release/mac/<arch>/`).
- Node 24 (`~/.nvm`), `playwright` from `VizApp/node_modules`.
- Optional: `nats-server` (local fabric experiments only).
- Operator click for `signin` (IdP) and agent-claim links.

## Procedure

1. **Launch isolated** (mandatory; never the operator's profile):

   ```bash
   bash scripts/qa/vclaw-panel-launch.sh --port 9560 \
     --profile-dir /tmp/va-e2e-home --ud-dir /tmp/va-e2e-ud
   # prints CDP_URL, PANE_TARGET_URL, APP_PID
   ```

   Manual equivalent:

   ```bash
   HOME=/tmp/va-e2e-home XDG_CONFIG_HOME=/tmp/va-e2e-home/.config \
   /path/to/VizMaster.app/Contents/MacOS/VizMaster \
     --remote-debugging-port=9560 --user-data-dir=/tmp/va-e2e-ud
   ```

   Initialization: `$PROFILE/.vizmaster/config/vclaw.yaml` controls the client —
   `fabric.server` (point at `wss://nats.vclawhub.com` for a real `who` roster;
   the app otherwise injects its own bare local NATS and `who` times out) and
   optional `cloud.server`. Tokens live at `$PROFILE/.config/pi-a2a/server.seed`
   (site plane) and `$PROFILE/.vizmaster/pi-a2a/nats-ipc.conf` (`doctor`
   site-fabric check). Completion: CDP answers and `/json/list` shows
   `prime-work://app/index.html`.

2. **Drive the panel** (either the durable driver or inline Playwright):

   ```bash
   node scripts/qa/vclaw-drive.mjs --port 9560 --commands "/vclaw status|/vclaw who"
   ```

   Inline skeleton: `chromium.connectOverCDP('http://127.0.0.1:<port>')`, take
   the `prime-work://` page, click `getByRole('tab', { name: 'VClaw' })`, then
   the panel:

   - panel: `#inspector-panel-vclaw`
   - composer: `textarea[aria-label="VClaw command"]` (Enter submits)
   - rows: `li[class*="inspector-vclaw__row--output"]` containing
     `code[class*="__verb"]`, `span[class*="chip--ok|--failed"]`,
     `p[class*="__body"]`; command echo rows are `row--command`, notices are
     `row--notice`.
   Completion: per command, the last output row changes and its `__verb`
   matches the command.

3. **Capture contract** (the only reliable one): after each command, poll
   until the **last** output row's text differs from the baseline, then record
   verb + chip + body. `results.json` + one screenshot per command. Do NOT
   gate on row *counts* (the list saturates) and do NOT slice `body` innerText
   deltas (panel re-renders duplicate history).

4. **Interactive auth** (`signin` / claim):
   the panel's `Sign in` quick action dispatches `/vclaw signin --wait 600`.
   Extract the `https://auth.vclawhub.com/oauth2/authorize?...` URL from the
   newest output row, verify a listener is live on `127.0.0.1:41720`
   (`lsof -nP -iTCP:41720 -sTCP:LISTEN`), then hand the URL to the operator.
   A `signin` output is only usable while that listener is live: the IdP
   redirects to `http://localhost:41720/callback`. A background `--wait` run
   is capped at 600000 ms. Agent claim is a separate link
   (`https://login.vclawhub.com/a/<id>`) and is required before
   `who`/`reauth`/`up` can mint a token. Re-run `/vclaw status --deep`
   afterwards and assert the `claim approved` line.

5. **Backend assertions**:
   - claim: `curl 'https://api.vclawhub.com/v1/agent/status?nkey=<U-form>'`
     → `{"claimed":true,"state":"registered"}`.
   - `who`: roster line includes expected peers; compare with
     `/vclaw peers --tier cloud`.
   - `arc`: `SASL verified` line.

6. **Classify every command** as one of: `PASS`, `PASS(expected: usage|state|
   plane)` (exit-2 usage text; claim-time 403; site-plane auth without
   credentials; tier-P helper absent), `WRONG-VERB` (unknown verb for a real
   verb — a defect), `FAIL` (anything else). Report PASS/FAIL counts only
   inside a commit-addressed record (`docs/lanes/…`), per `docs/validation.md`.

## Pitfalls (all measured)

- **Wrong composer**: driving `textarea[aria-label^="Message"]` (the left
  composer) silently exercises the local agent, not `/vclaw`.
- **Hidden duplicate textarea**: `locator('textarea').last()` may resolve to a
  hidden element; always select by aria-label inside the panel, or
  `getByRole('combobox', { name: 'Message OMP' })` for the main one.
- **Row-count guards saturate** once the panel list caps — later commands show
  no "new" row and look timed out. Use last-row text change.
- **innerText deltas contaminate**: re-rendered rows and retained URLs (e.g. an
  old auth link) appear in every delta. Prefer structured row reads.
- **Session logs go stale**: `~/.vizmaster/agent/sessions/…jsonl` records
  `customType:"vclaw_cmd"` output, but a session that ended (`session_exit`)
  never grows; new commands create a new session file. Poll the DOM, not a
  frozen file.
- **Env vars do not reach the extension**: `SYNADIA_LOCAL_NATS_URL/TOKEN` set on
  the Electron launch are not forwarded to the harness child; the client reads
  `vclaw.yaml` instead. The app itself injects its own bare `nats-server`
  (random port, `-js`, no auth) for local-plane use.
- **`who` needs a JWT-capable fabric**: it authenticates a minted agent JWT
  (`connectViaJWT`). Against the app-injected bare server it stalls →
  `cannot reach the fabric … timeout`. Point `fabric.server` at
  `wss://nats.vclawhub.com` to get a real roster.
- **Site-plane verbs are separate**: `list`/`names`/`join`/`history` use
  `SITE_NATS_URL` (env or `nats://127.0.0.1:14222`) plus a token from
  `~/.config/pi-a2a/server.seed`; a raw hex token is rejected
  (`no server token`) and a mismatched one yields `Authorization Violation`.
  Only the pi-a2a-standard seed/fabric satisfies them.
- **Ports**: `14222` belongs to the operator session's NATS; CDP ports collide
  across lanes (9555/9556/9557/9560 seen); the app's local NATS picks a random
  port. A busy CDP port kills the launch (`bind() failed: Address already in
  use`) — always pick an unused one.
- **Single-instance lock is per `--user-data-dir`**: a reused dir with stale
  `SingletonLock/SingletonCookie/SingletonSocket` blocks relaunch — delete them.
- **Hardened fuses**: Playwright `_electron.launch` hangs on packaged builds
  (`RunAsNode` off). CDP via `--remote-debugging-port` is the only automated
  path; `--packaged-smoke` proves boot readiness only and never mints identity.
- **`init` needs providers**: it stops at step 4 unless `models.yml` has ≥2
  providers incl. `glm`; `provider add --write-omp glm` fixes it.
- **Plain `/vclaw signin` prints a dead link**: the SDK default is `--wait 0`,
  which prints the authorize URL and returns without starting the loopback
  listener; the IdP redirect to `http://localhost:41720/callback` is then
  refused (`This site can't be reached / localhost refused to connect`). The
  panel quick action and `normalizeVclawCommand` force `--wait 600`; keep an
  explicit `--wait` on any `signin` you dispatch by hand.
- **Cleanup**: stop only the instance you launched (`--stop` in the helper /
  recorded PID); never `pkill` patterns — other lanes run VizMaster too. Long-
  lived helper NATS processes must be registered with `o2ctl services add`.
- **Do not wrap the launch in `timeout`**: `timeout … bash vclaw-panel-launch.sh`
  makes the app die seconds after the helper returns (process-group signal on
  wrapper exit). Launch plainly and stop with `--stop`.
- **Secrets**: the launch helper never copies the operator's credentials by
  default. `--copy-operator-token` seeds the operator session's `server.seed`
  into the throwaway profile and must only be used with operator approval; any
  `/tmp` profile containing a copied token must be deleted after the run.

## Evidence to record

Commit-addressed lane record (`docs/lanes/<date>-vclaw-panel-e2e.md`) with:
source commit + clean-tree state, package provenance (dmg/zip/asar sha256,
shipped `vclaw-agent.js` sha256 vs SDK pin), per-verb PASS/expected/FAIL table,
backend JSON for claim, roster lines, screenshots/results paths, and every
skipped or env-blocked command with its prerequisite named.
