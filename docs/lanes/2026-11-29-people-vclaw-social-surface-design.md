# People — the single VClaw social surface (roster + VClaw Inbox) · design sprint 2026-11-29

**Operator brief (as corrected).** An inspector tab named "VClaw Inbox" was proposed;
the operator superseded it: **the VClaw Inbox features merge INTO the People tab.**
People becomes the one social surface where the user (a) sees the local roster for the
current user via `/vclaw` + IRCv3, (b) sees who's online through other users' (OMP)
agents and the ARC protocols, and (c) picks whom to share prompts with — with the message
spool (today's Inbox) as its lower section. `Inbox` leaves the tab strip.

**Method.** Two independent passes: a read-only interface/reality research pass over the
shipped agent-sdk wiring, the vendored extension bundle, IPC seams and the ARC docs; and a
UX design pass over the shipped Inbox and People panels. Every claim below carries a
`file:line` in the working tree (2026-11-29).

**Deliverables in this pass.** This design doc (research + proposal + plan), a deck board
(`UI_mockup` → `vizapp-people-merged`), and one shipped implementation item from the
brief's part 1 (the Upgrade CTA; see §7).

---

## 0 · Reality check — what ships today

| Surface | Ships today | Evidence |
|---|---|---|
| Inspector tabs | `Browser · Summary · Files · Inbox · People·N` | `VizApp/src/components/Inspector.tsx:64` |
| Inbox pane | vclaw spool, read-only: LIVE/CACHED/UNAVAILABLE, retention/loss lines, counts, refresh, dev fixture bar | `src/components/inspector/InboxPanel.tsx`; `src/lib/inbox-state.ts`; `src/lib/inbox-retention.ts`; `src/hooks/useInboxSnapshot.ts` |
| Inbox IPC | `vclaw-inbox:read` handle + `vclaw-inbox:changed` fan-out (trusted-renderer gated); preload `window.prime.inbox.{read,onChanged}` | `electron/main/ipc.ts:509-526`; `src/types/api.ts:1187-1200` |
| Spool contract | `~/.vclaw/inbox/<tenant>__<self8>.jsonl`, 0600, append-only; `from`/`fromName` are **sender-asserted, never verified** | `electron/main/inbox-spool.ts:16-25, 22-24` |
| Spool state machine | no identity ⇒ unavailable; identity + open harness session ⇒ live; else cached | `electron/main/inbox-spool.ts:103-109` |
| People tab | roster from the typed `fabric:roster` seam; binary presence dot; ruled CTA map; two-step Share Show preview; **fail-closed** (no publisher yet) | `src/components/inspector/PeoplePanel.tsx`; `src/lib/events.ts:85-171` |
| Roster publisher | **none** — `publishFabricPresence` has zero call sites; "Publisher lands with the fabric-service (ARC R6)" | `src/lib/events.ts:34, 54, 82-84` |
| `/vclaw` dispatch | palette's six verbs → literal `/vclaw <verb>` prompt into the active thread | `src/components/CommandPalette.tsx:11-38`; `App.tsx:853` |
| `/vclaw` executor | vendored `@vclawhub/agent` 2.5.0 bundle (`assets/extensions/vclaw-agent.js`, SHA-256 `bcf24c5d…`) injected into **all three harnesses** | `electron/main/extension-manifest.ts:20-41,60-65`; `vendor/vclawhub-agent-2.5.0.md` |
| Main-process verb runner | in-process `runVclaw(argv)` (asar CLI unspawnable) — used for login/signup today | `electron/main/vclaw-identity.ts:196-247` |
| Authentic verbs | `join, names, peers, who, follow <handle>, approve <edge_id>, revoke <edge_id>, share <file.md> [--public], fetch, inbox …, status --deep, …` | bundle `VERBS` map; `who`/`status` are the identity reports |
| **Missing verbs** | palette ships `steer` and `pause`; the bundle's `VERBS` registry has **neither** | bundle grep; `CommandPalette.tsx:15-16` |
| Transport (real work) | NATS over WS `wss://nats.vclawhub.com`; canonical room plane `agents.a2a.room.<room>.{msg,control}`; roster-KV membership; `agents.hb.>` heartbeats (90 s TTL); `$SRV.INFO.agents.<seg>.>` discovery | bundle (`:22284`, `:32571-32576`, `:33039-33133`, `:34066-34133`, `:30409-30483`) |
| IRCv3 | `wss://arc.vclawhub.com` used as a **SASL verification dial only** (`CAP/SASL IRCV3BEARER … QUIT`); no JOIN/NAMES/WHOIS handling exists in the bundle | bundle `:35783-35856`, `:36194-36201` |
| Trust boundary | the socket lives in the **harness child**; renderer holds zero secrets; renderer only dispatches typed IPC/queries | `SKILL.md:35`; `docs/vizapp_ui_integration_guide_omp_arc_trust_boundary.md` |
| Identity | agent identity = NKey only (no login form); human identity = OIDC session in the SDK store (`/vclaw signin`); three keys in play: portal `vm-auth-profile`, local vclaw nkey/spool identity, ARC `node_id` | `electron/main/vclaw-identity.ts:14-40`; `vclaw-sdk-root.ts:39-46`; `BrowserPanel.tsx:487` |

> Superseded 2026-12-09: 'Connect your agent' now signs the human in (OIDC) before the agent claim — docs/lanes/2026-12-09-connect-agent-two-step.md.

**ARC v0.3.0 facts that bind the design** (docs, not guesses):
`social_consent(src,dst)` on estate **`node_id`** is the only shipped consent read;
`consent_mode open|mutuals|curated|closed` + edges `FOLLOW|ALLOW_PEER|MUTE|BLOCK`; v0.3.0
`consent_edges`/revoke is **TARGET, not built**; no `/v1/consent/*` REST exists; presence
authority per docs is `AGENT_CARDS` KV (TTL 45 s), while the shipped bundle folds
`agents.hb.>` (TTL 90 s) + roster-KV; the vclaw canonical room plane is
`agents.a2a.room.*` via the SDK ArcClient (`arc.room.*` is tikoly-only and REJECT on
vclaw). Sources: `cloud/services/vizregistry/docs/2026-11-26-vizregistry-v3-social-graph.md`,
`…/2026-11-27-arc-integration-prereadiness.md`, fact-check `ARC-V030-FACTCHECK-2026-11-29.md`
@ `56caf3fd9`, and `VizApp/docs/lanes/2026-11-29-vizapp-frontend-social-drawer-review.md` §1.

---

## 1 · The interface question — how the local roster is fed

Four candidate sources exist today; ranked:

| # | Source | Data | Effort | Verdict |
|---|---|---|---|---|
| **B** | **`/vclaw names <room> --json` polled by the main process** through the existing in-process runner | roster-KV rows `{owner, name, joinedAt, nkey}` folded with heartbeat presence `{presenceLevel: active|recent|stale, lastSeenMinute}`; honest degraded state ("roster-KV unavailable … no fabricated roster") | Medium — a `VclawRosterService` mirroring `VclawInboxService`, ~60 s poll while a harness session is open; each run opens its own short connection (already documented cost for the suggestions catalogue) | **Recommended** — real membership + advisory presence from planes the shipped bundle already speaks; results land through the **existing typed `publishFabricRoster`** seam, so the renderer needs zero changes |
| A | Spool-derived peer list | distinct asserted `from`/`fromName` + latest ts from the existing snapshot | Trivial — no new transport | **Fallback** — guarantees the roster shows something honest (senders only, `claimedOnly: true`, presence unknown) when no room/fabric is available; matches fail-closed and F10 copy rules |
| C | Main-process long-lived ArcClient (NATS presence + roster-KV watch) | the full fabric plane | High — connection lifecycle, JWT refresh, verification code duplicated from the bundle | Destination once ARC R6 names the publisher; **do not fork it into VizApp main now** |
| D | IRCv3 JOIN/NAMES session | chat membership | — | **Not applicable**: the bundle speaks IRCv3 only as a SASL dial; per the docs, Ergo NAMES is chat-room signal, not an ARC presence authority |

**The interface contract to add** (mirrors the inbox seam; renderer consumes only
`events.ts` types — no new secrets):

```ts
// main → renderer, trusted-renderer-gated like 'vclaw-inbox:changed'
export interface VclawRosterPeer {
  key: string            // `${owner}/${name}` today; node_id when the R10 resolver lands
  handle: string | null  // display-only, never an edge key
  displayName: string
  kind: 'human' | 'agent'
  presence: 'active' | 'recent' | 'stale' | 'unknown'  // bundle vocabulary; 'unknown' for spool-only
  lastSeenMs: number | null
  claimedOnly: boolean   // spool-derived rows: sender-asserted identity, rendered as a claim
  source: 'room-roster-kv' | 'spool-claim' | 'srv-info'
}
export interface VclawRosterSnapshot {
  source: VclawRosterPeer['source']; roomId?: string; observedAt: string
  degraded?: string      // the bundle's honest note when roster-KV is unavailable
  peers: VclawRosterPeer[]
}
// window.prime.roster.read() / .refresh() / .onChanged(cb)
// channels: 'vclaw-roster:read' | 'vclaw-roster:refresh' — intents stay events.ts
```

**Open questions for the operator / ARC lead** (these gate production behaviour, not this
design):
1. Presence authority conflict — docs rule `AGENT_CARDS` KV (45 s); the shipped bundle folds
   `agents.hb.>` (90 s) + roster-KV. Which drives the desktop dot?
2. Which room does VizApp poll by default (`#vcc-viz`)? No default room exists in VizApp today.
3. Identity key — room rows are `owner/name`; ARC consent keys on `node_id` (R10 unresolved).
   Until the resolver lands, `key = owner/name` and **no consent CTA may fire** on unresolved keys.
4. `steer`/`pause` — add upstream verbs or remove the palette entries.
5. Vendor pin skew — `package.json` tarball name (1.5.0) vs the shipped 2.5.0 bundle pin.

---

## 2 · UX — one surface, two stacked sections

**People tab = single flex column: roster section on top, the VClaw Inbox spool below a
1px divider. No inner segmented control. One layout at every pane width (340–660).**

```
┌ tabs ──────────────────────────────────────────────────────┐
│ Browser  Summary  Files  [People 7]               ●chip ✕  │
├────────────────────────────────────────────────────────────┤
│ ╭ roster  max-height:min(320px,46%)  overflow-y:auto ╮     │
│ │ Who's online                      2 online   ⌄     │24px │
│ │ ── Online · 2 ───────────────────────────────────  │18px │
│ │ ● @alice     [Human]  #vcc-viz      [ Share Show ] │38px │
│ │ ● omp-math-1 [Agent]  pi/omp·viewing[ Share Show ] │38px │
│ │ ── Last seen · 4 ────────────────────────────────  │18px │
│ │ ○ @bob       [Human]  last seen 2h ago  [ Accept ] │38px │
│ │ ○ @dana      [Human]  last seen 1d ago  [ Connect ]│38px │
│ │ ○ @eve       [Human]  last seen 3d ago Blocked by… │38px │
│ │ ○ @frank     [Agent]  last seen 5d ago not accepting│38px│
│ ╰───────────────────────────────────────────────────╯     │
│ ─────────────────── 1px var(--border) ─────────────────── │
│ ╭ spool  flex:1  min-height:0  overflow-y:auto ╮            │
│ │ VClaw Inbox [CACHED] 4 messages · 1 unread · seq 44  ⟳ │28px│
│ │ Read from the local spool. No session is open, so …    │    │
│ │ ⚠ Spool mode is 0644 …                                 │    │
│ │ ─ Gone for good up to seq 40 … ─                      │    │
│ │ ┌ card: kev-agent (asserted) #44 09:02 · subject · body ┐│  │
│ ╰─────────────────────────────────────────────────────────╯│
└────────────────────────────────────────────────────────────┘
```

- Row anatomy, dot size, kind pill, CTA sizes: the shipped `.people-*` classes, unchanged.
- Grouping: `Online · N` then `Last seen · N`; inside each group sort by consent rank
  (`mutual → pending_incoming → none → pending_outgoing → pending_curated → blocked → closed`),
  then `lastSeenMs` desc. Actionable rows rise; refusals sink; no filter caps.
- One CTA vocabulary (the ruled map), used by exactly one surface. No "Share prompt"
  button — the verb is **Share Show** (`{peerId, showId}`); the prompt is attached
  broker-side on publication consent. The preview states that.
- The spool keeps its frozen vocabulary (LIVE/CACHED/UNAVAILABLE), retention/loss lines,
  counts, refresh, and the dev fixture bar (now the spool section's fixture control; a DEV
  roster-fixture control joins the roster caption for the F2-blocked worlds).

### States and copy

Two independent machines; neither gates the other.

| Spool ↓ / Roster → | NO PUBLISHER / ALL UNAVAILABLE | LIVE EMPTY | LIVE ROWS |
|---|---|---|---|
| LIVE | banner `Roster unavailable — connect /vclaw` + `Local-only mode — connect /vclaw to see online peers.` (both shipped); spool normal | `Who's online 0 online` + `No one else on this fabric yet.` | design target: two groups, rows |
| CACHED | same roster; spool's CACHED sentence + loss/warning lines | same | same |
| UNAVAILABLE (no local identity) | **consolidated block**: "VClaw isn't set up on this host. / No local identity, so there is no inbox to read and no roster to show. / Run /vclaw in the composer to connect." — zero buttons, one cause one message | — | — |
| ERROR | spool `EmptyState` "Inbox unavailable" inside its section only; roster untouched | same | same |

Copy rules: `last seen just now | Nm | Nh | Nd ago` — never "offline"/"away"/TTL numbers;
online rows show segment or activity; sender stays `name (asserted)`; `unavailable` per
entry disables that row; the banner appears only when nothing was published or all entries
are unavailable (replacing today's `entries.some(…)` over-trigger). Presence decays on a
60 s tick (F10).

### Pick → share flow

1. Entry = the row CTA (never hover/focus/row click).
2. Preview = the shipped `SharePreview` dialog: recipient, show reference, and the standing
   note "The prompt itself is attached by the broker on publication consent — it never
   leaves the renderer from here." Focus-trapped, Esc closes, focus returns to the row.
3. Send = `publishShareShowIntent({peerId: nodeId, showId})` once (node_id only; handle is
   display). No show attached ⇒ CTA disabled, `title="open a show first"` (shipped).
4. After send: a 4 s `aria-live` line "Share intent recorded for @alice — delivery is not
   confirmed." No optimistic chip, no CTA mutation (no ack exists).
5. Refusals: blocked/closed render calm copy with no button and no dialog path.

### Not in scope — what the UI must not claim

Presence without a publisher; presence semantics beyond binary (no away/stale drawn);
delivery acks/read receipts; reasons for refusals; `consent_edges`/revoke (TARGET);
a prompt envelope; "You are @x" (no self node_id in the renderer); roster completeness;
composing/reply (spool is read-only); a standalone inbox tab; any secret/key/subject in
the renderer.

---

## 3 · Tab-strip change

- Remove `inbox` from `tabs` (`Inspector.tsx:64`); strip reads
  `Browser · Summary · Files · People·N`.
- Keep `'inbox'` in the `InspectorTab` union with a legacy comment — `store.ts:264` already
  whitelists only `changes/browser/files/summary`, so no migration is needed; a stale
  `'inbox'` value normalizes to `people` at one point in `Inspector`.
- "VClaw Inbox" survives as the spool section's title (the original rename, satisfied
  without a tab).
- `People · N` badge unchanged (hidden at 0); the spool's unread count lives in its own header.

---

## 4 · Implementation plan (VizApp, sized)

| # | Change | Files | Size |
|---|---|---|---|
| 4.1 | Pure roster logic: grouping, consent rank, counts, copy table, shared `relativeLastSeen` | new `src/lib/inbox-roster.ts` | S |
| 4.2 | Extract `useFabricRoster` + `FabricPeerRow/Cta` + `SharePreview` (re-exports preserved for tests) | new `src/components/inspector/FabricPeer.tsx`; `PeoplePanel.tsx` | S |
| 4.3 | Compose the tab: PeoplePanel owns roster + `useInboxSnapshot`; roster section + `<InboxPanel inbox={…}/>` below the divider; consolidated signed-out block; DEV roster fixtures | `PeoplePanel.tsx`; new `lib/inbox-roster-fixtures.ts` | M |
| 4.4 | Absorb the spool: InboxPanel takes the hook result as a prop; drop `height:100%`; sticky header; keep fixtures/retention/loss verbatim | `InboxPanel.tsx` | S |
| 4.5 | Harden `useInboxSnapshot` for a missing `window.prime.inbox` (typed error, no throw) | `src/hooks/useInboxSnapshot.ts` | XS |
| 4.6 | Drop the tab + normalize stale id | `Inspector.tsx`; `types/api.ts` | XS |
| 4.7 | `showId` plumbing (`useCurrentShow` → Inspector → PeoplePanel) so Share Show is reachable | new `src/hooks/useCurrentShow.ts`; `Inspector.tsx`; `App.tsx` | S |
| 4.8 | Styles (§2 block; `.people-roster/.people-split/.people-group/.people-caption`; spool header sticky) | `src/styles/inspector.css` | S |
| 4.9 | Roster service (Option B) + IPC seam — **behind a flag, default off** until the room/identity questions (§1) are ruled | new `electron/main/roster-service.ts`; `ipc.ts`; `types/api.ts` | M |

Tests: `tests/backend/inbox-roster.test.ts` (grouping/order/copy/no-"offline");
`tests/frontend/people-panel.test.tsx` extended (tab gone; fail-closed with spool;
consolidated signed-out; CTA matrix; share exactly-once; presence decay);
`tests/frontend/inbox-fixtures.test.tsx` through the People composition.

Docs to amend after acceptance: `UI_mockup/SPEC.md` §vizapp-people-inspector/placement,
`docs/UI_STYLE_GUIDE.md` §0/§4 (tab list), review doc §5.

---

## 5 · Deck board

`UI_mockup` → `vizapp-people-merged` draws the merged surface (roster + spool, live target)
plus the shipped fail-closed default below it. Registered in `vizapp/index.ts`; SPEC section
added.

---

## 6 · Open decisions recorded

1. `showId` source: composed show id (`VizshowShowsSnapshot.latest`) vs published build id —
   the disabled state is correct either way until ruled.
2. `unavailable` granularity (banner when nothing published or all unavailable; per-row
   disable otherwise) — needs the People test updated.
3. Consolidated signed-out block vs always-printing the shipped banner+empty pair.
4. Roster section height at short panes (`max-height: 200px` under 760px window height).

## 7 · Shipped in this pass

- **Upgrade / Retry update** now opens `https://vizmaster.app/` (the landing download card)
  in the Browser inspector tab — phases `available`, `error`, `unsupported`; `downloaded`
  still restarts, `not-available` still re-checks, busy phases are no-ops.
- The proposed `Inbox → VClaw Inbox` tab rename was reverted on the operator's correction —
  "VClaw Inbox" is a section title in the merged People surface, not a tab.
