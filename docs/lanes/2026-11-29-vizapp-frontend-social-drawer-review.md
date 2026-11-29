# VizApp frontend review — social-graph integration & drawer-nav compatibility (2026-11-29)

**Scope.** Two lenses over the VizApp Electron shell (read-only): (1) how the frontend
integrates with the VizRegistry v3 social-graph design behind the ARC v0.3.x surface;
(2) how VizApp hosts the newly shipped left drawer nav of vizmaster.app / /play inside
its Browser pane. No implementation; findings + sequence only.

> **ADDENDUM 1 (2026-11-29, per vizmaster-lead/operator):** items whose semantics belong
> to the vclaw IDP / ARC v0.3.x surface were fact-checked with vchat-email-lead —
> durable record: vchat.email `A2A/ARC-server/docs/ARC-V030-FACTCHECK-2026-11-29.md`
> @ `56caf3fd9`. Confirmed: (1) the four UI consent state names are **VizRegistry-own**,
> not ARC; ARC implemented = `consent_mode` open/mutuals/curated/closed + edges
> FOLLOW/ALLOW_PEER/MUTE/BLOCK (refusals MUTE/BLOCK, no reason vocabulary);
> v0.3.0 `consent_edges`/revoke is **TARGET, not built**. (2) Presence is **binary
> live/offline, TTL 45 s**; "away" is derived UI. (3) ARC has **no prompt envelope**;
> the analogue is the signed `.md` KB share (SHA-256, --public/--consent);
> `promptPublished` is registry-owned. (4) `node_id` PK / handle display-only — confirmed.
>
> **ADDENDUM 2 — D-1 RULED (vizmaster-lead, 2026-11-29).** The canonical
> verdict → UI-state → CTA mapping in §1 is now the contract; applied in §1 and §2.
> P1-a/b/c/d authorized and implemented on this branch (§5); F2 stays BLOCKED on the
> ARC R6 / fabric presence publisher (do not implement client-side).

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

## 1 · D-1 RULED — the canonical consent mapping (vizmaster-lead, 2026-11-29)

The four UI state names are VizRegistry-own vocabulary (not ARC). ARC implemented today:
`consent_mode` open/mutuals/curated/closed + edges FOLLOW/ALLOW_PEER/MUTE/BLOCK; v0.3.0
`consent_edges`/revoke is TARGET/not built (fact-check `56caf3fd9`). Until a consent read
API exists, the People tab ships **feature-detected**: read missing ⇒ render the
fail-closed state, never fake states (G5). Direction (incoming/outgoing) derives from
`social_edges` `src_id/dst_id` — no new DDL.

| `social_consent` verdict | UI state | CTA |
|---|---|---|
| `allowed` | mutual | **Share Show** |
| `mutual-required` + my FOLLOW edge exists | pending_outgoing | **Requested** (disabled) |
| `mutual-required` + their FOLLOW edge exists | pending_incoming | **Accept** |
| `mutual-required`, no edge | none | **Connect** |
| `blocked` | blocked (new UI state) | no CTA; calm "Blocked by this peer" — never invent a reason |
| `curated-required` | pending_curated (new) | **Request** (disabled, "needs curator approval") |
| `closed` | closed (new) | no CTA; "This node is not accepting requests" |
| `absent` | — | row hidden entirely (no edge, no node) |
| `unavailable` | fail-closed | ALL CTAs disabled + one calm banner "Roster unavailable — connect /vclaw"; never optimistic, never a dead button |

**Ruling consequences for the rest of this doc:** D-1 is closed; F1's CTA map is now
specified; F2 remains BLOCKED on the upstream publisher (§2, §5).

---

## 2 · Findings table

Severity: `block` = ships broken/absent against the design of record; `major` = user-visible
wrong behavior or boundary violation; `minor` = polish/dead code. L1/L2 = finding lens.

