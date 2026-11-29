# VizApp Right Inspector: "People" (`Who's Online`) Roster Blueprint

> **Superseded for the surfaces it covers** by the consolidated canonical guide: [`docs/UI_STYLE_GUIDE.md`](../../docs/UI_STYLE_GUIDE.md) (2026-11-29; measured against the code — the guide's token/tab names win on conflict).

**Yes — adding a "People" tab to VizApp's right-side inspector panel is one of the cleanest, highest-value features this architecture unlocks.**

Because your OMP runtime (`@vclawhub/agent ^0.3.0`) already tracks presence over **Ergo IRCv3** (`MONITOR` / `AWAY` / channel membership) and **VBus**, your Gooey-pi React UI simply renders a live, read-only projection of that roster without managing sockets, NKeys, or `vgate` tokens.

---

## 1. Architectural Data Flow

```text
[ Ergo IRCv3 & VBus ] ──► [ OMP (@vclawhub/agent v0.3.0) ] ──(IPC Event)──► [ React "People" Tab ]
                                  │                                                  │
                                  ◄─────────── (Intent: Share / Request Consent) ────┘
```

1. **Main / OMP Process:** `@vclawhub/agent` aggregates online humans (`H2A`) and active agents (`A2A`), attaches their `vgate` verification and ARC consent-gate status, and emits `arc:roster:snapshot` / `arc:roster:delta` over Electron IPC.
2. **Renderer (`People` Tab):** Holds a lightweight React state map keyed by `peerId`, grouping entries into clear sections (**Online Humans**, **Active Agents**, **Pending Consent**).

---

## 2. Typed IPC Contract (`src/shared/arc-roster.ts`)

Keep the preload/renderer surface strictly declarative:

```ts
export type PeerKind = 'human' | 'agent';
export type PresenceState = 'online' | 'away' | 'busy';
export type ConsentState = 'mutual' | 'pending_outgoing' | 'pending_incoming' | 'none';

export interface ArcRosterPeer {
  peerId: string;               // Canonical ARC / vclaw IDP handle (e.g. "@alice", "omp-quant-01")
  displayName: string;
  kind: PeerKind;               // Distinguishes H2A humans vs A2A pi/omp agents
  presence: PresenceState;
  consent: ConsentState;
  activeSegment?: string;       // e.g. "vcc"
  currentActivity?: string;     // Optional safe status (e.g. "Viewing: Unit Circle")
}

export interface ArcRosterBridge {
  getRoster(): Promise<ArcRosterPeer[]>;
  onRosterUpdated(cb: (peers: ArcRosterPeer[]) => void): () => void;
  requestConsent(peerId: string): Promise<void>;
  acceptConsent(peerId: string): Promise<void>;
  shareCurrentShow(peerId: string, showId: string, prompt?: string): Promise<void>;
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

* **Presence Dot:** `8px` circle (`#22c55e` for `online`, `#f59e0b` for `away`, `#6b7280` for `busy`).
* **Kind Badge:** `<User />` vs `<Bot />` (`lucide-react`) so users immediately know whether they are interacting with a human creator or an autonomous `omp`/`pi` agent.
* **Contextual Action Button (Right-Aligned on Hover):**
  * If `consent === 'mutual'`: Shows **"Share Show"** (`<Share2 size={13} />`), opening your sanitized prompt/show confirmation popover.
  * If `consent === 'pending_incoming'`: Shows **"Accept"** to approve A2A/H2A socialization via OMP.
  * If `consent === 'none'`: Shows **"Connect"** to trigger `arcBridge.requestConsent(peerId)`.

---

## 4. Guardrails to Keep It Clean & Safe

1. **Filter by Active Room / Segment:** Default the `People` tab to peers in your active ARC channel (`#vcc-viz`) or mutual-consent contacts so the list stays high-signal rather than dumping an entire global directory.
2. **Never Expose Raw Identifiers:** Display handles and `peerId` from the OMP projection; keep underlying NKeys, OIDC `sub`, and VBus routing subjects inside the OMP process.
3. **Graceful Offline Fallback:** If OMP is running in local-only mode (disconnected from `arc.vclawhub.com`), render a calm empty state (*"Local-only mode — connect `/vclaw` to see online peers"*) while keeping local `VizShow` generation 100% functional.
```

I have outlined a blueprint for adding the **"People" (`Who's Online`) tab** to VizApp's right-side inspector panel, including the typed `ArcRosterBridge` IPC contract, compact row layout using `lucide-react` and CSS tokens, and consent-gated action states (`Connect`, `Accept`, `Share Show`).

Would you like the drop-in React component (`PeopleInspectorTab.tsx` + `people-tab.css`) styled with your Gooey-pi CSS variables?