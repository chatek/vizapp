# Feature & architecture parity review — `nornzach/oh-my-pi-gui` vs VizApp

**Date:** 2026-12-03 · **Verdict:** different products with a shared agent core; VizApp leads on
member surfaces and release rigor, the external GUI leads on parallel-session workspace and
management breadth. Adopt selectively, not wholesale.

- **Product A:** `nornzach/oh-my-pi-gui` @ `1c97b12d37c3e9415d11e1a65be24788918bb9d2`
  (v1.3.0; MIT per `LICENSE`). Electron 36.9.5, electron-vite 3, React 19, Tailwind 4,
  zustand, TypeScript 5.8. Bundles a purpose-built `omp` binary and spawns it as
  `omp --mode rpc-ui` sidecars.
- **Product B:** VizApp @ `13825f7c0e003c58c4a7e9b3d20b498c01803e1a` (GooeyPi fork).
  Electron 43, electron-vite 5, React 19.2, plain CSS, TypeScript 7. Spawns pi/omp/prime
  harness children through adapters; vendors `prime-agent*` and `@vclawhub/agent`.

**Method.** Read-only censuses of both trees (features and architecture), then spot checks
against source. No builds, tests, or runtime benchmarks were run. Claims that exist only in
Product A's `plan/` docs are labelled **docs-only** — that directory has measurable drift
(§4.4).

---

## 1 · Executive summary

1. **Different optimisation targets.** A is a general *parallel-agent workspace*: tabs,
   two-pane splits, multi-window, worktree-bound sessions, a full terminal/browser/files
   side panel, and deep management surfaces. B is a *VizMaster member cockpit*: VizShow,
   VizShare, People & Rooms/ARC, voice/pet, session collaboration, and a gated release
   pipeline. Most "gaps" are product choices, not defects.
2. **Broad parity on the conversation core.** Streaming Markdown, tool renderers, thinking,
   queue/steering, approvals, model/provider selection, scheduled tasks, PTY terminal and an
   agent-driven browser exist in both. A's renderers and workspace integration are deeper.
3. **The largest structural gap is parallel sessions.** B has one main window and one active
   session surface; A has a sidecar per tab, two-pane split, multi-window and persisted tab
   layout. Closing this is an architecture change (runtime pool + per-tab state), not a UI
   feature.
4. **Opposite agent-integration philosophies.** A is wire-pure: no runtime imports of omp,
   everything over NDJSON, extensions only through omp's own plugin system. B is
   integration-deep: vendored libraries, three harness adapters, and injected capability
   extensions with loopback bearer tokens. Each choice buys something the other lacks.
5. **Do not copy A's bundled-omp model** unless the release strategy changes. B's vendor-pin
   + member overlay + release gates are load-bearing for the VizMaster estate.

---

## 2 · Feature parity matrix

Legend: **yes** = implemented with code evidence; **partial** = present but narrower;
**no** = absent; **docs-only** = claimed, no code path.

