# People × ARC v0.3.x — dependency matrix and live test-drive runbook · 2026-11-30

**Scope.** What the People surface can actually exercise on the agent-sdk pin today, what is
target-only in ARC v0.3.x, and a repeatable read-only-first runbook for this workstation.
Evidence is the working tree at 2026-11-30; the vendored bundle is
`@vclawhub/agent` 2.5.0, `assets/extensions/vclaw-agent.js` (SHA-256 `bcf24c5d…` at
`VizApp/vendor/vclawhub-agent-2.5.0.md:41`; `package.json:48` now pins the same tarball,
`:64`).

**Status legend.** `LIVE` = the path ships in this tree and can be exercised now.
`TARGET` = named in ARC v0.3.x docs, not built/provisioned. `ABSENT` = no code or API at all.
`BLOCKED` = caller code exists, a gate (identity, endpoint, provisioning) prevents the arc.
`IN FLIGHT` = landing concurrently in this batch; types exist, implementation does not.

---

## 1 · Dependency matrix

| # | People feature | agent-sdk API / verb / subject | Evidence | Status | What VizApp does today (fail-closed) |
|---|---|---|---|---|---|
| 1 | Roster membership | `names <room> --json` → `ArcClient.members(room)` folded with `presence()` | `vclaw-agent.js:34929-34967`, fold `:32741-32766`, runner arg `roster-service.ts:449` | **LIVE** (read-only) | Main polls the env room every 60 s only while a harness session is open (`index.ts:1319,1328-1336,1349`; `roster-service.ts:405-413,440-455`). Any non-ok/degraded result yields a `degraded` snapshot with zero peers — never fabricated rows (`:456-471`). |
| 1b | Buddy-cache roster (roomless fallback) | `peers --tier all` → fixed-width table parsed by `peersFallbackPeers` | `vclaw-agent.js` peers verb (`:24941` area; no `--json` flag), parser + precedence `roster-service.ts` (`peersFallbackPeers`, compute order) | **LIVE** (wired 2026-11-30, commit `fe52966d`) | With no joined room the service polls `peers --tier all` on the same in-process runner and publishes `source:'peer-cache'` rows (`claimedOnly:false`, `presence:'unknown'`, `lastSeenMs` from the cached timestamp, no `nodeId`). Read-only — works with the session closed. Empty/failed polls fall through to the spool-claim fallback with a precise degraded reason. The structured `result.data.peers` path in the runner is the documented later upgrade. |
| 2 | Discovery | `who [--wait] [--segment]` over `$SRV.INFO.agents.<seg>.>` | `vclaw-agent.js:30409-30535`, subscribe `:30479`, subject `:21327-21331` | **LIVE** (read-only) | Not consumed: `source:'srv-info'` is declared in the type (`src/types/roster.ts:20-28`) but no producer exists. Discovery is observable via the CLI only. |
| 3 | Presence PUBLISH (ARC R6) | publish `agents.hb.vizmaster.<owner>.<name>` (30 s beat) | publisher `electron/main/roster-presence-publisher.ts` (createArcClient publishPresence:true, agentParticle `vizmaster`); mirror of bundle `startHeartbeats :34118-34135` | **BLOCKED — CONFIRMED LIVE 2026-11-30**: the human-session mesh principal is broker-refused (`Authorization Violation` on the first beat, `[start-failed]` — publisher stays inert by design). The grant mirror gives SITE_MESH `agents.hb.*.<site-id>.>` pub only; the human/claimed principal class has none. vgate must extend the derivation before R6 publish ships. **JWT freshness chain (measured 2026-11-30, post-grant):** a vgate grant change does NOT refresh existing JWTs — the stored `natsJwt` values (member 03:44Z, legacy 04:14Z) predate the grant and still refuse. Unblock chain: approve the pending device claim (token endpoint 403 `agent_not_claimed`) → fresh `/vclaw signin --wait 30` → fresh natsJwt carries the grant → publisher connects. Also verify the granted subject shape matches `agents.hb.<particle>.<owner>.<name>` — **ARC lead confirmed (consult addendum @ `1695dbdcd15d`)**: `<site-id>` == the owner token slot, so the beat `agents.hb.vizmaster.vcc.chance-h` matches `agents.hb.*.vcc.>` **IFF the site credential's `site_id == 'vcc'`**. Caveat (`token.go:640-642`): `siteID := entry.SiteID` with EMPTY falling back to the NKEY — verify the `site_id` stamped at claim approval (`approve.go:239`) == `vcc`; if it differs, the beat moves to the minted `site_id` (SDK-side fix — never the vgate mirror). Grants bake at mint: claim approval + fresh signin unblocks. | Folded from the `names --json` rows into one verdict (`roster-service.ts:84-115,253-299`): <60 s `active`, <90 s `recent`, else `unknown` + last seen. UI renders only `last seen`, never “offline”. |
| 3b | Presence (ARC authority) | `AGENT_CARDS` KV `cards.<handle>`, TTL 45 s, beat 15 s | written `vclaw-agent.js:34570-34731`; **no read path in the bundle** (grep) | **TARGET** (read) | Precedence is already fixed: a fresh card wins outright (`roster-service.ts:38,84-95`). The `agentCards?` seam exists (`:173`) but `index.ts:1328-1337` passes none, so only the hb half ships. |
| 4 | Room frames | `agents.a2a.room.<room>.msg|.control`, stream `AGENTS_ROOM_<room>` | builders `vclaw-agent.js:32569-32576`, stream `:23646`; canonical-plane ruling `2026-11-27-arc-integration-prereadiness.md:5,21` | **LIVE** (transport) | VizApp has **no frame consumer**: the renderer never subscribes; frames exist only inside the bundle’s verbs (`join/msg/notice/history`). |
| 5 | Identity | agent NKey (`loadCredentials`) + human OIDC session (`signin`, `bind`); `names/follow/share/fetch/arc` require the human session | `vclaw-agent.js:31968-32010,35391-35418,34274-34286`, refusal exit 4 `:22841-22850` | **LIVE** | The roster runs the same verbs **in-process** with the member-profile SDK root pinned (`roster-service.ts:197-232`); no credential crosses IPC — the renderer only sees `VclawRosterSnapshot` (`src/types/roster.ts:1-38`). |
| 6 | Identity resolution | ARC estate `node_id` ↔ `owner/name` (R10) | `2026-11-26-vizregistry-v3-social-graph.md:41-42`; `src/types/roster.ts:8-12` | **ABSENT** | Room rows key `owner/name` and are `claimedOnly` with no `nodeId` (`roster-service.ts:277-299`); spool rows are asserted claims (`:129-154`). Both CTAs stay disabled with title “waiting for identity resolution” (`src/components/inspector/FabricPeer.tsx:139-187`; `src/lib/inbox-roster.ts:49,117`). |
| 7 | Follow (consent edge write) | `follow <handle> [--kind discover|kb_exchange|a2a_room]` → `POST /v1/arc/consent/follow` | verb `vclaw-agent.js:35466-35514`, POST `:35489`; server leg **TARGET**, probe `2026-11-27-arc-integration-test-plan.md:73` (A-04 needs A-02 + deploy) | **BLOCKED** | Nothing dispatches it: the palette sends the literal prompt, and the intent executor is not wired (row 9). Executor types reserve `arc_target_not_built` (`src/types/fabric-intents.ts:30-44`). |
| 8 | Approve / revoke | `approve <edge_id>`, `revoke <edge_id>` → `POST /v1/arc/consent/{approve,revoke}` | `vclaw-agent.js:35528-35617,35536,35577`; `consent_edges` **TARGET/ABSENT** `2026-11-26-vizregistry-v3-social-graph.md:16`; A-04 `…test-plan.md:73` | **BLOCKED** | No edge id exists anywhere in the roster snapshot (no consent read path at all), so even the CLI needs an id from elsewhere; the palette’s prompts reach a model thread, not the verb runner. |
| 9 | Connect / Accept / Request | typed intent `{peerId, action:'connect'|'accept'|'request'}` → one-way IPC + typed result | types `src/types/fabric-intents.ts:10-55` | **IN FLIGHT** | `electron/main/fabric-intents.ts` is absent and preload has no `fabricIntents` key (grep), so `publishConsentIntent` reaches in-process listeners only (`src/lib/events.ts:136-166`). The bridge also maps every peer to `consent:'none'` (`:202-208`), so Accept/Request branches never render. |
| 10 | Peer-directed prompt share (Share Show) | **no verb**: `share` takes a `.md` file, not `{peer, showId}` | `vclaw-agent.js:35639-35649`; intent type `src/types/fabric-intents.ts:11,34` (`peer_share_not_built`); row gate `FabricPeer.tsx:146-160` | **ABSENT** | The two-step preview can only open for `consent:'mutual'` + resolved `nodeId` + a `showId`; since the bridge forces `none` and keys are unresolved, the CTA is never enabled. No prompt text ever crosses the renderer boundary (`events.ts:95-112`). |
| 11 | KB publish | `share <file.md> [--title] [--tag] [--public]` → `PUT /v1/arc/kb/blobs/<sha>` then `/manifests/<kb_id>` | `vclaw-agent.js:35639-35723,35674-35686`; store measured live `…test-plan.md:72` (A-03) | **LIVE** (content plane) | Palette sends literal `/vclaw share` (`src/components/CommandPalette.tsx:11-16`); no file argument, so the verb answers its usage refusal. No VizApp call site. |
| 12 | KB fetch | `fetch <kb_id>` → GET manifest + blob, sha256 verify, 0600 cache | `vclaw-agent.js:35731-35790,35751,35759`; visibility gate **TARGET** C-04 `…test-plan.md:42,74` | **LIVE** (digest-verified); consent gate **TARGET** | No VizApp call site. `visibility:"consent"` reads are not gated server-side yet (A-05/Q7). |
| 13 | IRCv3 | `arc` — SASL `IRCV3BEARER` dial to `wss://arc.vclawhub.com/`, then `QUIT` | `vclaw-agent.js:36025-36074`, `:35820-35824`; no JOIN/NAMES/WHOIS in the bundle | **LIVE** (verification only) | Nothing in VizApp uses it; it is **not** a membership or presence source. |
| 14 | Palette verbs | `follow · approve · revoke · share` | `src/components/CommandPalette.tsx:11-16` | **LIVE** (as prompt text) | Sends `/vclaw <verb>` into the active thread; args are the model’s job. `steer`/`pause` are gone per ruling and absent from `VERBS` (`vclaw-agent.js:36119-36395`). |
| 15 | Spool fallback rows | none — asserted spool `from`/`fromName` | `roster-service.ts:129-154`; sender assertion `electron/main/inbox-spool.ts:22-24` | **LIVE** (fallback) | No harness session, or no `VIZMASTER_ROSTER_ROOM`: `source:'spool-claim'`, `claimedOnly:true`, `presence:'unknown'`, no `nodeId` (`:405-413,415-428`). |

