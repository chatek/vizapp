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
