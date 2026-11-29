# VizApp frontend review — social-graph integration & drawer-nav compatibility (2026-11-29)

**Scope.** Two lenses over the VizApp Electron shell (read-only): (1) how the frontend
integrates with the VizRegistry v3 social-graph design behind the ARC v0.3.x surface;
(2) how VizApp hosts the newly shipped left drawer nav of vizmaster.app / /play inside
its Browser pane. No implementation; findings + sequence only.

> **ADDENDUM (2026-11-29, per vizmaster-lead/operator):** any item whose correct
> semantics belong to the vclaw IDP / ARC Protocol v0.3.x surface is marked
> **pending vchat-email-lead** — this doc asserts only measured local behaviour, never
> their semantics. A standing fact-check is out to that lead covering: consent-action
> states, presence projection shape (binary vs away/busy), whether prompt-sharing over
> the fabric needs extra envelope fields, and the node_id identity rule. Their reply
> folds into D-1, F1, F2 (shape), F3/F9 (resolver), F10 (shape), F11 (target syntax).

**Method.** Two independent read-only evidence passes (Lens 1 social/registry; Lens 2
drawer/pane), each pinned to `file:line`, cross-checked against the docs of record.
Baseline: VizApp main `9e806cd`-lineage with the D3/L1/L2 pane work in the working tree;
site/play at `91dab12`. None of the cited VizApp defects were introduced by the drawer
commits (`git show --stat 9e806cd 91dab12` touches no VizApp file) — the redesign
*exposes* them.