---

## 2 · Blocked arcs, plainly

- **Accept / request** — no edge id exists to act on, and `consent_edges` is TARGET
  (`2026-11-26-vizregistry-v3-social-graph.md:16`); A-04 lifecycle is a Wave-2 probe, not a
  shipped route (`2026-11-27-arc-integration-test-plan.md:73`).
- **Peer share** — no verb accepts a peer + show; `share` is a signed Markdown KB publish
  (`vclaw-agent.js:35639-35649`). Executor reserves `peer_share_not_built`.
- **Revoke** — same server gate as approve; the verb ships but the edge store does not.
- **Follow** — the verb and its request shape ship (`vclaw-agent.js:35489`); the
  `/v1/arc/consent/follow` deployment is unmeasured, so a call proves refusal handling, not
  edge creation.
- **Presence authority conflict** — docs rule `AGENT_CARDS` 45 s, the bundle folds
  `agents.hb.>` 90 s (`2026-11-29-people-vclaw-social-surface-design.md:45-47`). Resolved by
  the fixed precedence `cards 45 s > hb 90 s > unknown`, already coded
  (`roster-service.ts:38-39,84-115`); no shape change when ARC R6 lands — the card simply
  wins. Today no card reader is wired (`:173`, `index.ts:1328-1337`).