| id | lens | severity | surface | expected | observed (file:line) | fix |
|---|---|---|---|---|---|---|
| F1 | L1 | block | Inspector People tab | The ONLY People surface: tab strip gains `People · N`; rows = dot · `@handle` + kind · context · one consent CTA; two-step share preview (`UI_STYLE_GUIDE.md:75-93`) | Tab set is `summary/changes/browser/files/inbox` only (`src/types/api.ts:17`, `src/components/Inspector.tsx:68`); no roster, consent CTA, share intent, or roster IPC anywhere (`electron/preload/index.ts:205` exposes only `prime`) | Add `people` tab + typed roster projection + CTA map per the §1 ruling (fact-check folded in: UI states are registry-own; share preview carries no ARC envelope — `promptPublished` is registry-owned) |
| F2 | L1 | **BLOCKED** | `fabric:presence` seam | Presence ships over one typed seam | `publishFabricPresence` (`src/lib/events.ts:54`) has zero call sites; no `fabric:` IPC in preload/main — the shipped `PresenceChip` can never render | **Blocked until the ARC R6 / fabric presence publisher lands upstream** — per the lead, do not implement client-side. When unblocked: binary live/offline, TTL 45 s; "away" is derived UI (fact-check) |
| F3 | L1 | major | Pane presence join | node_id is the only key; handle is display (`v3-social-graph` §2) | `selectOwnPresence` joins the viewer by `vm-auth-profile` **display name → roster handle** (`src/lib/pane-presence.ts:91-96`; name sourced from `name ?? preferred_username ?? email`, `cloud/landing/src/auth.tsx:143-157`) — a handle join that can never match | Delete the pane-local join; server marks the viewer's own row by node_id |
| F4 | L1 | major | Pane roster poll | Registry exposes what the client polls | BrowserPanel polls `GET /api/v1/roster` in-page every 60 s (`src/components/inspector/BrowserPanel.tsx:350-370`, `src/lib/pane-presence.ts:39-50`); **the route does not exist** in `cloud/services/vizregistry/src/routes/` — chip permanently hidden | Drop the poll or land the route server-side; never poll identity from the guest |
| F5 | L1 | major | Desktop broker | Prompt publication consent-gated end-to-end | VizApp broker never parses `promptPublished` (`parseSubmission` `electron/main/vizshare/api.ts:243-290`; no `applyPromptConsent` in `broker.ts`) — the flag is silently discarded; registry requires it (`routes/public.ts:189`) | Port the overlay's parser + broker attach (`release/overlay/vizshare/api.ts:293,319`, `broker.ts:74-86`) into `electron/main/vizshare/` |
| F6 | L1 | major | ShareSheet payload | Toggle exists in the shipped payload | `product/app` has the toggle (`src/components/ShareSheet.tsx:112,405,457,657`, commit `79faebf`); `VizApp/product/payload` does not (`src/components/ShareSheet.tsx:452`, client type `lib/vizshare-client.ts:28-33`) — feature unreachable from the desktop | Port toggle + `promptPublished` field into `product/payload` in the same change as F5 |
| F7 | L1 | major | Follow affordance gate | Gate on the follow/consent surface, feature-detected like favourites | Working-tree gate probes `/api/v1/roster` (`cloud/landing/src/views/GalleryView.tsx:292-299`, `src/api.ts:198-204`) — the absent route (F4) hides Follow permanently, and presence says nothing about consent edges | Gate on the actual follow surface or restore `FOLLOW_SURFACE` until it exists |
| F8 | L1 | major | Broker record exposure | Agents never see `author.subHmac`, `consent`, `promptExcerpt` (`cloud/schema/src/vizshow.ts:236`) | `/v1/mine` returns records verbatim, reachable with the file-delivered **agent** capability (`electron/main/vizshare/broker.ts:132-133,209-212`) | Project to consumer fields before returning, on every capability path |
| F9 | L1 | minor | Roster presence join | node_id everywhere | `cloud/landing/src/views/AgentsView.tsx:169` compares `entry.nodeId === binding.nkey` — disjoint identifier spaces, never matches | Join on a real estate node_id — fact-check confirms `node_id` PK / handle display-only; the subHmac→node_id resolver (R10) remains upstream |
| F10 | L1 | minor | Presence staleness | ~90 s TTL enforced | Chip computes `online`/`last seen` only at render, no timer (`PresenceChip.tsx:22-47`) — frozen "online" if the publisher stalls | 60 s re-render tick or client-side TTL; confirmed shape is binary live/offline (TTL 45 s), "away" derived UI |
| F11 | L1 | minor | `/vclaw` palette verbs | Verbs name a target | Palette dispatches bare `/vclaw follow` etc. (`src/components/CommandPalette.tsx:38`) — no peer argument, no prompt for one | Append/prompt the target argument; edges key on node_id (fact-check), handle is display — resolve the display handle to a node_id before dispatch |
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

---

## 5 · Implementation status (authorized P1 slice, 2026-11-29)

Branch `d3-review` (VizApp submodule); one commit per finding group; **not pushed, not
deployed**.

| Group | Items | Commit | Gate result |
|---|---|---|---|
| P1-a/b/c | theme-hide selector; sign-in child owner + chip focus refresh + guest-initiated Renew/Sign-in; roster poll deleted (`pane-presence.ts` + test + style rule) | `f87d38b6` | typecheck 0 errors ×5 tsconfigs; full vitest green |
| P1-d | broker `promptPublished` parity (boolean-only parse, renderer-prompt rejected, BUILD.json attach on consent, build-trace verbatim author prompt, PROMPT_MAX 4000) + 11 ported tests | `d8011570` | 200 files / 2388 tests passed / 6 skipped; electron-vite build clean |
| P1-e | this doc: fact-check folded (Addendum 1), D-1 ruled (Addendum 2 + §1), F1/F2 status updated | `9e4ba03f` | — |
| F1 | People tab per the §1 ruling: `people` InspectorTab + PeoplePanel (ruled CTA map, two-step share preview, node_id-keyed typed intents, fail-closed default while F2 is blocked) + 5 tests | `1eed0a68` | typecheck 0 errors ×5 tsconfigs; 201 files / 2393 tests passed / 6 skipped; electron-vite build clean |

**Disposition of the rest:** F2 BLOCKED on ARC R6 / fabric publisher (upstream; do not
implement client-side). F5 `/v1/mine` projection — registry-side, lead is fixing. F9
Streams href — fixed live (`/play/#/prompt-tips`). Drawer widths + embed-hint
preservation — site-side, in flight. F1 People tab — **implemented** (`1eed0a68`),
ships fail-closed until the F2 publisher lands.
