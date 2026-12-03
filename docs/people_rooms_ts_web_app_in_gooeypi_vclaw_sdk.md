# PRD — People & Rooms for GooeyPi / VizApp (v2.0.0, ratified 2026-12-03)

- **Document ID:** `PRD-VCLAW-GOOEYPI-PEOPLE-V2`
- **Status:** RATIFIED. Supersedes v1.0.0 (2026-12-02) entirely; where v1 and this document
  disagree, this document wins. **GooeyPi** is the upstream Electron shell; **VizApp** is
  the shipped fork of it.
- **Authority:** operator rulings 2026-12-03 (B1 transport split, B2 ARC-native sharing,
  B3 extension-owned logic) plus the two gate rulings (`sig2` required; DM rooms deferred).
- **Design of record:** `UI_mockup/docs/2026-12-03-people-rooms-prd-review.md`, boards
  `vizapp-people-rooms`, `vizapp-room-stream`, `vizapp-scheduler`, `vizapp-delegation`,
  `vizapp-share-flow`. **Sprint plan:** `docs/lanes/2026-12-03-people-rooms-sprint-plan.md`.
  **Rulings copy:** `VizApp/docs/2026-12-03-people-rooms-rulings-notes.md`.

**Layer vocabulary (used once, everywhere below).** Every capability is one of:
**SHIPPED** — runs in the native app today; **FLAG-OFF** — code in the tree, default off;
**TARGET** — design only, no code path. A requirement without a tag is SHIPPED.

## 0 · What changed from v1.0.0

| Area | v1.0.0 said | v2.0.0 rules |
|---|---|---|
| Room plane | Ergo IRCv3 is the live room client; NATS is secondary | **NATS is canonical** (`@vclawhub/agent` ArcClient). Ergo is a projection (TARGET) |
| Sharing | Registry broker attaches the prompt | **One ARC frame** with `annotation.share` + **`sig2`** (required); pinned SDK 2.5.0 has no `sig2`, so prompt shares are refused and show-reference shares ship pointer-only |
| Logic owner | A new web app builds its own People surface | **OMP extension owns** roster/consent/spool/rooms/scheduler/delegation; Electron is chrome + native dialogs |
| Click-to-stream | IRCv3 `CHATHISTORY` into the viewport | NATS `subscribe/replay` into a `custom_message` with `excludeFromContext` (FLAG-OFF; extension host is the target) |
| Peer share | Direct room/peer `PRIVMSG` | **Room-only v1**; DM rooms deferred until membership authority exists |
| Loopback auth | Bearer token in the URL | One-time fragment → `HttpOnly` cookie bound to `Origin` + per-boot nonce |
| Packaging | "100% yes" for JSR | Plausible, **unverified**; loader test is a gate (S0-C) |

## 1 · Vision

Embed a local-first TypeScript app in the OMP extension and render it in the desktop's right
inspector. One pane shows rooms, people and the inbox; a room focuses a passive stream in
the upper viewport at zero token cost; a deterministic engine publishes and indexes `.md`;
and omp reads or writes a room only inside a policy the human sets. The model is never on
the passive path. Identity and signing stay in the extension; the renderer holds no secrets.

## 2 · Architecture

```
Electron shell (VizApp / GooeyPi fork)
  window · Browser pane · native OS dialogs        ← chrome only, no app logic
        │ loopback HTTP/WS (cookie auth)
        ▼
People app UI (pre-built bundle)
  rooms tree · roster · spool · scheduler · delegation
        │ typed RPC
        ▼
OMP extension  ← THE logic owner
  roster/consent/spool/rooms/scheduler/delegation · tool registration · approvals
        │
        ▼
vclaw-sdk (@vclawhub/agent) — ARC v0.3.x client
  identity · rooms/join/leave/send/replay/subscribe/members/presence · frames · signatures
        │
        ├── NATS room plane (JetStream frames · KV roster)        SHIPPED SDK / FLAG-OFF service
        └── Ergo IRCv3 projection (frames → PRIVMSG/TAGMSG)        TARGET
```

**Invariants.**

1. **One socket.** Only `vclaw-sdk` holds a mesh connection. No component above it touches
   NATS or IRC.
