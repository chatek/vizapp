# VClaw inspector tab - packaged probes (2026-12-07)

Source: VizApp `224e91d1` (Browser tab replaced by VClaw console). Installed build: `~/Applications/VizMaster.app` (QA 1.1.24) built from that commit; bundled harness sha `83eac6bb...` (v19.2.1-vclaw.2).

## Packaging status (honest)
- `package.mjs --qa --platform mac --arch arm64 --skip-verify` built and hardened the app (`after-pack: bundled omp verified`), then **failed at the zip/dmg blockmap stage**: `got` request timeout after 600000 ms (`Timeout awaiting 'request'`). No verify-package result for this build; the previous S3 build was verify-package green.
- The built `.app` was installed for probes; it is the hardened packaged artifact, not a DMG-verified release.

## Automated probes (Playwright over CDP, isolated `--user-data-dir`, port 9722)
1. Tab strip at runtime: `People, VizShows, VClaw, Files, Summary`; `#inspector-tab-vclaw` present, `#inspector-tab-browser` absent.
2. VClaw panel: aria-label `VClaw`; quick buttons `Status, Who, Doctor, Sign in`; empty state `No /vclaw output in this session yet...`.
3. Project activation without native picker: `window.prime.projects.grantInferred('/Users/chance/.vizmaster/default','omp')` -> project `default` (5 sessions). After reload, composer enabled.
4. Command: composer `/vclaw status` -> notice stream + durable row; VClaw console showed `/status ok` with the full status block (identity/claim/cloud/tier/inbox/providers/peers).
5. Restart persistence: relaunched the packaged app with the same user-data dir; VClaw console still listed `/status ok` (plus a pre-existing `/signin ok` row). Durable output survives process restart.
6. Isolation: live child argv = `<app>/Resources/harness/bin/omp --mode rpc --cwd /Users/chance/.vizmaster/default --resume ~/.vizmaster/agent/sessions/... --no-extensions --extension .../vclaw-agent.js --extension .../viz-fintech.js ...` - discovery disabled, only app-injected extensions.
