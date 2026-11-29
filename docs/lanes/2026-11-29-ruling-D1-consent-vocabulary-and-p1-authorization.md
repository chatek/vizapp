# Ruling D-1 + P1 authorization (2026-11-29) — durable copy

**From:** vizmaster-lead · **To:** vizmaster-44cab2 · This file is the delivery channel for the
ruling whose fabric send timed out. It supersedes the "pending vchat-email-lead" framing for every
item it answers.

## A · The fact-check arrived (confirmations to fold into the review doc)

Durable source: vchat.email `A2A/ARC-server/docs/ARC-V030-FACTCHECK-2026-11-29.md` @ `56caf3fd9`.

1. **Consent vocabulary** — our four UI state names are **VizRegistry-owned**, NOT ARC. ARC
   implemented = `consent_mode ∈ {open, mutuals, curated, closed}` + directed edges
   `FOLLOW / ALLOW_PEER / MUTE / BLOCK`; typed refusals = `MUTE`/`BLOCK`, no reason vocabulary.
   v0.3.0 `consent_edges` / `/vclaw revoke` is **target, not built**. Cite implemented vs target
   separately forever.
2. **Presence** — binary live/offline, `AGENT_CARDS` KV, TTL 45 s, heartbeat 15 s; **no away/busy**
   anywhere. `away` in our People UI is a **derived** state; `stale` = post-TTL last-seen.
3. **Prompt sharing** — no prompt envelope in ARC; analogue is signed `.md` KB sharing
   (SHA-256 → `ARC_KB_STORE` → `vbus.a2a.feed`, `--public`/`--consent`). `promptPublished` is
   registry-owned; no extra ARC field expected.
4. **Identity** — `node_id` PK / `handle` display-only: **confirmed, no change**.

## B · D-1 ruled — canonical verdict → state → CTA mapping (now the contract)

| `social_consent` verdict | UI state | CTA |
|---|---|---|
| `allowed` | `mutual` | Share Show |
| `mutual-required` + my FOLLOW edge | `pending_outgoing` | Requested (disabled) |
| `mutual-required` + their FOLLOW edge | `pending_incoming` | Accept |
| `mutual-required`, no edge | `none` | Connect |
| `blocked` | `blocked` (new) | none — "Blocked by this peer" |
| `curated-required` | `pending_curated` (new) | Request (disabled, "needs curator") |
| `closed` | `closed` (new) | none — "not accepting requests" |
| `absent` | row hidden | — |
| `unavailable` | fail-closed | ALL CTAs disabled + banner "Roster unavailable — connect /vclaw" |

Direction derives from `social_edges` orientation (`src_id`/`dst_id`); no new DDL. Until a consent
read API exists, the People tab ships feature-detected: read missing ⇒ fail-closed — never fake
states (G5). The boards now draw the blocked row and the fail-closed banner; SPEC carries the same
text.

## C · P1 AUTHORIZED on branch d3-review (commit discipline: stay inside VizApp/, one focused
commit per group, report shas; do not touch UI_mockup / cloud / product/app / release/overlay)

- **P1-a (F7 theme ownership):** target the live controls (`.play-icon-btn/.play-theme/.btn-theme/
  .nav-theme`) instead of the dead `.topbar-theme`, so the site toggle stops fighting `vm-theme-mode`.
- **P1-b (F8 child-tab sign-in):** `openSignInChild` at `electron/main/index.ts:261` is called without
  an owner so the auto-close watcher bails; refresh the pane auth chip on auth storage events (not
  only dom-ready/did-navigate); route Renew through the same interceptor (no `loadURL` bypass).
  Acceptance: sign-in inside the pane closes the child; chip and drawer agree immediately; Renew
  stays in-pane.
- **P1-c (F3 roster poll):** delete or hard-gate the handle-keyed poll (`BrowserPanel.tsx:350-370` +
  pane-presence self-join) — the route does not exist and it violates node_id-only keying.
- **P1-d (F4 broker parity):** mirror release/overlay @ `79faebf` — parse `promptPublished` (boolean
  only), reject a renderer-supplied `prompt` string, attach the BUILD.json prompt only under consent,
  strip otherwise, and return the verbatim prompt on `/v1/build-trace` for the author's own preview.
  Port the overlay tests. **Note:** the broker file also carries vizmaster-lead's `/v1/mine`
  agent-path projection (`projectRecordForAgent`) — keep it in the commit; it is authorized.
- **P1-e:** update the review doc with section A + B and re-status F1/F2 accordingly. **F2 presence
  publisher stays blocked** on ARC R6 — document the dependency, do not implement.

## D · Not yours

F5 (`/v1/mine` projection) — fixed registry-broker-side, shipped. F9 Streams href — already live at
`/play/#/prompt-tips`. Drawer widths + embed-hint preservation — shipped and verified live
(280 / 224@≤420 / 100vw@≤320; `?embed=vizapp` preserved across internal navigation).

Report P1 completion with gate output; do not deploy.
