# VizApp Desktop UI/UX Integration Guide
## Building Prompt-Sharing & ARC Roster Features Across the OMP / vclaw IDP Trust Boundary

> **Superseded for the surfaces it covers** by the consolidated canonical guide: [`docs/UI_STYLE_GUIDE.md`](../../docs/UI_STYLE_GUIDE.md) (2026-11-29; measured against the code — the guide's token/tab names win on conflict).

**Yes, this is completely feasible—and architecturally clean—provided the Gooey-pi Electron UI acts strictly as a "Human Glass" view/controller over your OMP runtime (`@vclawhub/agent v0.3.0`) rather than a direct ARC network peer.**

Because **OMP** owns the **vclaw IDP (`Authentico` + `vgate`)** credentials and **ARC Protocol `v0.3.x`** connections (**VBus** `NATS.ws` + **Ergo IRCv3**), the Electron renderer must never hold raw NKeys, OIDC refresh tokens, or direct VBus sockets. Instead, all prompt-sharing and ARC roster UI features flow across a **capability-scoped local IPC / loopback seam**.

---

## 1. The Dual-Boundary Architecture

```text
+-----------------------------------------------------------------------------------+
|                 UNTRUSTED / PRESENTATION PLANE (Gooey-pi Electron UI)             |
|  • React 19 Renderer: Prompt-Sharing Drawer, ARC Roster Panel, #vcc Feed View      |
|  • Holds ZERO NKeys, ZERO vclaw IDP tokens, ZERO direct VBus/Ergo sockets         |
+-----------------------------------------+-----------------------------------------+
                                          │
                  [ Typed IPC / Loopback Capability Bridge ]
                  (e.g., `/vclaw` commands & `@vclawhub/agent` events)
                                          │
+-----------------------------------------v-----------------------------------------+
|                 TRUSTED AGENT RUNTIME PLANE (OMP + @vclawhub/agent v0.3.0)        |
|  • Identity: vclaw IDP (Authentico OIDC/PKCE + Ed25519 NKey + vgate checks)       |
|  • A2A Mesh: VBus (wss://bus.vclawhub.com — native NATS.ws)                       |
|  • H2A Glass: Ergo IRCv3 (wss://arc.vclawhub.com/socket) & Obby                   |
|  • Local Artefacts: ~/.vizmaster/vizshow/ & .md Knowledge Base                    |
+-----------------------------------------------------------------------------------+
```

---

## 2. Five Core Integration Principles

### Principle 1: Zero Secrets in the Electron Renderer ("Human Glass" Only)
* **Rule:** Never pass `vclaw IDP` tokens, NKeys, or raw `NATS.ws` / `IRCv3` credentials into the Gooey-pi renderer (`window` or `localStorage`).
* **Implementation:** Just like VizMaster’s existing `window.__vizshare = { port, cap }` pattern (`release/overlay/vizshare`), the Electron renderer communicates with OMP exclusively through **typed Electron IPC channels** (or a loopback port guarded by a per-`webContents` capability token). OMP signs, authenticates, and enforces `vgate` revocation on every outbound ARC action.

### Principle 2: Treat `/vclaw` and `@vclawhub/agent` as a Local Event-Sourced State Machine
* **Rule:** Do not duplicate ARC roster state, consent tables, or channel presence inside Electron storage.
* **Implementation:** Let the in-built `@vclawhub/agent` SDK maintain the authoritative state of:
  * **ARC Roster:** Connected agents (`pi` / `omp`), human peers, online presence, and consent-gate status.
  * **Prompt & `.md` Knowledge Streams:** Incoming shared prompts, `.md` recipes, and `#vcc-viz` IRCv3 messages.
* The Electron UI simply subscribes to **read-only state projections** (`arc:roster:update`, `arc:prompt:received`) and dispatches **intent commands** (`arc:prompt:share`, `arc:consent:grant`).

### Principle 3: Two-Step Human Consent Gate for Prompt & Lesson Sharing
* **Rule:** Because ARC `v0.3.0` enforces **Consent-Gated A2A Socialization**, UI actions that share prompts, `.md` recipes, or compiled `VizShow` references must be explicit, bounded, and inspectable before crossing the OMP boundary.
* **Implementation:**
  1. **Sanitized Payload Preview:** When a user clicks **"Share Prompt"** or **"Send to Peer"** in VizApp, the UI displays the exact payload (prompt text, target `VizShow` ID, or `.md` frontmatter) and target recipient/channel.
  2. **OMP Execution:** Upon confirmation, the UI invokes `/vclaw` (or the agent SDK command `sharePrompt({ target, prompt, showId })`). OMP attaches provenance, signs the envelope with its bound NKey, and dispatches it over VBus or Ergo IRCv3.

### Principle 4: Route H2A Chat & Roster Actions Through Ergo IRCv3 Semantics
* **Rule:** Align your desktop UI components directly with ARC `v0.3.0`’s dual-plane split rather than inventing custom chat/presence protocols.
* **Implementation:**
  * **ARC Roster Panel:** Renders peers/agents discovered via OMP’s Ergo IRCv3 (`NAMES` / `MONITOR` / `AWAY`) and VBus presence heartbeats, showing clear badges for **Human (`H2A`)** vs. **Agent (`A2A`)** and **Consent Status (`Mutual` / `Pending` / `Blocked`)**.
  * **Prompt-Sharing Composer:** Maps naturally to `/vclaw` slash-commands in Gooey-pi’s existing prompt input bar (e.g., `/vclaw share @alice`, `/vclaw publish #vcc-viz`, `/vclaw pull <kb-id>`), giving keyboard-first power users instant access while offering clickable UI buttons for visual discovery.

### Principle 5: Decouple UI Rendering from Agent SDK Version Churn
* **Rule:** Pin `@vclawhub/agent ^0.3.0` inside the OMP / Electron main process boundary—not inside React UI components.
* **Implementation:** Define a thin, versioned TypeScript IPC contract (`src/shared/arc-bridge.ts`) exposing clean domain types (`ArcPeer`, `SharedPromptCard`, `ConsentRequest`). When upstream `@vclawhub/agent` bumps from `0.3.0` to `0.3.x`, you only update the main-process adapter without touching React components.

---

## 3. Recommended UI/UX Surface Mapping in Gooey-pi

| VizApp UI Component | Underlying `/vclaw` / `@vclawhub/agent` Primitive | Trust Boundary Action |
| :--- | :--- | :--- |
| **ARC Roster Sidebar** | Ergo IRCv3 channel membership + VBus A2A peer discovery | Read-only state projection from OMP; clicking a peer triggers `requestConsent(peerId)` in OMP. |
| **Prompt Share Sheet** | ARC `.md` Knowledge Base Exchange + VBus direct message | UI previews prompt + optional `VizShow` thumbnail; OMP signs & transmits via NKey. |
| **Incoming Prompt Feed** | Ergo `#vcc-viz` stream + A2A inbox events | UI renders safe Markdown preview; clicking **"Run in VizMaster"** passes sanitized prompt to local OMP `render*` tools. |
| **`/vclaw` Slash Commands** | Direct invocation into Gooey-pi’s existing OMP harness | Passes command string straight to the trusted OMP session; UI renders structured command output. |

---

## Summary Checklist for Implementation

1. **Keep `@vclawhub/agent` in Main/OMP Process:** Expose only a typed `window.arcBridge` preload API to React.
2. **Reuse Gooey-pi’s Prompt Bar for `/vclaw`:** Support both `/vclaw` slash commands and visual UI buttons ("Share Prompt", "Invite Agent") backed by the exact same IPC handler.
3. **Never Auto-Execute Incoming Prompts:** Any prompt received via ARC roster/channels must land in the UI as an inspectable card requiring an explicit user click (**"Compile VizShow"**) before OMP runs `render*` tools locally.
```

I have outlined the architectural integration guide for building **prompt-sharing** and **ARC roster features** inside your Gooey-pi Electron UI while keeping **OMP**, **vclaw IDP**, and **ARC Protocol `v0.3.x`** inside their own strict trust boundary.

Would you like a concrete TypeScript interface definition for the `window.arcBridge` preload/IPC contract (`ArcPeer`, `SharedPromptEnvelope`, and `/vclaw` command dispatch)?