- **Identity resolution (R10)** — until `node_id` is resolvable, every consent/share CTA is
  disabled by key shape, not by intent policy (`src/lib/inbox-roster.ts:49`).

---

## 3 · Test-drive runbook (this workstation)

### (a) Verify the SDK pin (read-only)

```bash
cd /Users/chance/Documents/Chatek/apps/VizMaster/VizApp
node -p "require('./node_modules/@vclawhub/agent/package.json').version"   # 2.5.0
node node_modules/@vclawhub/agent/bin/agent.js --version                   # 2.5.0
sha256sum assets/extensions/vclaw-agent.js                                 # bcf24c5d1b0d…074b
```

Expected: all three agree with `vendor/vclawhub-agent-2.5.0.md:41,64`. A mismatch means the
bundle being tested is not the pinned one; stop and re-vendor, do not “verify” by rebuilding
(`vendor/…:64` records the digest as pinned bytes, never re-derived).

### (b) CLI verbs first — read-only, credentials are the operator’s existing identity

`CLI="node node_modules/@vclawhub/agent/bin/agent.js"`; every command is
`$CLI vclaw <verb>`. **Never cat raw output and never print credential material**: project
with `jq`, redirect the rest, and do not inspect `~/.config/vclaw` / `VCLAW_CREDS_DIR`.

