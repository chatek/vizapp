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
`vchat-email-lead` for solving/fixing — do not guess their semantics. A standing fact-check was
sent to them (consent-action states; presence projection shape — our People board draws
online/away/stale and one relayed note indicates away is now a *derived* state; whether
prompt-sharing needs extra ARC envelope fields — our model is registry-owned
`promptPublished`; and the node_id identity rule). Mark dependent findings
**"pending vchat-email-lead"** until confirmed.

## Deliverable

`docs/lanes/<date>-vizapp-frontend-social-drawer-review.md` inside `VizApp/`: evidence
(`file:line`), findings table (expected vs observed, severity, fix), proposed implementation
sequence. Reply to the lead's lane with a 10-line summary + the doc path.