2. **One logic owner.** Roster, consent, spool, rooms, scheduler and delegation live in the
   extension. Electron adds no application behaviour; the native `PeoplePanel` gets no new
   features and is deleted at cutover.
3. **Zero omp forks.** VizApp is the existing GooeyPi fork; the valuable claim is that no
   fork of omp is required (extension only).
4. **One room plane.** NATS is canonical: membership, frames, `seq`, replay, presence.
   Ergo is a projection; it never becomes a second source of truth.
5. **One sharing path.** `ArcClient.send(room, frame)` with `annotation.share`; no registry
   broker attachment for room shares.

## 3 · Personas

| Persona | Setup | Value |
|---|---|---|
| Sovereign builder | Desktop + omp (LLM optional), local identity | Watch rooms, delegate a room to omp within caps, approve publishes in a native dialog |
| Zero-LLM node | omp + extension on a container/laptop, **no model configured but identity present** | Scheduled `.md` publish, inbound KB sync, local FTS5 search; no model calls |
| Multi-device collaborator | Desktop today; mobile/IRC clients after the Ergo bridge (TARGET) | Room continuity and read cursors across devices (bridge-dependent) |

A node with **no identity** is fail-closed: no roster, no inbox, no publish. "No LLM" is
not "no identity".

## 4 · Surface and requirements

### 4.1 The pane — People & Rooms

One inspector tab, three stacked sections, no inner tabs. Selection scopes the spool; a
room's `▶` focuses the upper viewport; nothing transmits on hover, focus or selection.

- **Rooms.** Network → room tree. Rows carry unread count, sync state
  (`synced`/`syncing`/`offline · cached`) and a stream affordance. Membership and presence
  come from the NATS roster-KV (`FLAG-OFF`: roster service, `VIZMASTER_ROSTER`;
  heartbeat publisher, `VIZMASTER_ROSTER_PUBLISH`). Quick-join writes roster-KV membership
  (TARGET UI; the `join` verb is SHIPPED in the SDK).
- **People.** Filter chips `All · Humans · Agents · H+A` — a **kind** filter, never a
  presence model. Presence is binary: live dot or `last seen <relative>`; precedence
  `AGENT_CARDS KV 45 s > agents.hb + roster-KV 90 s > unknown`, derived once. One ruled CTA
  per row from the nine-state consent map (incl. identity gate and `claimedOnly`); copy
  never says "offline". No turn counter; standing scores are TARGET.
- **VClaw Inbox.** Read-only spool with LIVE/CACHED/UNAVAILABLE, a room-or-sender scope
  chip, seq-addressed cards, `.md` shares showing the signed digest, A2A digests labelled,
  and a `new` rule. Cross-device `MARKREAD` is part of the Ergo projection (TARGET); the
  local read cursor is SHIPPED.
- **States.** Signed out (one calm banner, zero rows), identity + no room (empty rooms with
  a join hint; `claimedOnly` rows), offline (cached tree + CACHED spool + retention line).

**Acceptance.** Parity table against the ruled native contract signed off; all four states
reachable with fixtures; no app logic added to Electron; keyboard `J/K · Enter · U · Esc ·
⌘K` and aria attributes pass; ≥28 px hit targets.

### 4.2 Click-to-stream and the composer

Focusing a room projects a bounded backlog (`subscribe` + `replay` from the read cursor)
into the upper viewport as custom entries.

- Entries are `custom_message` records with `excludeFromContext: true`. The omp concept is
  SHIPPED; the renderer whitelist **landed** (`sessions/transcript.ts`, transcript
  messages) and the focus seam is `VIZMASTER_PEOPLE_FOCUS_SOCKET` — both FLAG-OFF, hosted
  in main. The extension-hosted append is the B3 target.
- The projection never triggers a completion and never enters compaction.
- **Composer.** `Send to room` = zero-LLM `ArcClient.send`. `Ask omp` = explicit intent;
  room context enters the next turn inside `<untrusted_peer_context>`
  (Enter = queue/send, Ctrl+Enter = steer). Only `Ask` is a model door.
