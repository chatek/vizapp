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

- Packaged app built from the exact tip named in the handoff
  (`4747d0e8` for the 2026-12-09 two-step fix: `cdc721d3` + corrected driver).
  Always pass its bundle path explicitly; the installed
  `/Users/chance/Applications/VizMaster.app` is only a fallback and is usually
  a stale build.
- Node 24.15.0+ (`.nvmrc`), npm 12.0.2+, `playwright` from the repo's
  `node_modules`.
- Tracked driver: `scripts/qa/vclaw-drive.mjs` (there is no untracked copy).
  It calls `scripts/qa/vclaw-panel-launch.sh` itself.
- Optional: `nats-server` (local fabric experiments only).
- Operator click for `signin` (IdP) and agent-claim links.

## Procedure

1. **Launch isolated** (mandatory; never the operator's profile):

   ```bash
   bash scripts/qa/vclaw-panel-launch.sh --port 9605 \
     --app "$PWD/release/mac/arm64/mac-arm64/VizMaster.app" \
     --profile-dir /tmp/va-e2e-home --ud-dir /tmp/va-e2e-ud
   # prints CDP_URL, PANE_TARGET_URL, APP_PID
   ```

   Use a unique `--port`, `--profile-dir`, and `--ud-dir` per lane/arch
   (`release/mac/x64/mac/VizMaster.app` for x64). Port 14222 is refused
   (operator NATS); 9555–9557/9560 are commonly taken. Never let the helper
   fall back to the installed app.

   Manual equivalent:

   ```bash
   HOME=/tmp/va-e2e-home XDG_CONFIG_HOME=/tmp/va-e2e-home/.config \
   "$PWD/release/mac/arm64/mac-arm64/VizMaster.app/Contents/MacOS/VizMaster" \
     --remote-debugging-port=9605 --user-data-dir=/tmp/va-e2e-ud
   ```

   Initialization: `$PROFILE/.vizmaster/config/vclaw.yaml` controls the client —
   `fabric.server` (point at `wss://nats.vclawhub.com` for a real `who` roster;
   the app otherwise injects its own bare local NATS and `who` times out) and
   optional `cloud.server`. Tokens live at `$PROFILE/.config/pi-a2a/server.seed`
   (site plane) and `$PROFILE/.vizmaster/pi-a2a/nats-ipc.conf` (`doctor`
   site-fabric check). Completion: CDP answers and `/json/list` shows
   `prime-work://app/index.html`.

2. **Drive the panel** (the tracked driver is the durable path):

   ```bash
   node scripts/qa/vclaw-drive.mjs \
     --app "$PWD/release/mac/arm64/mac-arm64/VizMaster.app" \
     --port 9605 \
     --probes all \
     --out /tmp/vizqa-drive-report.json --shots /tmp/vizqa-shots
   # add --commands "/vclaw status|/vclaw who" for verb rows
   ```

   The driver defaults `--app` to the installed
   `/Users/chance/Applications/VizMaster.app`; always override it for a QA
   build. `--probes all` covers the handoff's rows 1–5 plus 6+7 combined
   (probe 6 runs timeout and replay); the verification row 8 is manual.
   `--human-wait <s>` supplies the operator window for rows 4–5. Exit
   0 = all selected PASS, 1 = FAIL/fatal, 2 = BLOCKED/SKIP only.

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
   the panel's `Sign in` quick action dispatches `/vclaw signin --wait 600000`
   (milliseconds; 600000 is the SDK's 10-minute cap). A bare composer
   `signin` normalizes to the same argv. Extract the
   `https://auth.vclawhub.com/oauth2/authorize?...` URL from the newest output
   row, verify a listener is live on `127.0.0.1:41720`
   (`lsof -nP -iTCP:41720 -sTCP:LISTEN`; the PID must descend from the app you
   launched), then hand the URL to the operator. The app only surfaces the URL
   after the listener accepts a connection (bounded ~3 s), so a surfaced URL
   should already have a live port. A `signin` output is only usable while
   that listener is live: the IdP redirects to
   `http://localhost:41720/callback`.

   `Connect your agent` runs the same human sign-in first, then the claim. The
   claim link (`https://login.vclawhub.com/a/<id>`) surfaces **immediately**
   after sign-in — `login --wait 0` probes a pending claim and `signup --wait 0`
   mints, so there is no 90 s pre-wait. Approval is then polled for 300 s.
   Hand the claim link to the operator; after approval the inbox snapshot
   flips to linked and `Connect your agent` disappears without a restart.
   Leave the focus pane before checking the title toolbar/button.
   The claim is required before `who`/`reauth`/`up` can mint a token. Re-run
   `/vclaw status --deep` afterwards and assert the `claim approved` line.

   A cancellation (`vclawIdentity.cancel()`, toolbar Cancel) releases the UI
   with `code: 'cancelled'` but does not interrupt the in-process verb; the
   listener may linger, so a retry can be refused as `signin_listener_busy`.
   In `--packaged-smoke` / verification runs, sign-in is skipped and signup is
   always refused: a verification run never mints an identity.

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
  unit is MILLISECONDS: `--wait 600` is a 0.6 s listener, so the only correct
  spelling is `--wait 600000` (the SDK cap). The panel quick action and
  `normalizeVclawCommand` force `--wait 600000`; the tracked driver (at the
  tip in the handoff) expects exactly that echo. Keep an explicit
  `--wait 600000` on any `signin` you dispatch by hand.
- **Port 41720 is host-global**: only one sign-in may run across all apps,
  arches, and lanes. Before a row, `lsof -nP -iTCP:41720 -sTCP:LISTEN` must be
  empty or owned by the app you launched. A foreign listener is a prerequisite
  failure, never something to kill. The app preflights the port and refuses a
  second sign-in as `signin_listener_busy` before the SDK overwrites the
  winner's pending state.
- **Pending claim is NOT linked**: signup writes credentials before approval,
  so a pending identity reports unlinked and `Connect your agent` stays
  visible. Only the `authenticated` step (or an inbox spool) flips the state;
  do not treat the presence of credentials as success.
- **Stale app default**: the tracked driver and launch helper default to
  `/Users/chance/Applications/VizMaster.app`. A present stale install passes
  the driver's presence check, so always pass `--app` for a QA build.
- **Cancel leaves the verb running**: the toolbar Cancel releases the UI with
  `code: 'cancelled'` but the in-process `signin` keeps its listener until it
  settles; an immediate retry can be refused as `signin_listener_busy`.
- **Verification never mints**: `--packaged-smoke` and the verification env
  vars skip sign-in and always refuse signup; `--allow-unapproved` is ignored.
  Do not expect `Connect your agent` to produce an identity in those runs.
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
the exact source commit (`git rev-parse HEAD`, containing the handoff tip —
`4747d0e8` for the 2026-12-09 two-step fix) and clean-tree state, the exact
`--app` bundle path, package provenance (dmg/zip/asar sha256, shipped
`vclaw-agent.js` sha256 vs SDK pin), the driver report JSON and screenshot
directory, per-row PASS/FAIL/BLOCKED with the deciding probe (command echo,
panel listener line, `lsof` line plus PID ancestry, CDP targets, IPC steps,
inbox JSON, claim-link byte timing), backend JSON for claim, roster lines,
and every skipped or env-blocked row with its prerequisite named (operator IdP
for sign-in/approval; unique CDP port; free host-global 41720).
