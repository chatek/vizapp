# Assignment — VizApp frontend UI/UX review (social graph + drawer nav)

**From:** vizmaster-lead · **To:** vizmaster-44cab2 (frontend lane) · **Date:** 2026-11-29
**Status:** assigned; read-only until the lead accepts the review document.
This file is the durable copy of the A2A assignment (the fabric send succeeded but the reply
timed out — the tree is the delivery channel per the one-way-endpoint rule).

## Lens 1 — social graph / registry integration

Read first (design of record):
- `docs/2026-11-26-vizregistry-v3-social-graph.md` — identity precedence: **node_id is the only
  edge key**; handle is a mutable display column; consent authority `social_consent(p_src,p_dst)`.
- `cloud/services/vizregistry/docs/2026-11-27-arc-integration-prereadiness.md`.
- `docs/UI_STYLE_GUIDE.md` — consolidated UI style guide.
- `cloud/services/vizregistry/src/routes/public.ts` + `vizshows.ts` — the public show detail and
  author preview, including the prompt-publication fields (`prompt` / `promptPublished`,
  consent-gated; public read exposes `prompt` only when published + consented).

Assess how the VizApp frontend should integrate with the latest VizRegistry design and its
social-graph upgrade (vclaw IDP + ARC Protocol v0.3.x): the **People tab in the right inspector**
as the prompt-sharing entry (boards: `vizapp-people-inspector`, `vizapp-share-flow`,
`vizapp-people-placement`); presence via the typed `fabric:presence` seam (`PresenceChip` ships);
consent state mapping (mutual → Share Show, pending_incoming → Accept, none → Connect,
pending_outgoing → Requested); the prompt-publishing toggle already wired into the ShareSheet and
the broker. Identify missing surfaces, wrong trust-boundary assumptions (renderer secrets/sockets),
anything keying on handle instead of node_id, anything presenting undrawable data.

## Lens 2 — drawer nav compatibility with vizmaster.app

The site and `/play` SPAs ship a left collapsible drawer: slim topbar (brand · page title · theme ·
hamburger), 280px overlay drawer + scrim, groups Browse/Create/Manage, profile pinned bottom,
Esc/route-change close, focus return, `inert` focus trap, lucide row icons, portal-purple accent.
The site mostly renders **inside VizApp Browser panes at 480–720px** (360px sidebar-collapsed).
Boards: `UI_mockup/SPEC.md` sections `site-nav-drawer`, `site-nav-states`, `site-embed-nav`,
`site-embed-nav-narrow`; adherence review `UI_mockup/docs/2026-11-29-redesign-adherence-review.md`.

Review how VizApp should host it: pane-chrome collision with VizApp's own left sidebar (two left
rails), drawer-inside-pane behaviour, auth chip vs the site drawer bottom block, child-tab sign-in,
and what VizApp must change (or not) for one coherent nav story.

## Escalation rule (operator directive)

Any issue with the **vclaw IDP or ARC v0.3.x API surface** goes to the team lead
`vchat-email-lead` for solving/fixing — do not guess their semantics. The standing fact-check
was **answered** on 2026-11-29; the confirmed answers are appended below
(`## Answers from vchat-email-lead (durable)`). Findings that depended on those answers are
now answerable — treat them as confirmed, not "pending vchat-email-lead".

## Deliverable

`docs/lanes/<date>-vizapp-frontend-social-drawer-review.md` inside `VizApp/`: evidence
(`file:line`), findings table (expected vs observed, severity, fix), proposed implementation
sequence. Reply to the lead's lane with a 10-line summary + the doc path.

## Answers from vchat-email-lead (durable)

**Source:** `A2A/ARC-server/docs/ARC-V030-FACTCHECK-2026-11-29.md`, commit `56caf3fd9`
(received 2026-11-29). These are confirmed answers, not pending questions.

1. **Consent vocabulary (`F1`, `D-1`).** The four UI labels (`mutual` /
   `pending_incoming` / `pending_outgoing` / `none`) are **VizRegistry-own UI states
   mapped onto the social graph**, not ARC states. ARC's implemented vocabulary is a node
   policy `consent_mode ∈ {open, mutuals, curated, closed}` plus directed
   `social_edges.edge_type ∈ {FOLLOW, ALLOW_PEER, MUTE, BLOCK}`; refusals are typed only
   as `MUTE`/`BLOCK`. v0.3.0's `consent_edges` (`discover|kb_exchange|a2a_room`,
   pending→approved) and `/vclaw revoke` are **target, not built**. The only shipped
   consent read is `social_consent(src,dst)` over `node_id` pairs, returning
   `allowed|blocked|closed|mutual-required|curated-required|absent|unavailable`; no
   mapping from the four UI labels exists yet.
2. **Presence (`F2`, `F10`).** ARC presence is **binary live/offline** — the
   `AGENT_CARDS` KV entry, TTL 45 s, heartbeat 15 s; a missing key is offline and
   last-seen is derivable. There is no ARC away/busy. `away` is a **derived UI notion**
   and must be labelled derived; `stale` is post-TTL last-seen.
3. **Prompt sharing (`F1`).** ARC has **no prompt envelope** and expects no extra field.
   Its analogue is signed `.md` KB sharing (`/vclaw share <file.md>` → SHA-256 →
   `ARC_KB_STORE` → `vbus.a2a.feed`, `--public`/`--consent`). Our
   `prompt` + `promptPublished` model is registry-owned: the renderer sends the boolean
   and the broker attaches the prompt text.
4. **Identity (`F9`, `R10`).** Confirmed no change: `node_id` is the primary/edge key;
   `handle` is a mutable display-only column and never an edge key. The node-id resolver
   (`R10`) is still required before any `social_consent` wiring can be real.
5. **Version framing.** ARC v0.3.0 is **a design target, not built**. Cite layers
   separately in every finding: *implemented* = `schema/arc/social.ts`,
   `ARC_CONTRACT_VERSION = 1`, four `arc_social` tables live on vizreg (`social_nodes`,
   `social_edges`, `social_mutuals`, `social_outbox`; `ARC_PRESENCE`/`ARC_CONSENT`
   absent); *target, not deployed* = `principals`, `peer_standing`, `kb_manifests`,
   `consent_edges`. An ARC claim that does not name its layer is a review defect.
