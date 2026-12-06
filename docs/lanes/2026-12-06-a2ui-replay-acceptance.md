# Lane — A2UI replay acceptance against a real NATS/JetStream broker (2026-12-06)

Goal: make the A2UI replay acceptance reproducible against a real broker
instead of the fake wire, and record today's measured evidence.

## Artifacts

- `scripts/release/a2ui-replay-acceptance.mjs` — self-contained runner.
  Prints ONE JSON evidence object to stdout; never prints the NKey seed,
  JWT, or any other credential material. Cleans up clients, broker process,
  and temp files even on failure.
- `tests/backend/a2ui-replay-acceptance.test.ts` — env-gated Vitest suite.
  Pure-builder tests always run; the live replay test is skipped unless
  `A2A_REPLAY_NATS_URL` (externally started broker) is supplied
  (`A2A_REPLAY_BROKER_VERSION` optional, recorded into evidence).

## Measured evidence

### Prior manual run (2026-12-06, this workstation)

- Broker: `nats-server v2.15.3` with JetStream, temp store, temporary
  `A2A_ROSTER` KV bucket, generated NKey seed, temporary human-store fixture.
- Sender frame id `5d2a2712-1731-413a-8684-b05da410e3bf`, replay seq `1`,
  class `a2ui`, text bytes `607`, signed `true`, signature verified `true`;
  both parsed surface messages carried `a2ui.s2-replay-final.acceptance`.

### Reproducible procedure (this lane)

```bash
node scripts/release/a2ui-replay-acceptance.mjs
# or against an already-running JetStream broker:
node scripts/release/a2ui-replay-acceptance.mjs --url nats://127.0.0.1:4222
# env-gated test against that same broker:
A2A_REPLAY_NATS_URL=nats://127.0.0.1:4222 A2A_REPLAY_BROKER_VERSION=2.15.3 \
  npx vitest run tests/backend/a2ui-replay-acceptance.test.ts
```

Verified live on this workstation (2026-12-06) against an ephemeral
`nats-server v2.15.3 -js`: evidence object produced with exactly one replayed
`class:'a2ui'` frame at seq `1`, deep-equal batch text, `sig` present,
`signatureVerified: true`, `verified: true`.

## The join-consumer dedupe trap

The ArcClient keeps ONE frame-id dedupe cache shared by its live consumers AND
every replay/subscribe consumer (`arc/dedupe.ts`, TTL 30 min). A reader
configured **with** the room joins it in `start()`; its live consumer then
marks the frame id seen, and the subsequent `replay(room, 0)` suppresses the
frame as already-delivered — measured **0 replayed frames** (2026-12-06).
The replay-only reader must therefore be configured with NO rooms
(`configure({ rooms: [] })`) so nothing feeds the dedupe cache before replay.

## Reproducible run of record (2026-12-06T13:19:59Z, orchestrator-executed)

`node scripts/release/a2ui-replay-acceptance.mjs` on this workstation (ephemeral
`nats-server` v2.15.3, JetStream, temp `A2A_ROSTER`, temp HOME):

```json
{"frame":{"id":"47a13502-710d-4689-a579-e8c4e21a4cce","seq":1,"class":"a2ui","textBytes":705,
"surfaceIds":["a2ui.replay-acceptance-5c52004d337b"]},
"replay":{"frames":1,"truncated":false},"signed":true,"signatureVerified":true}
```

Exit 0; broker, clients and temp store cleaned up. This is the acceptance
evidence for the S2 replay closure.

## Remaining limitation

Both the prior manual run and this procedure run against a LOCAL broker
(`nats-server -js` on this workstation). This proves the SDK's replay,
roster-KV, signing, and verification paths end to end, but not the production
vgate plane (WSS door, tenant JWT auth, tailnet routing). A production-gate
run stays a follow-up; this script accepts `--url` so the same procedure can
be pointed at vgate once credentials exist.