| Area | Product A (`oh-my-pi-gui`) | Product B (VizApp) | Gap / note |
|---|---|---|---|
| Streaming Markdown, code, math, Mermaid | yes — `src/renderer/components/chat/ChatStream.tsx:45-70`, `lib/markdown.tsx:14-65` | yes — `src/components/MarkdownText.tsx`, `Transcript.tsx` | parity |
| Tool renderers | ~36 files — `src/renderer/components/tools/` | classified timeline + expandable args/results — `src/components/transcript/timeline.tsx:41-58,108-138` | A richer per-tool UI |
| Collapsible thinking | yes — `ChatStream.tsx:1062-1066` | yes — `timeline.tsx:77-79` | parity |
| Queue / steering | yes — `panels/QueuePanel.tsx:2-7`, `InputArea.tsx:221-247` | yes — `Composer.tsx:626-645` (Enter=queue) | parity |
| Plan approval / Todo | yes — `stores/plan-approval.ts`, `dialogs/PlanApprovalDialog.tsx`, `chat/dock/TodoDockCard.tsx` | **no renderer** (slash command only, `Composer.tsx:112`) | A leads |
| Tool approvals | tiers + per-session override — `dialogs/ApprovalDialog.tsx:2-81` | approval-mode setting + extension dialogs — `AgentSettings.tsx:51`, `lib/extension-ui.ts:39-41` | B narrower |
| Tabs (parallel sessions) | yes, sidecar per tab — `stores/tabs.ts:1-10`, `sidecar-pool.ts:242` | **no** (single main window) | A leads, structural |
| Two-pane split | yes — `layout/SplitWorkspace.tsx:113-120` | **no** | A leads |
| Multi-window | yes — `main/window.ts:111-164` | main + OIDC child only — `electron/main/index.ts:199,468` | A leads |
| Persisted tab layout / restore | yes — `tab-layout.ts:4,111` | session restore only (no tab model) | A leads |
| Worktrees | worktree-bound tabs — `dialogs/WorktreeDialog.tsx:3-8` | checkout picker + worktree service — `CheckoutPicker.tsx:86`, `electron/main/checkouts.ts:29-46` | parity in capability; A binds per tab |
| Projects | session cwd groups + aliases — `Sidebar.tsx:431-447` | harness-scoped projects, folders, pin/readOnly — `types/api.ts:324-341` | parity |
| Terminal | panel + agent `pty:true` wait commands — `panels/TerminalPanel.tsx:119-121` | drawer, multi-tab PTY, selection→composer — `TerminalDrawer.tsx:330-357` | both; A reads agent terminals |
| Browser | full pages + DevTools + agent navigation — `panels/BrowserPanel.tsx:270,442` | hardened webview + agent cursor + annotations — `AgentBrowserLayer.tsx:61-178` | both; A broader |
| Files tree / editor | tree + editor + Quick Look — `panels/FilesPanel.tsx`, `WorkspaceFileEditor.tsx:86-91` | files inspector (tree/preview) | A leads on editing |
| In-transcript find / cross-session search | yes — `chat/transcript-find.ts`, `dialogs/ConversationSearchDialog.tsx` | **no** (sidebar filter only) | A leads |
| Session tree / branch / fork | yes — `dialogs/SessionTreeDialog.tsx:3-21` | **no** | A leads |
| Import / export / share session | Claude/Codex import, HTML export, share dialog — `dialogs/ImportForeignDialog.tsx`, `lib/export-session.ts`, `ShareSessionDialog.tsx` | copy session UUID only — `Sidebar.tsx:169-187` | A leads |
| Models / roles / thinking | roles window + per-role thinking — `settings/ModelRolesWindow.tsx:40-62` | model picker + provider auth — `ModelPicker.tsx:29-45` | A leads on roles |
| Providers | login, custom, fetch models — `settings/ProvidersWindow.tsx:187-214` | OAuth modal + provider settings — `ProviderAuthModal.tsx:13-41` | parity |
| MCP / skills / plugins / hooks | broad management — `panels/ExtensionsPanel.tsx:10-18`, `InventoryPanel.tsx` | plugins page + capability add — `PluginsPage.tsx:275-338` | A leads |
| Agent hub / subagent DAG | hub window + DAG — `panels/AgentHubWindow.tsx:7-16`, `SubagentDag.tsx` | subagents appear in transcript; no hub | A leads |
| Stats / usage dashboard | 10+ routes — `stats/StatsDashboard.tsx:28-39` | per-session Summary panel — `SummaryPanel.tsx:45-74` | A leads |
| Scheduled tasks | scheduler.db, reports, review, insights — `main/scheduler/`, `tasks/TasksWindow.tsx` | RRULE/once, run-now, history — `schedules/service.ts:115-133` | both; A broader |
| Background jobs / coordination | `/jobs`, `proc://`, `agent://` renderers — `CoordinationRenderer.tsx:316-507` | transcript activity + daemon follow-up | A leads |
| Localization / themes | locales en/ru (zh in README), custom themes — `src/renderer/locales/`, `stores/custom-themes.ts` | English UI; theme light/dark | A leads |
| **VizShow** | **no** | loopback build server + shell/preview — `vizshow-service.ts:178`, `VizshowChip.tsx:23` | B only |
| **VizShare** | **no** | broker + capability tokens + release gate — `vizshare/index.ts`, `verify-vizshare-surface.mjs` | B only |
| **People & Rooms / ARC** | **no** (`roster` is subagents) | roster, inbox spool, consent CTA, flag-gated rooms — `FabricPeer.tsx:198`, `people/rooms-service.ts:63` | B only |
| **Voice / desktop pet** | **no** | realtime orb, dictation, pet states — `voice.ts:154-249`, `DesktopPet.tsx:52-124` | B only |
| **Session collaboration** | **no** | `@title` routing + six `vclaw_session_*` tools — `session-mentions.ts`, `docs/session-collaboration.md` | B only |

**Coverage read.** On the generic agent-conversation axis the two are close. A's lead is
concentrated in *workspace parallelism*, *session library depth*, and *management breadth*;
B's lead is concentrated in *member/product surfaces* that A does not attempt.

---

## 3 · Technical architecture comparison

