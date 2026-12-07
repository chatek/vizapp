# vclaw-sdk 3.1.2 / ARC client verification (2026-12-07)

## Vendored build
- VizApp `e11faa5`, estate pin `3e26c04`.
- `@vclawhub/agent` 3.1.2, archive sha256 `e4194701…9c91`, from agent-sdk build commit `17129e2` (tag `agent-sdk-v3.1.2` + 3 commits incl. site-plane replay authorization; later source HEAD `b9d1fd5` is test-only).
- Shipped extension asset = archive member, sha256 `b2c9fac3…a49e` (1,610,006 B); packaged copy verified at `Contents/Resources/extensions/vclaw-agent.js`.
- Packaged asar carries `node_modules/@vclawhub/agent/package.json` version **3.1.2**; bundled harness sha `83eac6bb…` (v19.2.1-vclaw.2, unchanged).

## Gates
- `npm run typecheck` clean (5 projects).
- Full vitest at the upgrade: **275 files / 3406 passed / 10 skipped**.
- `vendor-agent-pins.mjs` green; `vendor:verify-patches` green (archive member byte-identical to asset).
- ARC client import exposes the 3.1.2 surface (`createArcClient`, `createRoomsClient`, `connectIrcv3`, rate limits, etc.).
- Direct CLI (`VCLAW_HOME=~/.vizmaster node …/dist/cli.js vclaw …`): `status --json` -> ok/degraded, code 0 (claim pending); `doctor --json` -> code 4 (degraded identity) per the exit-code contract.
- Note: `npm run check` is red only on pre-existing unrelated `scripts/release/{check-docs,verify-package}.mjs` `noAssignInExpressions` errors (files untouched by this change).

## Packaged probes (CDP, VClaw channel)
- `status` -> `/status ok` with identity agent-8224ee25, claim PENDING, providers present, peers 0 cached.
- `who` -> `/who failed` with `identity not ready — the claim is not approved yet (403 agent_not_claimed)`.
- `doctor` -> full check list; 4 failing checks (claim pending, site-fabric config absent, tier-P helper absent, etc.) — all environment/identity state.
- `peers --tier all` -> `/peers ok`, cached none ("live discovery lands with the tool surface").
- Main `.conversation-column` unchanged before/after the channel commands (`mainTranscriptChanged=false`) — channel isolation holds.

## Classification / residual blockers (not 3.1.2 regressions)
- Member identity is **claim-pending** (`~/.vizmaster/config/credentials.json`), so who/cloud-side verbs degrade exactly as designed.
- Site fabric token/config absent; Tier P helper not installed; production NATS reachability unchanged.
- 3.1.2 signed-A2A hardening means peers without an `A2A_ROSTER` binding will be dropped/fail closed — expected until roster/identity rows exist.
- Lead consult `f4739b3d…` delivered to vclaw-7d3e8b; no reply received during verification (watcher armed).
- UI launch observation: the installed app runs (adopted, CDP reachable) but this launch did not surface an AX-visible window; no crash report. Not reproduced as a 3.1.2-specific failure; record as an open launch/window observation.
