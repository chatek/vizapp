# VizApp Right Inspector: "People" (`Who's Online`) Roster Blueprint

> **Superseded for the surfaces it covers** by the consolidated canonical guide: [`docs/UI_STYLE_GUIDE.md`](../../docs/UI_STYLE_GUIDE.md) (2026-11-29; measured against the code — the guide's token/tab names win on conflict).
>
> **ARC fact-check (2026-11-29; `A2A/ARC-server/docs/ARC-V030-FACTCHECK-2026-11-29.md`, commit `56caf3fd9`), supersedes the ARC claims below.** Cite layers separately: **implemented** = `schema/arc/social.ts`, `ARC_CONTRACT_VERSION = 1`, four `arc_social` tables live on vizreg (`social_nodes` with `consent_mode ∈ {open,mutuals,curated,closed}`, `social_edges` with `edge_type ∈ {FOLLOW,ALLOW_PEER,MUTE,BLOCK}`, `social_mutuals`, `social_outbox`; `ARC_PRESENCE`/`ARC_CONSENT` absent). **v0.3.0 target, not deployed** = `principals`, `peer_standing`, `kb_manifests`, `consent_edges` (`discover|kb_exchange|a2a_room`, pending→approved, `/vclaw revoke`). Presence is **binary live/offline** from `AGENT_CARDS` KV (TTL 45 s, heartbeat 15 s; missing key = offline, last-seen derivable) — `away`/`busy` are not ARC states. Identity: `node_id` is the PK; `handle` is a mutable display-only column, never an edge key. The four consent labels below are **VizRegistry UI vocabulary**, not ARC states; no mapping to ARC verdicts exists (ruling required).

**Yes — adding a "People" tab to VizApp's right-side inspector panel is one of the cleanest, highest-value features this architecture unlocks.**

The OMP runtime (`@vclawhub/agent ^0.3.0`) is the trusted plane; the Gooey-pi React UI renders a read-only projection of the roster without managing sockets, NKeys, or `vgate` tokens. Presence must come from ARC's binary live/offline signal (`AGENT_CARDS` KV, 45 s TTL, 15 s heartbeat), not from Ergo `MONITOR`/`AWAY`, which is not an ARC presence authority. Any richer tier (`away`/`busy`/`stale`) is derived UI and must be labeled as such.

---

## 1. Architectural Data Flow

```text
[ Ergo IRCv3 & VBus ] ──► [ OMP (@vclawhub/agent v0.3.0) ] ──(IPC Event)──► [ React "People" Tab ]
                                  │                                                  │
                                  ◄─────────── (Intent: Share / Request Consent) ────┘
```

1. **Main / OMP Process:** `@vclawhub/agent` aggregates online humans (`H2A`) and active agents (`A2A`) from ARC's binary presence (`AGENT_CARDS` KV, 45 s TTL), reads consent through `social_consent(src,dst)` where the node-id resolver exists, and emits `arc:roster:snapshot` / `arc:roster:delta` over Electron IPC. Consent verdicts come from the implemented vocabulary; v0.3.0 `consent_edges` approval/revoke is target-only.
2. **Renderer (`People` Tab):** Holds a lightweight React state map keyed by `nodeId`, grouping entries into clear sections (**Online Humans**, **Active Agents**, **Pending Consent**); the handle is display text only.

---

## 2. Typed IPC Contract (`src/shared/arc-roster.ts`)

Keep the preload/renderer surface strictly declarative:

```ts
export type PeerKind = 'human' | 'agent';
// ARC's contract is binary. `away`/`busy`/`stale` are VizRegistry-derived display
// tiers, never ARC presence states; render them with a `derived` label.
export type PresenceState = 'live' | 'offline';
export type PresenceDisplay = PresenceState | 'away' | 'stale'; // derived UI only
// VizRegistry UI vocabulary — NOT ARC states. ARC implemented vocabulary is
// consent_mode + social_edges (see banner); v0.3.0 consent_edges is target-only.
export type ConsentState = 'mutual' | 'pending_outgoing' | 'pending_incoming' | 'none';

export interface ArcRosterPeer {
  nodeId: string;               // Identity key (social_nodes.node_id) — the only edge key
  handle: string;               // Mutable display-only column; never used as a key
  displayName: string;
  kind: PeerKind;               // Distinguishes H2A humans vs A2A pi/omp agents
  presence: PresenceState;      // live/offline from AGENT_CARDS KV (45 s TTL)
  presenceDerived?: PresenceDisplay; // optional derived tier, labeled derived in UI
  consent: ConsentState;        // VizRegistry UI projection, not an ARC state
  activeSegment?: string;       // e.g. "vcc"
  currentActivity?: string;     // Optional safe status (e.g. "Viewing: Unit Circle")
}

export interface ArcRosterBridge {
  getRoster(): Promise<ArcRosterPeer[]>;
  onRosterUpdated(cb: (peers: ArcRosterPeer[]) => void): () => void;
  requestConsent(nodeId: string): Promise<void>;
  acceptConsent(nodeId: string): Promise<void>;
  // No ARC prompt envelope exists. Our prompt/promptPublished model is
  // VizRegistry-owned; the ARC analogue is a signed .md KB share (SHA-256 ->
  // ARC_KB_STORE -> vbus.a2a.feed, --public/--consent).
  shareCurrentShow(nodeId: string, showId: string, prompt?: string): Promise<void>;
}
```

---

## 3. UI/UX Layout in Gooey-pi's Right Inspector Panel

Using your standardized **React 19 + Plain CSS Tokens + `lucide-react`** stack:

### A. Inspector Tab Bar
Add a **`People`** tab (with a live online count badge, e.g., `People · 4`) right alongside your existing inspector tabs (e.g., `Properties`, `Parameters`, `Files`):
* **Icon:** `<Users size={14} />` from `lucide-react`.
* **Badge:** Subtle pill styled with `--bg-elevated` and `--text-muted`.

### B. Roster Row Anatomy
Each row in the `People` tab stays compact (`36px–40px` height) to fit naturally inside a narrow right-hand inspector drawer:

```text
+-------------------------------------------------------+
|  [●]  @alice                     [Human]   [Share ↗]  |
|       Working in #vcc-viz                             |
+-------------------------------------------------------+
|  [●]  omp-math-helper            [Agent]   [Consent]  |
|       pi/omp · v0.3.0                                 |
+-------------------------------------------------------+
```

* **Presence Dot:** `8px` circle. Binary contract: `live` (`#22c55e`) / `offline` (`#6b7280`, rendered as `last seen <relative>`). `away` (`#f59e0b`) and `busy` are **derived UI tiers** — draw them only with an explicit derived annotation; they are not ARC states.
* **Kind Badge:** `<User />` vs `<Bot />` (`lucide-react`) so users immediately know whether they are interacting with a human creator or an autonomous `omp`/`pi` agent.
* **Contextual Action Button (Right-Aligned on Hover):**
  * If `consent === 'mutual'`: Shows **"Share Show"** (`<Share2 size={13} />`), opening your sanitized prompt/show confirmation popover.
  * If `consent === 'pending_incoming'`: Shows **"Accept"** to approve A2A/H2A socialization via OMP.
  * If `consent === 'none'`: Shows **"Connect"** to trigger `arcBridge.requestConsent(nodeId)`.
  * These four labels are VizRegistry UI nouns. ARC's typed refusals are only `MUTE`/`BLOCK`; `v0.3.0` `consent_edges` approval/revoke is target, not built.

---

## 4. Guardrails to Keep It Clean & Safe

1. **Filter by Active Room / Segment:** Default the `People` tab to peers in your active ARC channel (`#vcc-viz`) or mutual-consent contacts so the list stays high-signal rather than dumping an entire global directory.
2. **Never Expose Raw Identifiers:** The projection is keyed by `node_id`; `handle` is display-only (mutable, never an edge key). Keep underlying NKeys, OIDC `sub`/`subHmac`, and VBus routing subjects inside the OMP process.
3. **Graceful Offline Fallback:** If OMP is running in local-only mode (disconnected from `arc.vclawhub.com`), render a calm empty state (*"Local-only mode — connect `/vclaw` to see online peers"*) while keeping local `VizShow` generation 100% functional.
```

I have outlined a blueprint for adding the **"People" (`Who's Online`) tab** to VizApp's right-side inspector panel, including the typed `ArcRosterBridge` IPC contract, compact row layout using `lucide-react` and CSS tokens, and consent-gated action states (`Connect`, `Accept`, `Share Show`).

Would you like the drop-in React component (`PeopleInspectorTab.tsx` + `people-tab.css`) styled with your Gooey-pi CSS variables?