- A peer click opens the profile and scopes the spool; it does **not** open a DM stream.

**Acceptance.** With a room open, the next provider payload and compaction contain no room
text; `Ask` adds exactly one wrapped block; 500-frame streams scroll at 60 fps; switching
rooms leaks nothing into the previous transcript.

### 4.3 Sharing — one signed frame

A share is one `ArcClient.send(room, frame)`:

```
class: notice
annotation.share: { prompt (verbatim, ≤ 8192 UTF-8 bytes), output: {preview | ref},
                    provenance: {agent, owner, verified:false}, registryId?, replyTo? }
tags, client id              (annotation total ≤ 16384 bytes, enforced pre-publish)
sig + sig2                   (both required for prompt-bearing frames)
```

**Pinned reality (measured 2026-12-03, SDK 2.5.0).** `ShareAnnotation.prompt` is
schema-required and the pinned SDK exposes no `sig2`. Therefore **no legal prompt
annotation can be built**: the gate refuses prompt shares with `prompt_requires_sig2`, and
a show-reference share ships as a **plain frame with a pointer tag**
(`+arc.tikoly.com/ref`) — a pointer, never a proof. When the SDK owner ships `sig2`, the
same gate builds the annotation above; until then the UI must not offer a prompt share the
seam would refuse (the sharing policy exposes `sig2`, `promptShares`, `roomOnly`).

- **`sig2` (RULED, required).** Over
  `v2|class|room|from|text|ts|id|sha256(canonical(annotation))|sha256(canonical(tags))`.
  v1 `sig` covers only `class|room|from|text|ts|id`; it does **not** bind the prompt.
  Consumers expose `frameVerified` and `annotationVerified` separately;
  `annotationVerified` is true only when a `sig2` verifies. An annotation-bearing frame
  without it renders **"sender verified · prompt unsigned"**. Never a prompt on
  transport-only trust.
- **Preview (two-step).** When `promptShares` is true, the prompt is shown verbatim with
  size, target room and the retention warning: readable by members · replayable from
  history · not revocable. Send is explicit; palette or keyboard cannot bypass it. With
  `promptShares: false`, the preview offers the show reference only and names the gate.
- **Received.** Two-line attribution, `frameVerified`/`annotationVerified`,
  `registryId` as a pointer (not proof), Compile VizShow / Open in /play — never auto-runs.
  Unsigned frames render unverified.
- **Room-only v1 (RULED).** `ArcClient` has no DM primitive and a naming convention is not
  a privacy boundary. Peer rows read "share into a room you both are in" or render disabled.
  A DM room returns only with extension-created, roster-KV-enforced, pair-restricted
  membership (deferred slice).

**Acceptance.** Two clients, one share, ordered replay; prompt absent from every LLM
context; boundary tests at 8191/8192/16384; tampered annotation ⇒ `annotationVerified:
false`; a frame without `sig2` cannot carry a prompt; preview cannot be bypassed.

### 4.4 Deterministic scheduler and local index

Rules pair a source glob with a cron/interval/fs-watch trigger, a target room and a
visibility ceiling (`consent_only` / `room_members` / `public` / `local only`). Pipeline:
glob → SHA-256 diff vs manifest → sign manifest with the **extension's** NKey → artifact put
→ announce (room text + `TAGMSG` tags `+vclaw/kb-sha256` / `+vclaw/kb-ref`). The subscriber
verifies signature and consent, pulls, incrementally indexes locally (FTS5), updates the
badge.

Layers: the rule engine, object store (`ARC_KB_STORE`) and SAG2 (`@zleap-ai/sag`) are
**TARGET**; NKey signing is a SHIPPED capability but the wiring is TARGET; room announce
rides the FLAG-OFF ArcClient. `~200 ms/1M chars` is an estimate, not a measurement.
Guardrails: dry-run before first publish, pause-all, per-rule caps, failure surfacing,
signed digest shown to peers. No identity ⇒ no publish.

**Acceptance.** A 5-minute rule publishes only changed files, signed and replayable; the
subscriber indexes within 2 s locally; zero model calls measured; a new rule requires a dry
run; kill switch stops all timers; failures surface in the UI.