**Docs of record used.** `cloud/services/vizregistry/docs/2026-11-26-vizregistry-v3-social-graph.md`
(the lead's brief pointed at `docs/`; the file lives under the service),
`cloud/services/vizregistry/docs/2026-11-27-arc-integration-prereadiness.md`,
`docs/UI_STYLE_GUIDE.md`, `cloud/services/vizregistry/src/routes/public.ts` +
`vizshows.ts`, `UI_mockup/SPEC.md` §vizapp-people-inspector / §vizapp-share-flow /
§vizapp-people-placement / §site-nav-drawer / §site-nav-states / §site-embed-nav /
§site-embed-nav-narrow, `UI_mockup/docs/2026-11-29-redesign-adherence-review.md`.

---

## 0 · What already conforms (verified, not assumed)

| Expectation | Evidence |
|---|---|
| Renderer holds zero secrets | broker hands the pane only `{ port, cap }` (`electron/main/vizshare/index.ts:183`); OIDC tokens stay in main via `safeStorage` (`electron/main/oidc.ts`); no NATS/IRC socket in any renderer (`grep` clean) |
| PresenceChip keys on `node_id`, handle display-only | `src/lib/events.ts:19-30` (entries keyed `nodeId`), `src/components/inspector/PresenceChip.tsx:11-46` (`handle ?? shortNodeId`) |
| Broker host/origin/cap gating sound | `electron/main/vizshare/broker.ts:15-25,148-157`; one capability per webContents, rotated on navigation (`vizshare/index.ts:170-205`); `credentials:'omit'` (`broker.ts:380-385`) |
| Site drawer geometry inside the pane is collision-free | pane toolbar is a 43px host row *above* the guest document (`src/styles/inspector.css:94`); the drawer is `position:fixed` inside the guest (`product/app/src/styles.css:1633-1641`) — different documents, no overlap with the pane auth chip; all drawer hrefs same-origin so navigation stays in-pane |
| No two-left-rails collision | compact layout closes the inspector when sidebar + inspector would co-exist (`src/hooks/usePanelLayout.ts:80-88`); ≤980px the inspector overlays above the sidebar (`src/styles/responsive.css:39`); >980px the site drawer sits at the pane's left edge, adjacent to VizApp's rail |
| `fabric:presence` shape matches the blueprint | typed projection, advisory `last seen`, no "offline" state word (`src/lib/events.ts` contract; `UI_STYLE_GUIDE.md:77-79`) |

Also: the adherence review's H4 ("11 legacy boards on the old `SitePage` topbar") is
**remediated today (2026-11-29)** — every site board (`home, play, my-viz, submit,
access, queue, states, embed, people, streams, follow-cards`) plus `viz-prompt` and
`share-full-prompt` now renders the drawer chrome (`grep` for `SitePage|SiteTopBar|SubNav`
in those files is clean; `tsc --noEmit` 0 errors). Its M11 (empty inspector state never
drawn) folds into finding F1 below.

---

## 1 · Design-doc gap the lead must rule on before code

**D-1 · The consent vocabulary is not yet one language — pending vchat-email-lead.**
- UI side (`docs/UI_STYLE_GUIDE.md:83-87`, `UI_mockup/SPEC.md` §vizapp-people-inspector):
  `mutual → Share Show`, `pending_incoming → Accept`, `none → Connect`,
  `pending_outgoing → disabled Requested`.
- Registry side (`…/2026-11-26-vizregistry-v3-social-graph.md` §2): the only callable
  verdicts are `allowed|blocked|closed|mutual-required|curated-required|absent|unavailable`
  (via `social_consent(p_src,p_dst)`, node_id-keyed, fail-closed), and there is **no
  consent REST API** (`2026-11-27-arc-integration-prereadiness.md` G1: `POST
  /v1/arc/consent/active` is 401-mounted; C-03: registry has no consent producer).
- Consequence: the UI's four-state CTA map has no defined source. Until a ruling maps
  `social_consent` verdicts (plus a pending/incoming signal that does not exist in the
  sandbox DDL) to the CTA states — including the fail-closed `unavailable → all CTAs
  disabled, calm copy` case — any People-tab implementation would present states the
  registry cannot draw (G5 violation). **Decision needed; blocks F1.** The four UI
  state names themselves are part of the standing fact-check to vchat-email-lead
  (consent-action states); treat them as provisional until that reply.

---

## 2 · Findings table

Severity: `block` = ships broken/absent against the design of record; `major` = user-visible
wrong behavior or boundary violation; `minor` = polish/dead code. L1/L2 = finding lens.

| id | lens | severity | surface | expected | observed (file:line) | fix |
|---|---|---|---|---|---|---|
| F1 | L1 | block | Inspector People tab | The ONLY People surface: tab strip gains `People · N`; rows = dot · `@handle` + kind · context · one consent CTA; two-step share preview (`UI_STYLE_GUIDE.md:75-93`) | Tab set is `summary/changes/browser/files/inbox` only (`src/types/api.ts:17`, `src/components/Inspector.tsx:68`); no roster, consent CTA, share intent, or roster IPC anywhere (`electron/preload/index.ts:205` exposes only `prime`) | Add `people` tab + typed roster projection + CTA map; blocked on D-1; CTA copy and the share-envelope fields are **pending vchat-email-lead** |
| F2 | L1 | block | `fabric:presence` seam | Presence ships over one typed seam | `publishFabricPresence` (`src/lib/events.ts:54`) has zero call sites; no `fabric:` IPC in preload/main — the shipped `PresenceChip` can never render | Implement the main-process publisher (snapshot/delta → typed event); the projection shape (binary online/last-seen vs away/busy) is **pending vchat-email-lead** |
| F3 | L1 | major | Pane presence join | node_id is the only key; handle is display (`v3-social-graph` §2) | `selectOwnPresence` joins the viewer by `vm-auth-profile` **display name → roster handle** (`src/lib/pane-presence.ts:91-96`; name sourced from `name ?? preferred_username ?? email`, `cloud/landing/src/auth.tsx:143-157`) — a handle join that can never match | Delete the pane-local join; server marks the viewer's own row by node_id |
| F4 | L1 | major | Pane roster poll | Registry exposes what the client polls | BrowserPanel polls `GET /api/v1/roster` in-page every 60 s (`src/components/inspector/BrowserPanel.tsx:350-370`, `src/lib/pane-presence.ts:39-50`); **the route does not exist** in `cloud/services/vizregistry/src/routes/` — chip permanently hidden | Drop the poll or land the route server-side; never poll identity from the guest |
| F5 | L1 | major | Desktop broker | Prompt publication consent-gated end-to-end | VizApp broker never parses `promptPublished` (`parseSubmission` `electron/main/vizshare/api.ts:243-290`; no `applyPromptConsent` in `broker.ts`) — the flag is silently discarded; registry requires it (`routes/public.ts:189`) | Port the overlay's parser + broker attach (`release/overlay/vizshare/api.ts:293,319`, `broker.ts:74-86`) into `electron/main/vizshare/` |
| F6 | L1 | major | ShareSheet payload | Toggle exists in the shipped payload | `product/app` has the toggle (`src/components/ShareSheet.tsx:112,405,457,657`, commit `79faebf`); `VizApp/product/payload` does not (`src/components/ShareSheet.tsx:452`, client type `lib/vizshare-client.ts:28-33`) — feature unreachable from the desktop | Port toggle + `promptPublished` field into `product/payload` in the same change as F5 |
| F7 | L1 | major | Follow affordance gate | Gate on the follow/consent surface, feature-detected like favourites | Working-tree gate probes `/api/v1/roster` (`cloud/landing/src/views/GalleryView.tsx:292-299`, `src/api.ts:198-204`) — the absent route (F4) hides Follow permanently, and presence says nothing about consent edges | Gate on the actual follow surface or restore `FOLLOW_SURFACE` until it exists |
| F8 | L1 | major | Broker record exposure | Agents never see `author.subHmac`, `consent`, `promptExcerpt` (`cloud/schema/src/vizshow.ts:236`) | `/v1/mine` returns records verbatim, reachable with the file-delivered **agent** capability (`electron/main/vizshare/broker.ts:132-133,209-212`) | Project to consumer fields before returning, on every capability path |
| F9 | L1 | minor | Roster presence join | node_id everywhere | `cloud/landing/src/views/AgentsView.tsx:169` compares `entry.nodeId === binding.nkey` — disjoint identifier spaces, never matches | Join on a real estate node_id — **pending vchat-email-lead** (needs the R10 subHmac→node_id resolver; the identity-rule itself is part of the fact-check) |
| F10 | L1 | minor | Presence staleness | ~90 s TTL enforced | Chip computes `online`/`last seen` only at render, no timer (`PresenceChip.tsx:22-47`) — frozen "online" if the publisher stalls | 60 s re-render tick or client-side TTL; the displayed states may change with the projection-shape fact-check (**pending vchat-email-lead**) |
| F11 | L1 | minor | `/vclaw` palette verbs | Verbs name a target | Palette dispatches bare `/vclaw follow` etc. (`src/components/CommandPalette.tsx:38`) — no peer argument, no prompt for one | Append/prompt the target argument — the argument form (`@handle` vs node_id) is **pending vchat-email-lead** |
| L2-1 | L2 | major | Theme ownership in pane | One theme owner: pane writes `vm-theme-mode`, site toggle hidden | Injected selector `.topbar-theme{display:none}` (`BrowserPanel.tsx:248`) targets the **deleted** `SiteTopBar` class; the live controls are `.play-icon-btn`/`.play-theme` (`product/app/src/components/DrawerNav.tsx:264,409`) and `.btn-theme`/`.nav-theme` (landing `DrawerNav.tsx:244,393`) — site toggle visible and fights the pane | Update the injected selector list |
| L2-2 | L2 | major | Drawer at 360px | 224px drawer at 360; full-width ≤320 (`SPEC` §site-embed-nav-narrow) | `.play-drawer` fixed 280px, only `max-width:calc(100vw - 48px)`, no media query (`product/app/src/styles.css:1639-1640`) — 76–82% coverage in the reachable 340–370px band | `width: clamp(224px, calc(100vw - 136px), 280px)` + ≤320 full-width rule |
| L2-3 | L2 | major | Drawer Streams route | Streams lands on the tips feed | Landing drawer href `/play/#/streams` (`cloud/landing/src/components/DrawerNav.tsx:311`); the reserved id is `prompt-tips` (`product/app/src/App.tsx:31,131`), unknown ids fall back to `catalog[0]` (`:133`) — silent wrong destination | `href="/play/#/prompt-tips"` |
| L2-4 | L2 | major | Child-tab sign-in | Child closes and returns; the drawer CTA relies on it | Guest guard calls `openSignInChild(target)` with no owner (`electron/main/index.ts:261`); the auto-close watcher bails on `owner === undefined` (`:218-225`) → child never closes, lands on `/play` as a duplicate window | Pass the guest `contents` as owner |
| L2-5 | L2 | major | Auth chip freshness | Chip and drawer agree after sign-in | Drawer listens to the `storage` event (`product/app/src/components/DrawerNav.tsx:140-148`); the pane chip re-reads `vm-auth-profile` only on `dom-ready`/`did-navigate` (`BrowserPanel.tsx:250-286`) → after child sign-in the drawer shows Logout while the chip still says "Sign in" | Re-read on window `focus` (or push from the main watcher) |
| L2-6 | L2 | major | Chip sign-in path | Chip "Renew" opens the child tab, /play state kept (its own tooltip `BrowserPanel.tsx:510-514`) | Chip uses `navigate()` → `webview.loadURL()` (`:377-383`); Electron emits no `will-navigate` for programmatic loads, so interception never runs — the pane itself leaves /play | Route the chip through a guest-initiated navigation or an IPC `openSignInChild` |
| L2-7 | L2 | major | Toolbar at narrow pane | Pane controls reachable at 480/360 | Non-wrapping 43px toolbar: 28px buttons + min-80 address + nowrap chip (`src/styles/inspector.css:94-97`); at the reachable ~367px auto-width pane the annotate/open-external controls clip under `overflow:hidden` (`:15`) | ≤460px rule: collapse address text / chip into overflow |
| L2-8 | L2 | minor | Embed hint persistence | `?embed=vizapp` survives in-pane navigation | `withEmbedHint` applied only on host `loadURL`/`src` (`BrowserPanel.tsx:377-383,432`); a drawer anchor to `/` drops it → gallery takes the standalone branch (`cloud/landing/src/views/GalleryView.tsx:219,417-425`) | Re-inject the hint on `did-navigate` for same-origin URLs |

Out-of-scope observation (design ruling, not a VizApp defect): the play drawer ships a
**Dashboard** row (`product/app/src/components/DrawerNav.tsx:364-366`) that `UI_mockup/SPEC.md:277`
says does not exist — already on the adherence review's decision list (its M5).

---

## 3 · Proposed implementation sequence

Each phase is shippable alone; nothing merges before the lead's review. Decisions (§1
D-1 + the adherence review's open rulings) gate the phases that need them.

| # | Phase | Items | Why this order |
|---|---|---|---|
| 0 | Rulings (no code) | D-1 consent-vocabulary mapping incl. `unavailable` behaviour; F7 follow-surface gate contract; L2-3 Streams route id; Dashboard row | Every later phase renders one of these decisions; coding first would paint undrawable states (G5) |
| 1 | VizApp shell correctness (P1 bugs) | L2-4 owner param; L2-5 chip refresh on focus; L2-6 chip sign-in via IPC; L2-1 theme-hide selector | Smallest diff, kills the dead-ended sign-in CTA and the visible theme fight before any new surface lands |
| 2 | Broker/payload parity | F5 + F6 (port `79faebf` broker + payload together); F8 `/v1/mine` projection | Restores the consent-gated prompt chain the registry already serves and closes the subHmac exposure; prerequisite for the People tab's Share Show to have a backend |
| 3 | Presence seam + People tab | F2 main-process publisher; F1 `people` tab (gated on D-1); F3/F4 delete the pane poll path; F10 tick | The tab is the design's only People surface; it consumes the seam from phase 3 and the consent ruling from phase 0 |
| 4 | Site/SPA conformance | L2-2 drawer width clamp; L2-3 Streams href; L2-8 embed hint; L2-7 toolbar overflow rule; F7 follow gate; F9/F11 minors | Site-side fixes ride the SPA repos; sequencing them last keeps VizApp's own regressions off the critical path |

**Verification gate per phase:** VizApp — all five tsconfigs + `vitest` + electron build;
site/play — their own typecheck + the deployed-probe acceptance the lead runs. The
review itself changed no code.

---

## 4 · Confidence & provenance

- Every finding cites `file:line` read directly from the working tree on 2026-11-29;
  the two high-risk claims (F8 exposure path, L2-4 watcher bail) were re-read in full
  context before recording.
- Judgement calls flagged inline: whether GalleryView's roster probe is deliberate
  (code comment says yes, SPEC says no — routed to ruling F7); the L2 "360px comes from
  collapsing the sidebar" premise in the brief is inverted relative to the measured
  layout code (`usePanelLayout.ts:100-108` — collapsing widens the pane; the narrow
  band exists at 981–1100px windows with the sidebar open).
