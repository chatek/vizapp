# People & Rooms — rulings of record (2026-12-03)

Durable copy for the team. Design detail: `UI_mockup/docs/2026-12-03-people-rooms-prd-review.md`
and the boards in `UI_mockup` (`vizapp-people-rooms`, `vizapp-room-stream`,
`vizapp-scheduler`, `vizapp-delegation`, `vizapp-share-flow`). Sprint plan:
`docs/lanes/2026-12-03-people-rooms-sprint-plan.md` (parent repo). Parent commits
`d7170841d7` (overhaul) and `842299625a` (ratified mandates).

## Architecture ruling

- **B1 — transport/product split.** `vclaw-sdk` is the ARC v0.3.x client: identity,
  `rooms/join/leave/send/replay/subscribe/members/presence`, frames, signatures,
  presence. It is the only component that holds a mesh socket. The **People app** is the
  OMP extension + loopback UI server that consumes the SDK seam; Ergo IRCv3 is a
  projection behind the SDK. Phase 1 acceptance is NATS-only.
- **B3 — one logic owner.** The OMP extension owns roster, consent, spool, rooms,
  scheduler and delegation, and derives one snapshot. Electron is window chrome, the
  Browser pane and native OS dialogs only. No app logic in native; the native
  `PeoplePanel` gets no new features and is deleted at cutover.

## Sharing ruling

- **B2 — ARC-native sharing.** One `ArcClient.send(room, frame)` with
  `annotation.share` (prompt ≤ 8192 B, output ref, provenance, optional `registryId`).
  `registryId` is a pointer, never the carrier; the broker-attach path is retired for
  room shares. The prompt is room data: readable by members, replayable from history, not
  revocable. The two-step preview shows the prompt verbatim and says so.

## The two gates — decided

1. **Annotation signing — required.** `sig2` is defined over
   `v2|class|room|from|text|ts|id|sha256(canonical(annotation))|sha256(canonical(tags))`
   and is mandatory for prompt-bearing frames. Consumers expose `frameVerified` and
   `annotationVerified` separately; an annotation without `sig2` renders
   **"sender verified · prompt unsigned"**, and only show-reference shares ship. Never a
   prompt on transport-only trust.
2. **DM rooms — deferred.** Sharing is room-only in v1. `ArcClient` has no DM primitive
   and a naming convention is not a privacy boundary. A DM room returns as its own slice
   with real membership authority: extension-created room, membership written to
   roster-KV, pair-restricted join/leave, mutual-consent gate, a visible "DM · 2 members"
   state, and tests proving a third party cannot join. Peer rows read "share into a room
   you both are in" or render disabled until then.

## What the PRD must change

- §5.1/§7: click-to-stream acceptance is NATS-only; remove "visible in Obby/Goguma" from
  Phase 1 (bridge phase).
- §5.3: prompt sharing is the SDK annotation path with `sig2`, not broker attachment.
- §5.1 People: the contract lives in the OMP extension; Electron hosts the pane.
- Any ARC primitive named as built must carry its layer (`SHIPPED` / `FLAG-OFF` /
  `TARGET`); `ARC_KB_STORE`, `ARC_APPROVALS`, `consent_edges`, SAG2 and the room tools
  remain target.

## Still open

- Default delegation policy (recommendation: `Off`) and whether Autonomous ships before
  approvals exist.
- JSR packaging (`@vclawhub/people`) only after the omp loader path is tested.
