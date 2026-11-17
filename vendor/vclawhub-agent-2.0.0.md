# vclawhub-agent 2.0.0

The `@vclawhub/agent` CLI + extension bundle (agent-sdk, the **2.0.0 P1
subtraction**, UPGRADE.md v12 §4). Vendored from the `npm pack` tarball built
by the agent-sdk lane (commit `852bfa1`); proofs and the consumer census live
in agent-sdk `docs/P1_SUBTRACTION.md`.

- Tarball SHA-256: `784731f61a35eeb45fd0a09af0a1d50e850ae82084269ab36529e03ae16c3bdc`
  (946,403 B, 371 files — the 2.0.0 cut: `src/daemon/` + 6 CLI verbs deleted
  (S1); the CLI table merged 24 → 10 top-levels (S2); the `/vchat-*`
  extension commands carry deprecation pointers, `/vchat-family` is a
  pointer-only stub (S3); the MCP fabric tools dial the JWT path — E33 (S5)).
  **Supersedes `07ff87a5…` (1.5.0, 921,619 B).** The registration surface the
  shipped-contract test enumerates is unchanged (`vclaw` + the six `vchat-*`
  names); only descriptions/behavior of the legacy aliases changed.

- Unpatched: base == patched, no `.patch` — but this archive is **not** skipped
  by the vendor gate: `npm run vendor:verify-patches` pins its digest and size
  and proves by extraction that `dist/pi-extension/index.bundled.js` is
  byte-identical to the shipped `assets/extensions/vclaw-agent.js` (enforced by
  [`vendor-agent-pins.mjs`](../scripts/release/vendor-agent-pins.mjs) and
  re-checked by `tests/release-vendor-agent.test.ts`). A re-vendor that forgets
  to update this note, or a bundle swapped without a re-vendor, fails the gate.

## Pinned contents

| file | bytes | SHA-256 |
| `dist/pi-extension/index.bundled.js` → shipped as `assets/extensions/vclaw-agent.js` | 1,038,254 | `3cd8b2a1f1e06b77dc08ab4c0cdd2a67fe46530ed73d8d0391a1d241b8b4d7e2` — 16 verbs; worker-mode + the daemon client deleted (S1); the six `vchat-*` names carry deprecation pointers (S3) |
| `dist/ext-synadia/index.bundled.js` | 364,074 | `dee4e7232546f94e83f111d0cb4abda4423cc0fd510cd924e65fce84589206c6` — UNCHANGED from 1.5.0 (the drift canary holds: deterministic from unchanged source) |
| `dist/cli.js` | 14,077 | `ae44877218ff3b9f7cfc0695b69b4aa1ea3818c8e4d662ef50aa0fd47133eaf5` — the merged 10-top-level wrapper (S2); the exit-class mapping (unknown option → 2) is unchanged |

Built with the SDK's `npm run build` (`tsc && build:extensions`) immediately
before `npm pack` — the rebuild-trap invariants from the 1.5.0 note apply
unchanged; the ext-synadia canary digest above IS the check that they held.

Artefact history: `50a5e9ec…` → `a511aa4b…` → `459b0b4f…` → `07ff87a5…`
(1.5.0) → `784731f6…` (this pin, 2.0.0).