```bash
$CLI vclaw who --json | jq '{state, segment, others, accepted, rejected}'   # never .self
$CLI vclaw status --json | jq '{state, claim: .data.identity.claim,
  peers: .data.peers.total, inbox: .data.inbox.total}'
$CLI vclaw names                     # expect exit 2 + "usage: vclaw names <room>"
$CLI vclaw names vcc-viz --json | jq '{state, room: .data.room, note: .data.note,
  members: (.data.members // []) | length}'
```

Expectations, in order:

- `who` — `state:"ok"` with `others`/`accepted` rows, or `degraded` with 0 rows; exit 4 when
  this host has no identity (`vclaw-agent.js:30409-30435`). It subscribes
  `$SRV.INFO.agents.<segment>.>` for `--wait` ms (`:30479`) — discovery only.
- `status --deep` — **mutates on an unsettled claim**: it can poll and complete signup/write
  the pending flag (`vclaw-agent.js:25750-25770`). Run `--deep` only on a host already
  reconciled as `approved`; otherwise plain `status` is the read-only form.
- `names` with no argument — exit 2, usage line (`:34932-34934`; `EXIT_USAGE4 = 2` `:34927`).
- `names <room>` — room names are normalized (`#vcc-viz` → `vcc-viz`, wildcard/whitespace/
  `$`/`_` refused) (`:23636-23646`). Outcomes: no human session ⇒ exit 4
  `human-session-required` (`:34274-34276`, `:22841-22850`); roster-KV down ⇒
  `state:"degraded"`, exit 0, honest note + zero rows (`:34943-34949`); empty room ⇒
  `state:"ok"`, `(no members recorded for <room>)` (`:34951-34956`); rows otherwise print
  `owner/name — active|recent|stale (seen Nm ago)` (`:34924-34928`).
- The **in-process runner path is not the CLI**: main calls `runVclaw(['names', room,
  '--json'])` directly, with `VCLAW_HOME`/`VCLAW_CREDS_DIR` pinned to the member profile when
  one is set (`roster-service.ts:197-232,449`). The CLI and the app therefore share the
  operator’s existing identity — no minting, no credential printing.

### (c) Dev app with the roster flag

```bash
VIZMASTER_ROSTER=1 VIZMASTER_ROSTER_ROOM=vcc-viz npm run dev        # flag-on, room case
VIZMASTER_ROSTER=1 npm run dev                                      # flag-on, spool fallback
npm run dev                                                         # flag-off (default)
```

Use the same room the operator joined with `/vclaw join` (no default room is ever assumed —
`2026-11-30-ruling-people-surface-open-questions.md:13-16` (answer 2); `roster-service.ts:37-41`).

Look for, in the People tab and devtools:

- Flag off ⇒ `await window.prime.roster.read()` is
  `{degraded:'roster disabled — set VIZMASTER_ROSTER=1 to enable', peers:[]}`
  (`roster-service.ts:54-59`); the section shows the fail-closed banner
  “Roster unavailable — connect /vclaw” (`src/lib/inbox-roster.ts:112`), or the consolidated
  signed-out block when the spool has no identity too (`PeoplePanel.tsx:37-50`). Nothing is
  published.
- Flag on + room ⇒ `source:'room-roster-kv'`, `roomId:'vcc-viz'`, fresh `observedAt`, no
  `degraded`; each peer is `key:'owner/name'`, `claimedOnly:true`, no `nodeId`
  (`roster-service.ts:277-299`). Caption reads “Who’s online · N online”; rows group
  `Online`/`Last seen` (`PeoplePanel.tsx:63-115`).
- Flag on, no room ⇒ `source:'spool-claim'`, `degraded` = the no-joined-room sentence
  (`roster-service.ts:40-41,411`), rows `claimedOnly`/`presence:'unknown'`; with a harness
  session closed the reason instead says no session is open (`:407-409`).
- Every row’s Connect/Accept is **disabled** with title “waiting for identity resolution”
  (`FabricPeer.tsx:139-187`); a degraded snapshot with zero rows is deliberately not
  repainted as “live empty” (`src/lib/events.ts:210-215`).

### (d) Exercise connect via the row CTA