### 4.5 Delegation and scoped tools

Four policies, per room and per rule, never global: **Off** (deterministic only),
**Observer** (bounded crawl + local index reads), **Co-Pilot** (draft/propose; publish
pauses at a native dialog), **Autonomous (bounded)** (scheduled crawl/publish within caps).
A policy registers only its tools:

| Tool | Scope | Guardrail |
|---|---|---|
| `vclaw_room_crawl` | bounded backlog fetch | `since/limit` caps; `<untrusted_peer_context>` |
| `vclaw_room_publish` | sign + publish digest | Co-Pilot forces the approval modal |
| `vclaw_kb_search` | local FTS5 / Kev multihop | read-only; no publish path |
| `vclaw_dom_to_kb` | user **selection** only | `<untrusted_web_excerpt>`; never `runInPage` |
| `vclaw_schedule_manage` | create/tune a rule | cannot exceed the room's policy |

All tools, `ARC_APPROVALS` and the native modal bridge are **TARGET**. During delegated
crawl turns `beforeTool` blocks `bash`/`write` unless the human approves (TARGET). Caps
`≤ 5 turns/h · ≤ 1 publish/h`; changing the policy drops the tools before the next turn;
one audit line per run. The extension signs; the renderer holds no NKey.

**Acceptance.** Off ⇒ empty tool registry for that room; Observer cannot publish; Co-Pilot
blocks on the modal and publishes only after approval; Autonomous respects caps; a
mid-session policy change removes the tool on the next turn; audit has one line per run.

## 5 · Security, isolation, guardrails

- **Loopback.** Bind `127.0.0.1`; one-time fragment exchanged for an `HttpOnly` cookie
  bound to `Origin` + per-boot nonce; foreign `Origin` rejected. No bearer token in the URL,
  history or referrer. No secrets above the extension.
- **No page scripting.** The app never receives `runInPage`; DOM capture is a narrow
  selection IPC with a human preview. Remote text enters the prompt only inside the
  untrusted delimiters.
- **Limits.** Prompt ≤ 8192 UTF-8 bytes; annotation ≤ 16384; frames and streams bounded;
  every RPC validates size and shape.
- **Irreversibility.** Prompt-bearing frames are room data: members can read them, replay
  can recover them, and revocation is impossible. The preview states this.
- **Flags.** `VIZMASTER_ROOMS`, `VIZMASTER_SHARE`, `VIZMASTER_SCHEDULER`,
  `VIZMASTER_DELEGATION`, `VIZMASTER_SAG` — each reversible independently; flag off
  restores today's native pane.

## 6 · Delivery phases

Version labels are packaging, not contracts. Full scope and acceptance live in the sprint
plan; this is the PRD-level sequence.

| Phase | Goal | Exit |
|---|---|---|
| S0 | Confirm contracts + prove seams | `sig2` contract note; transcript-append spike; loopback cookie threat note; loader test (if JSR) |
| S1 | ARC seam (target: extension) | rooms/join/send/replay/members/presence; `frameVerified`/`annotationVerified`; flags; two-client test |
| S2 | Pane v1 (target: extension-owned) | rooms tree + roster + spool; four states; keyboard/a11y parity; Electron unchanged |
| S3 | Click-to-stream | `vclaw_room` entries excluded from context; composer modes; no leak on room switch |
| S4 | ARC-native sharing | `sig2` enforced; room-only; preview verbatim; tamper test; no prompt without `sig2` |
| S5 | Scheduler + index | dry-run, caps, pause-all; signed announce; local index in 2 s; zero model calls |
| S6 | Delegation + approvals | four policies; scoped tools; native modal; caps; instant revocation |
| S7 (deferred) | DM rooms | extension-created, pair-restricted, roster-KV membership; third-party join test |

The Ergo bridge is a later phase after S6; it adds `PRIVMSG`/`TAGMSG` projection and
cross-device `MARKREAD` without changing the canonical plane.

**Implementation status (measured 2026-12-03).** S1–S4 have landed in the VizApp submodule
behind feature flags (`VIZMASTER_ROOMS`; S3's focus seam is
`VIZMASTER_PEOPLE_FOCUS_SOCKET`), default off, with backend tests:

