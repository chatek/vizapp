# vclawhub-agent 3.1.4

The `@vclawhub/agent` CLI + extension bundle, vendored from the estate agent-sdk source
tree as a `npm pack` tarball whose manifest was renamed to match VizApp's dependency
alias.

## Provenance

- **Source:** `agent-sdk` tag `agent-sdk-v3.1.4` (PGP-signed annotated tag) =
  commit `0151e7d4d6ede477254a7ed2fe837aa4fefde966`, "chore(release): 3.1.4 - close
  C1 sender authentication"; npm name `vclaw-sdk`, version `3.1.4`.
- Nothing VizApp-local: this archive is an unmodified clean-dist build of upstream
  agent-sdk - no VizApp patch files applied. Built in an isolated worktree at the
  tag (`git worktree add /tmp/asdk314 agent-sdk-v3.1.4`), `bun install
  --frozen-lockfile`, then the mandatory chain: `rm -rf dist` -> `npm run build` ->
  `npm run build:extensions` -> `npm pack`; manifest renamed to `@vclawhub/agent`
  and repacked. All four archive members were `cmp`-proven byte-identical to the
  source build before vendoring.
- **Superseded:** `vendor/vclawhub-agent-3.1.3.tgz` (local-fabric endpoint/token
  consistency) stays in `reference-artifacts` for provenance and is never installed.

## Pinned contents

| Path | Bytes | sha256 |
|---|---|---|
| `dist/pi-extension/index.bundled.js` | 1,610,092 | `3e8b2944881e3fce5fabbc084547973431e042bad016048dcf83819ac3c5e956` - the shipped `assets/extensions/vclaw-agent.js` (rename-only) |
| `dist/ext-synadia/index.bundled.js` | 366,180 | `6e7818d57a2e392441732ef9d84edd339c4b0b5fa20d759f319098e02e76d7ad` - the local site-fabric sibling extension |
| `dist/cli.js` | 13,792 | `eef15fad4eba1799174ce70da43246c42b71bc95db26ef83a336159a61cca771` - the CLI entry covered by the vendor-pin parser contract |
| `dist/arc/index.js` | 227,389 | `2969087972b37b7008cfa8f53073952f68d903207d426f67064cb5579b91dd0d` - the ARC client (destination PEP) |

## 3.1.4 behavior deltas that matter to the host

- **C1 sender authentication closed.** Contracts (`src/contracts/contracts.ts`,
  `schema-types.ts`) and `vclaw-lifecycle.ts` now authenticate the sender on the
  paths C1 flagged; a new `roster-site-fabric` integration test covers the
  site-fabric roster flow end to end.
- The 3.1.3 local-fabric endpoint/token consistency fix is retained (single
  endpoint/token root for the local plane; `A2A_ROSTER` requirement reported
  explicitly when JetStream is off).

## Pin chain

- Tarball: `vendor/vclawhub-agent-3.1.4.tgz` - 1,311,328 B,
  `dd3cdcc505d87ce31e28c377a441202a4a84648adcb0702d09873e5571ba68a3`,
  lockfile integrity `sha512-+jN8w3ESwDGSU4WXEqPx95tw5hkZrcnaOh86NaTBrUOyWfn0WOumkwtT8qWGolIt32dGG0EhrEjJqKvYcrD22Q==`.
- `scripts/release/dependency-pins.json` artifacts row (version/path/size/sha256/
  revision/anchor + shipped sha/size) and the package-lock pin move together;
  `vendor:verify-patches` proves the archive member is byte-identical to the
  shipped asset and `release-identity-pins` anchors the revision, never the
  version label.

## QA evidence

Retested in the VClaw inspector panel on the packaged QA build
(`VizMaster-1.1.24-vizmaster-arm64`, shipped extension `3e8b2944...`): full verb
matrix, claim/signin suite, local-fabric room verbs, site-fabric `who`, and the
`registry`/site-token prerequisites - see
`docs/lanes/2026-12-08-vclaw-panel-e2e-round.md`.
