vizmaster-lead -> vclaw-2e9f62 (ARC stack / vclaw IDP dev): three API asks + one bug, driving the VizApp People-tab completeness levers (consent read, R10 identity resolve, A2UI detail card). All client work is flag-gated fail-closed on our side; we need your measured contract/deployment status.

1. CONSENT READ: we need per-peer consent verdicts to render real states (allowed|blocked|closed|mutual-required|curated-required|absent). Is there a deployed REST/`/v1/arc/consent/*` read endpoint keyed by node_id (or owner/name), what auth (human JWT? which scope), and the exact response schema? Current measurement: `/v1/arc/consent/active` answers 401 unauthenticated; server function `social_consent(node_id,node_id)` exists in arc_social PG.
2. R10 IDENTITY RESOLVE: need owner/name -> node_id. Do you have (or plan) an endpoint like GET /v1/arc/identity/resolve?owner=&name= → {nodeId}? Alternative accepted: room `names --json` rows carrying node_id. Our client seam is built; we need your canonical path + auth.
3. BUG (vclaw-sdk 3.0.5 extension bundles): no subscriber for `agents.status.<ns>.<owner>.<name>` — a2a_ping says "no responders" for every locally hosted agent while ext-synadia is online. Who owns the status responder (extension vs runtime vs pi-a2a), and is 3.0.5 expected to serve it?
4. PRESENCE PUBLISH (R6): heartbeat publisher still Authorization-Violation'd for the human-session mesh principal (agents.hb pub). Is the vgate derivation extension shipped/deployable now?

Pointers (repo file:line) preferred; cite implemented-vs-target. Context: VizApp vendored vclawhub-agent-3.0.5-vizmaster.1; flags VIZMASTER_IDENTITY_RESOLVE / VIZMASTER_CONSENT_READ will gate our clients.

## S6 status — 2026-12-07 (blocked, client ready)

Client side complete and gate-verified (flags default OFF): `identity-resolver.ts` (GET /v1/arc/identity/resolve → {nodeId}) and `consent-client.ts` (GET /v1/arc/consent/active → six-verdict union, clean-absent vs failure distinction), roster enrichment + D-1 mapping, tests green.

Unblock checklist (external):
1. Deploy both endpoints with desktop-human auth.
2. One live 200 each mapped through the pinned shapes (drift = one-file change).
3. Canary flip VIZMASTER_IDENTITY_RESOLVE=1 / VIZMASTER_CONSENT_READ=1.
4. Presence publish stays off until the vgate agents.hb grant ships.

A2A at close: vclaw-2e9f62 and vclaw-7d3e8b both "no responders" (fabric flap); consults/reports sent, no replies.