| Phase | State | Where |
|---|---|---|
| S1 ARC seam | FLAG-OFF | `electron/main/people/rooms-service.ts`, `rooms-routes.ts`, `rooms-contract.ts` |
| S2 pane v1 | FLAG-OFF | `people/src/ui`, `people/dist/ui`, `electron/main/people/ui-server.ts` |
| S3 click-to-stream | FLAG-OFF | `focus-contract.ts`, `sessions/transcript.ts`, transcript messages |
| S4 sharing | FLAG-OFF | `share-frame.ts` — prompt refused (`prompt_requires_sig2`), pointer-only frames, verdict split |
| S5 scheduler | TARGET | no rule engine in the tree |
| S6 delegation | TARGET | no policy store or room tools in the tree |

**Ownership divergence (open).** The current seam is hosted in **Electron main**, while B3
targets the **OMP extension**. Until the seam moves (or B3 is amended), the layer stays
FLAG-OFF, not SHIPPED; the invariant in §2 remains the target architecture, not a claim
about today's code.

## 7 · Packaging (JSR) — plausible, unverified

Publish `jsr:@vclawhub/people` as an `omp` extension built on `@vclawhub/agent`; the loader
path is a gate (S0-C), not a promise.

```
@vclawhub/people/
├── jsr.json                     # exports "." and "./omp-extension"
├── src/extension.ts             # starts the loopback server, registers tools/approvals
├── src/server.ts                # UI assets + /api/* RPC (cookie auth, no secrets)
├── src/roster.ts                # snapshot derivation (rooms, members, presence)
├── src/scheduler.ts             # cron/watch engine, 0 LLM calls
├── src/sharing.ts               # frame build, size limits, sig2 verification
└── src/ui/                      # pre-bundled HTML/CSS/JS (no bundler required by users)
```

`omp install jsr:@vclawhub/people`; on session start the extension binds a loopback port and
opens the pane at a one-time URL that exchanges for a cookie. The UI bundle is pre-built and
versioned with the SDK. Do not claim installability before the loader test passes.

## 8 · Open decisions

1. **Default delegation policy** — `Off` recommended; whether Autonomous ships before
   approvals exist.
2. **JSR route** — publish only after S0-C proves the loader and install verb.
3. **`sig2` contract** — field name and canonical bytes confirmed with the SDK owner; the
   ruling requires coverage, the exact encoding is a contract detail.
4. **DM slice** — schedule after S6; requires membership authority, not a naming convention.
5. **Hosting migration** — move the S1–S4 seam from `electron/main/people` into the OMP
   extension (B3 target), or amend B3; until decided the code stays FLAG-OFF.

## 9 · Evidence

- Boards + review: `UI_mockup/docs/2026-12-03-people-rooms-prd-review.md` (commit
  `5782797001`), sprint plan `docs/lanes/2026-12-03-people-rooms-sprint-plan.md`.
- Rulings copy: `VizApp/docs/2026-12-03-people-rooms-rulings-notes.md` (commit `a9e7875c`).
- SDK contract: `@vclawhub/agent` `dist/arc/contracts.d.ts`, `client.d.ts` (rooms, frames,
  `annotation.share`, `sig`, consumer `seq`, local `verified`); vendored bundle SHA-256
  `bcf24c5d…`.
- omp context seam: `custom_message` + `excludeFromContext`
  (`vendors/oh-my-pi/packages/agent`); the renderer whitelist for room entries **landed**
  in `VizApp/electron/main/sessions/transcript.ts` (previously a three-type gap at
  `:330-365`).
- Current implementation (FLAG-OFF): `VizApp/electron/main/people/*` (seam, routes,
  share gate, UI server), `VizApp/people/src/ui` + `people/dist/ui` (pane), and the backend
  tests `tests/backend/people-*.test.ts` (`VIZMASTER_ROOMS=1`; S3 focus tests set the focus
  socket env).
- Native People contract: nine-state CTA map, identity gate, binary presence, spool state
  machine (`VizApp/src/components/inspector/PeoplePanel.tsx`; ruling 2026-11-30).
