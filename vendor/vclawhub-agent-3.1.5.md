# vclawhub-agent 3.1.5

The `@vclawhub/agent` CLI + extension bundle, vendored from the estate agent-sdk source
tree as a `npm pack` tarball whose manifest was renamed to match VizApp's dependency
alias.

## Provenance

- **Source:** `agent-sdk` tag `agent-sdk-v3.1.5` (PGP-signed annotated tag) =
  commit `1198deae0bd244e11e546daa4ca19a1253362ff1`, "fix(3.1.5): non-fatal fabric
  close + AGENT_CARDS read grants"; npm name `vclaw-sdk`, version `3.1.5`.
- Nothing VizApp-local: this archive is an unmodified **source build** of upstream
  agent-sdk - no VizApp patch files applied. Built in an isolated worktree at the
  tag (`git worktree add /tmp/asdk-clean315 agent-sdk-v3.1.5`), with the tag's own
  installed dependency tree, then the mandatory chain: `rm -rf dist` -> `npm run build`
  -> `npm run build:extensions` -> `npm pack`; manifest renamed to `@vclawhub/agent`
  and repacked. The two extension bundles were `cmp`-proven byte-identical to the
  published 3.1.5 artifacts. The CLI and ARC members are **not** JSR artifacts:
  JSR does not publish `dist/cli.js`, and its `dist/arc/index.js` differs from the
  source build, so JSR's tarball is not a substitute for this archive.
- **Superseded:** `vendor/vclawhub-agent-3.1.4.tgz` and the older
  `vendor/vclawhub-agent-3.1.2.tgz` stay in `reference-artifacts` for provenance and
  are never installed.

## Pinned contents

| Path | Bytes | sha256 |
|---|---|---|
| `dist/pi-extension/index.bundled.js` | 1,610,412 | `c9df3fe573044e61673fd1b4d8c830def00a28e0ec99f888bf9c16736018b3c0` - the shipped `assets/extensions/vclaw-agent.js` (rename-only) |
| `dist/ext-synadia/index.bundled.js` | 366,180 | `6e7818d57a2e392441732ef9d84edd339c4b0b5fa20d759f319098e02e76d7ad` - the local site-fabric sibling extension |
| `dist/cli.js` | 13,792 | `eef15fad4eba1799174ce70da43246c42b71bc95db26ef83a336159a61cca771` - the CLI entry covered by the vendor-pin parser contract |
| `dist/arc/index.js` | 227,389 | `2969087972b37b7008cfa8f53073952f68d903207d426f67064cb5579b91dd0d` - the ARC client (destination PEP) |

## 3.1.5 behavior deltas that matter to the host

- **Non-fatal fabric close.** `connectViaJWT` no longer calls `process.exit(1)` on an
  unexpected close with no `onUnexpectedClose` hook; it logs and continues. Caller-owned
  hooks are unchanged.
- **AGENT_CARDS read grants (Option A).** `PERMISSIONS.CLAIMED_AGENT` mirrors four
  `AGENT_CARDS` read-only direct/stream GET subjects. There is no list API and no
  consumer grant.
- agent-sdk 3.1.5 rebuilds the pi-extension bundle; its e2e harness pins OMP 19.4.9
  with `setupVersion: 3`.

## Pin chain

- Tarball: `vendor/vclawhub-agent-3.1.5.tgz` - 1,343,627 B,
  `70e6b2a5683fd52f58b188daa037c5a36277325e700382498f89ccf5dbcc82ae`,
  lockfile integrity `sha512-6jzy6QSWKMOWpohrrHqXb8mETjjamxq+BhlN/TDrX/2Vyro4vSiUopNXhVRy76hriCI70Ta0kZWt+QLB9JpP5A==`.
- `scripts/release/dependency-pins.json` artifacts row (version/path/size/sha256/
  revision/anchor + shipped sha/size) and the package-lock pin move together;
  `vendor:verify-patches` proves the archive member is byte-identical to the
  shipped asset and `release-identity-pins` anchors the revision, never the
  version label.

## Verification

- `node scripts/release/vendor-agent-pins.mjs` - archive/shipped digests match and the
  shipped bundle is the archive member.
- `npx vitest run tests/release-identity-pins.test.ts` plus the vendor-pin tests.
