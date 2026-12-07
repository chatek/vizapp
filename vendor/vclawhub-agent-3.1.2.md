# vclawhub-agent 3.1.2

The `@vclawhub/agent` CLI + extension bundle, vendored from the estate agent-sdk source
tree as a `npm pack` tarball whose manifest was renamed to match VizApp's dependency
alias.

## Provenance

- **Source:** `agent-sdk` at HEAD `b9d1fd508baea2045aef33a4a934f87cb4137f48`
  (version `3.1.2`, npm name `vclaw-sdk`).
- Nothing VizApp-local: this archive is an unmodified build of upstream agent-sdk — no
  VizApp patch files were applied. The previous `3.0.5-vizmaster.2` patch set is now
  **upstream**, so 3.1.2 does not carry a `vizmaster.N` suffix:
  - `src/extension/pi-adapter.ts`: host UI methods (`notify`, `confirm`, …) are invoked
    through the receiver (`ui.notify(...)`), never as detached locals — omp's rpc-mode
    adapter is class-method based and a detached call throws.
  - `src/pi-extension/features/vclaw-lifecycle.ts`: `/vclaw` notify is receiver-bound;
    `signin --wait` background/desktop listener path uses the 600 000 ms cap; the
    durable `vclaw_cmd` custom row (`display: true`, `excludeFromContext: true`,
    `details: { verb, ok }`) is upstream.
  - `src/pi-extension/features/a2a-commands.ts`: buddy `confirm` is receiver-bound.
  - `src/vclaw/verbs/signin.ts`: the OAuth callback answers a minimal HTML page
    (`text/html`) instead of bare text.
- **Tag distance:** `agent-sdk-v3.1.2` = `524e765`; HEAD is 4 commits past it —
  `1ad7d0d` (fix(3.1.2): gate site-plane replay state on authorization), `5b3257c`
  (fix(3.1.2): close F2-F5 roster/reply/handler residuals), `17129e2`
  (build(3.1.2): rebuild pi-extension for F2-F5), and `b9d1fd5`
  (test(3.1.2): correct F2/F4 test coverage — test files only, no `src/` or `dist/`
  input changed). The build inputs are the same as `17129e2` (tag + 3).
- **Clean-dist chain (mandatory):** `rm -rf dist` → `npm run build` (tsc) →
  `npm run build:extensions` (`build-pi-extension.mjs` + `build-ext-synadia.mjs` +
  `build-arc.mjs`; `build:extensions` does not require `build:arc` separately) →
  `npm pack --pack-destination /tmp/v312pack`. No dependency changes; repo gates and
  linters were intentionally not run for this vendoring step.
- **Manifest rename (vendored, documented):** inside the extracted archive, only
  `package/package.json` was edited — `name: "vclaw-sdk"` → `name: "@vclawhub/agent"`,
  version still `3.1.2` — and the archive repacked with tarball root `package/`. A
  diff of the archive manifest against the source `package.json` shows the name as
  the only change. No `dist/**` bytes were touched.
- **Member fidelity:** all four pinned members were extracted from the final archive
  and `cmp`-proven byte-identical to the source `dist/` build output
  (`dist/pi-extension/index.bundled.js`, `dist/ext-synadia/index.bundled.js`,
  `dist/cli.js`, `dist/arc/index.js`).
- **Tarball:** `vclawhub-agent-3.1.2.tgz`, 1,310,851 bytes, SHA-256
  `e419470195a292e0f2f714b35e227b841d50d3174b8d287fbfbbd0ea90939c91`.
  The digest is not portable (same rule as prior rows): the pin records the bytes
  committed here and is never re-derived from a rebuild.
- **Supersession:** this archive supersedes `vizmaster.2`
  (`vclawhub-agent-3.0.5-vizmaster.2.tgz`, 1,252,905 B,
  `b2dc5619bcf0988a4c5fbcba67afc8d61533529b70f1b553bfa11bbe64967ec3`), which remains
  on disk with its note. The active pin should move to this row.
- **Not copied into VizApp yet:** `dist/pi-extension/index.bundled.js` is intended to
  ship as `assets/extensions/vclaw-agent.js` rename-only; the follow-up fills the pin
  digests/sizes from the table below after the asset copy.

## Pinned contents

| file | bytes | SHA-256 |
| `dist/pi-extension/index.bundled.js` | 1,610,006 | `b2c9fac366fda7e6185c6c9eaa7c99651c4a0852a9d2faa803f5fa05b675a49e` — shipped as `assets/extensions/vclaw-agent.js`, rename-only; upstream F2-F5 pi-extension bundle |
| `dist/ext-synadia/index.bundled.js` | 366,180 | `6e7818d57a2e392441732ef9d84edd339c4b0b5fa20d759f319098e02e76d7ad` — the local site-fabric sibling extension (signed A2A + roster identity residuals) |
| `dist/cli.js` | 13,792 | `eef15fad4eba1799174ce70da43246c42b71bc95db26ef83a336159a61cca771` — the CLI entry covered by the vendor-pin parser contract |
| `dist/arc/index.js` | 227,389 | `2969087972b37b7008cfa8f53073952f68d903207d426f67064cb5579b91dd0d` — the ARC client (destination PEP) |

## 3.1.2 behavior deltas that matter to the host

- **Durable `/vclaw` output is already present upstream** — the `vclaw_cmd`
  `custom_message` row (display-only, persisted, excluded from context, exit code in
  `details`) is upstream, as is the transient `ui.notify` toast. No patch needed.
- **`signin` detaches** — `/vclaw signin` returns the turn immediately while the
  background listener runs to the 600 000 ms window regardless of a short `--wait`.
- **HTML OAuth callback** — the local signin callback answers a minimal HTML page
  rather than bare text.
- **Quiet defaults** — `extension.quiet` defaults to `true`; ambient
  `presence_update` / `peer_discovered` / `peer_evicted` / refresh-fault events are
  suppressed, while claim/retire notices and all slash-command results still reach the
  human. Opt out with `extension.quiet: false`; `VCLAW_QUIET=1` forces quiet.
- **Signed A2A** — cloud V2 frames require an `ed25519-nkey-v1` envelope signature
  bound to the recipient nkey and to a roster identity, with no unsigned fallback.