| Axis | A — oh-my-pi-gui | B — VizApp |
|---|---|---|
| Shell | Electron 36.9.5, electron-vite 3, TS 5.8 | Electron 43, electron-vite 5, TS 7 |
| Renderer | React 19, Tailwind 4, zustand (59 stores) — `stores/session.ts:2` | React 19.2, plain CSS, hooks/context, no store lib |
| Agent | Bundled `omp` binary, `--mode rpc-ui` sidecar per tab — `main/index.ts:77-120`, `sidecar-pool.ts:242` | pi/omp/prime children via adapters; vendored `prime-agent*` + `@vclawhub/agent` — `harness-adapter.ts:139-213` |
| Lifecycle | lazy start, warm spare, 3× restart (1/2/4 s), generation guard — `sidecar.ts:46-310` | runtime per session, idle replacement, SIGTERM/KILL ladder — `manager.ts:385-401`, `runtime.ts:267-287` |
| Protocol | NDJSON, v2 chunks, 1 MiB frame / 64 MiB reassembled, 8 s timeout — `rpc-bridge.ts:8-51`, `rpc-client.ts:8` | strict-LF JSONL, 32 pending / 32 MiB, byte-bounded writes, compaction watchdog — `runtime.ts:380-388`, `transport.ts:61-111` |
| Extensions | **not loaded by GUI**; omp plugin system client (`get_plugins`, feature toggles) — `shared/rpc-types.ts:137,287` | capability extension files injected via `--extension` + loopback bearer tokens — `extension-manifest.ts:14-44`, `capability-bridge.ts:40` |
| IPC | one `window.omp`; per-handler type checks; **no zod at boundary** (plan claim stale) — `preload/index.ts`, `ipc.ts:157-179` | one `prime`; trusted-URL authorization on every call/push; channel schema validation — `ipc.ts:188-193,538-545`, `command-schema.ts:45-142` |
| State | zustand domain stores, per-tab runtime hooks | React hooks + reducers; transcript reconciled by message id — `transcript-reconcile.ts:25-38` |
| Transcript scale | tanstack virtualizer — `ChatStream.tsx:362` | windowed 250 + “show earlier” — `transcript/scroll.ts:8-10`, `render-bounds.ts:5` |
| Persistence | electron-store prefs/window; session index (chokidar + LRU); SQLite FTS5 conversation index — `session-index.ts`, `conversation-index.ts` | single schema-gated v4 JSON; harness JSONL; spool; schedules in state — `store.ts:21-39` |
| Terminal | xterm panel; agent PTY via omp | xterm drawer; `node-pty` in main — `terminal.ts:158` |
| Browser | BrowserView/webview host + agent navigation | webview per tab on persist partition — `AgentBrowserLayer.tsx:174` |
| Scheduler | scheduler.db + headless run sidecars — `scheduler/host.ts` | state schedules + executor, max 2 concurrent — `schedules/service.ts:23` |
| Tests | vitest + bun (bot-host) + Playwright — `package.json:24-31` | 5-project typecheck + Biome + Vitest + hermetic Playwright + release gates — `package.json:20-38` |
| Packaging | electron-builder mac/win/linux, bundled `resources/omp`, auto-update | electron-builder multi-target, unsigned, member release pipeline + Forgejo handoff — `docs/RELEASE_FLOW.md` |
| Security posture | sandbox, contextIsolation, CSP, IPC type checks; agent browser shares sign-ins | sandbox, contextIsolation, trusted-URL authorization, validated channels, renderer holds no tokens — `docs/security.md` |

### 3.1 What A's choices buy

- **Crash/restart isolation per tab** and true background sessions.
- **One-binary install**: users need no Bun/Node/omp; the app is the agent runtime.
- **Wire purity**: omp upgrades are a protocol concern, not a source merge; the GUI never
  imports agent internals (`plan/00-overview.md` hard constraints).
- **Thick main process**: FTS5 conversation search, stats server, scheduler, bot host live
  outside the renderer.

### 3.2 What B's choices buy

- **Member capabilities A cannot express** without a fork: VizShow loopback builds,
  VizShare publish broker with capability tokens, ARC People/rooms, session collaboration.
- **Three harnesses** behind one adapter — useful for Pi/OMP/Prime users, but a parity tax:
  every feature must be specified across three vocabularies.
- **Vendored pins + release gates** that keep a member build reproducible and auditable;
  A's bundle-from-source model would fight that pipeline.
- **Stricter IPC validation** at the boundary (A relies on hand-written type checks; its
  plan's “zod-validated” claim is docs-only).

### 3.3 Structural gap analysis — parallel sessions

A's tab model is not just UI state: it is `SidecarPool` (per-tab process, warm spare,
ownership guard) + `tab-layout` persistence + per-tab zustand runtime stores + window spawn.
B has `AgentRpcManager` with multiple runtimes, so the process layer is closer than the UI
suggests, but it lacks: tab descriptors, a tab-scoped renderer store boundary, split layout,
window-scoped session routing, and restore semantics. Porting the *pattern* is feasible;
copying the code is not (different protocol and lifecycle).

---

## 4 · Findings

**F1 · The comparison is asymmetric by design.** A optimises general agent work; B optimises
the VizMaster member experience. A "parity score" would be misleading. Judge gaps by whether
they serve B's product.