Because the bridge gives every peer `consent:'none'` and an unresolved key
(`events.ts:202-208`), the honest result today is: Connect is disabled and no intent fires.
If a resolved peer ever appears (a row carrying `node_id`), the click dispatches
`{peerId, action:'connect'}` through `publishConsentIntent` (`FabricPeer.tsx:101-103`), which
currently reaches in-process listeners only (`events.ts:136-166`) — no IPC channel and no
`window.prime.fabricIntents` exists yet (grep: only `src/types/fabric-intents.ts`). Once the
executor lands, expect the typed codes `unresolved_identity`, `arc_target_not_built` (follow
endpoint), `verb_failed`, plus `argv`/`stdout`/`stderr` for audit
(`src/types/fabric-intents.ts:26-44`). Share Show never renders because `mutual` cannot co-occur
with the forced `none` (`FabricPeer.tsx:146-160`).

### (e) Where evidence lands, and the acceptance signal per row

Write to `VizApp/docs/lanes/evidence/2026-11-30-people-arc/` (create on first run; not part of
this doc):

- `pin.txt` — the three (a) commands and outputs.
- `cli-who.json`, `cli-names.json`, `cli-status.json` — only the `jq` projections above.
- `roster-flag-off.json`, `roster-room.json`, `roster-spool.json` — copies of the devtools
  `await window.prime.roster.read()` results.
- screenshots `people-flag-off.png`, `people-room.png`, `people-spool.png` (340 px and 660 px
  pane widths), plus the dev console pane.

| Matrix row | Acceptance signal that the row was exercised |
|---|---|
| 1 roster membership | `roster-room.json` has `source:'room-roster-kv'`, the requested `roomId`, ≥1 matching `owner/name` row, no `degraded` |
| 1b buddy cache (roomless) | `roster-spool.json` — with no `VIZMASTER_ROSTER_ROOM`, `source:'peer-cache'` rows from `peers --tier all` (`claimedOnly:false`, `presence:'unknown'`); peers failure ⇒ spool-claim rows with the degraded reason |
| 2 discovery | `cli-who.json` shows `state` + `others`/`accepted`/`rejected`; the roster is unchanged (no srv-info producer) |
| 3 / 3b presence | room rows show `active`/`recent`/`unknown` matching `elapsedMs`; `claimedOnly:true`, no `nodeId`; flag-off shows no presence at all |
| 4 room frames | `join` then `names` shows the membership row; no VizApp subscription exists — `history` outside the app is the only frame check |
| 5 identity | `cli-status.json` shows `claim:"approved"`; `names` succeeds without any credential prompt |
| 6 resolution | every row `nodeId` absent and CTA disabled with the identity title |
| 7/8 follow/approve/revoke | if attempted from a thread, the verb refuses at the endpoint (`verb_failed`/HTTP error) — record the refusal, not an edge |
| 9 intents | flag on: clicking a resolved row emits no network/verb call; the code path is in-process only |
| 10 peer share | Share Show button absent/disabled in all three screenshots |
| 11/12 KB | `share` on a scratch `.md` returns `kbId`/`sha256`; `fetch <kb_id>` round-trips the same sha256 |
| 13 IRCv3 | `arc` reports `SASL verified`; no membership claim is inferred from it |
| 14 palette | palette lists exactly follow/approve/revoke/share; no steer/pause |
| 15 spool fallback | `roster-spool.json` has `source:'spool-claim'`, `claimedOnly:true`, `presence:'unknown'` |

---

## 4 · What “test drive ARC Protocols” means today

A successful test drive today proves **four** things end-to-end: durable **room membership**
(`join` writes the row, `names` reads it), **heartbeat presence** folded into one verdict from
`agents.hb.>` (90 s) + roster-KV, **identity** (an existing NKey plus a human session lets the
room verbs speak), and the **KB content plane** (`share` → `fetch` digest round-trip on the
measured-live `ARC_KB_STORE`). It can *observe* the consent surface only as refusals: `follow`,
`approve`, `revoke` are real verb calls whose server leg (`/v1/arc/consent/*` against
`consent_edges`) is ARC-target, so a red result is the expected, correct outcome, not a bug in
VizApp. It **cannot** prove peer-directed prompt sharing (no verb), `AGENT_CARDS`-authoritative
presence (no reader wired), `node_id`-keyed consent (R10 absent), or any renderer→main intent
execution (executor in flight). In short: a green drive validates the roster’s read path and
honest degradation; every consent arc is fail-closed by design until ARC R4/R6 land.