**F2 · Parallel sessions are B's largest gap.** Tabs/splits/windows are the reference
implementation for "keep multiple agents working". B's single-window session switcher is the
constraint users will feel first.

**F3 · Session library is the cheapest high-value gap.** Export (HTML/Markdown), in-transcript
find, cross-session search, and a session tree/fork view are bounded features with immediate
value; A proves the UX (`SessionTreeDialog`, `export-session.ts`, `TranscriptFindBar`).

**F4 · Workspace integration is uneven.** B has a terminal drawer and an agent browser, but no
file editor and no unified side panel; A's panel container (Overview/Activity/Agents/Diff/
Files/Terminal/Browser) is the stronger composition.

**F5 · Management breadth.** A ships models/roles, MCP wizard, skills/hooks/commands,
marketplaces, SSH settings, stats dashboard, agent hub/DAG. B ships providers, plugins,
settings, schedules, activity — narrower. Adopt only the surfaces member users need
(roles? MCP? stats?).

**F6 · B's member surfaces are the moat.** VizShow/VizShare/People/ARC/voice/pet/session
collaboration have no counterpart in A. Any parity work must not trade these away or fork
them.

**F7 · Integration philosophy is the real architectural divergence.** A is protocol-pure and
bundles the agent; B is library-integrated and vendors it. A's model is easier to keep in
sync with omp; B's model is required for VizShare/ARC capabilities. Keep B's model; borrow
A's *process-pool* discipline, not its package strategy.

**F8 · A's docs drift; trust code.** Examples: `plan/01-architecture.md` claims zod at the
IPC boundary (not in code), a 30 s RPC timeout (code: 8 s), a 16 ms event batch (code: 32 ms),
and “management surfaces not implemented” (they are). Use A as a UX reference, not a spec.

**F9 · Security tradeoffs mirror the architecture.** A's agent browser shares sign-ins across
all tabs (README states this); B's webview uses a persist partition per tab, with trusted-URL
authorization and tenant-bound IPC. A's IPC lacks schema validation at the
boundary; B's is stricter. Neither is audited here.

**F10 · Performance posture differs.** A virtualises long transcripts and batches events;
B windows to 250 messages (`transcript/scroll.ts:8-10`) and reconciles by id. A will scale better on very long sessions;
B is simpler and avoids a virtualizer dependency.

---

## 5 · Recommendations (prioritised for VizApp)

| Priority | Item | Why | Effort / risk |
|---|---|---|---|
| **P0** | Session export (HTML/MD) + in-transcript find + cross-session search | Bounded, user-visible; A has the reference UX | 1–2 wk; low |
| **P0** | Worktree/session labels in the sidebar + keyboard map audit | Cheap legibility; A binds worktrees per tab | 3–5 d; low |
| **P1** | Tabbed sessions + two-pane split | Largest structural gap; requires tab descriptors, per-tab renderer state, restore | 3–5 wk; medium-high |
| **P1** | Unified side panel (terminal/browser/files) with agent-cooperative terminal | A's composition is stronger; B already has the pieces | 2–3 wk; medium |
| **P2** | Session tree/branch/fork + foreign import | A proves demand; B's OMP adapter already maps fork→branch (`harness-adapter.ts:171`) | 2–3 wk; medium |
| **P2** | Agent hub / subagent DAG + jobs/proc renderers | B has subagent events but no hub; A's cards are the pattern | 2–3 wk; medium |
| **P2** | Stats/usage dashboard (local) | A's 10-route dashboard is over-scoped; start with session cost/tokens | 1–2 wk; low |
| **P3** | MCP/skills/hooks management breadth | Only if member users need it; A is the reference | 2–4 wk; medium |
| **P3** | Localization/themes | Only if member localization is a goal; A has en/ru + themes | 2–4 wk; low |

**Do not adopt:** bundled-omp packaging (breaks the vendor-pin/member release model), the
wire-only extension posture (loses VizShare/ARC capability injection), or A's IPC without
schema validation.

---

## 6 · Evidence and limits

- Product A commit `1c97b12d…`; Product B commit `13825f7c…`. Read-only source review.
- Censuses covered: A `README.md`, `plan/01-04,07,16,18,19,23`, `src/main`, `src/preload`,
  `src/shared`, `src/renderer`; B `package.json`, `electron/main`, `electron/preload`,
  `src/types/api.ts`, `src/pages`, `src/components`, `docs/PRODUCT_PROFILES.md`,
  `docs/capability-integrations.md`, `docs/session-collaboration.md`, `docs/security.md`,
  `docs/validation.md`.
- Not verified: runtime performance, packaging artefacts, provider behaviour, security
  audit, and any claim that exists only in A's plan docs. Line references are to the cited
  commits and can drift.
- Both projects are MIT-licensed; no code was copied in this review.
