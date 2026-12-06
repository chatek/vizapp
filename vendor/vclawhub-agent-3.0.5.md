# vclawhub-agent 3.0.5

The `@vclawhub/agent` CLI + extension bundle (agent-sdk @ `81a9ad5` — "feat(arc): add the
a2ui room frame class"). Vendored from the `npm pack` tarball built on this workstation
from the estate source tree at the pinned revision; main is the latest build channel for
this SDK (see the 2.5.0 note for the settled operator rulings on prepackage vs. installer
vs. JSR).

- Build tree state: agent-sdk checked out clean at `81a9ad5` in `src`, `scripts`, `bin`,
  `skills`, configs; `npm run verify:pack` PASSED at the pack revision — "OK — 520 files,
  38 verbs … both bundles present, no tests shipped, allowlist clean" (the 2.5.0-era
  warning about npm output-shape drift did not reproduce). NOTE: the repo's *tracked dist
  mirrors* at `81a9ad5` are NOT synced to the a2ui build output — a clean rebuild leaves
  5 dist files differing from HEAD (`dist/arc/contracts.d.ts`, `group.d.ts`, `index.js`,
  `rate-limit.d.ts`, `pi-extension/index.bundled.js`, all a2ui additions). The canonical
  artifact is the fresh clean-dist build, not the unsynced mirror.
- **Clean-dist chain (mandatory; see 2.5.0 note's stale-dist caveat):** `rm -rf dist` →
  `npm run build` (tsc) → `npm run build:extensions` (pi-extension + ext-synadia + arc)
  → `npm pack`. `node_modules` was already present from `bun install` at the pinned
  revision; no dependency changes were made.
- Tarball SHA-256: `82f2e66f184823db4c5af69b31cdb00baead77501887d808d2f859b6e01f9206`
  (1,249,937 B, post-rename; tarball name carries the `vizmaster.1` patch suffix). As packed by `npm pack` the manifest name is
  `vclaw-sdk` (version already `3.0.5`).
- **Manifest rename (vendored, documented):** `package/package.json` inside the archive
  was edited `name: "vclaw-sdk"` → `name: "@vclawhub/agent"` (version `3.0.5` unchanged)
  and the archive repacked, so VizApp's existing dependency alias
  (`file:vendor/vclawhub-agent-3.0.5.tgz` → `@vclawhub/agent`) and imports keep working.
  NO dist bytes were touched: every `dist/**` member was proven byte-identical between
  the original pack and the repacked archive (`cmp` over
  `dist/pi-extension/index.bundled.js`, `dist/ext-synadia/index.bundled.js`,
  `dist/arc/index.js`, `dist/arc/rate-limit.js`, `dist/arc/client.js`,
  `dist/vclaw/run.js`, `dist/arc/index.d.ts` — all SAME). Only `package/package.json`
  and the tarball container differ.
- The tarball digest is not portable (per the 1.5.0 note's settled rule): the pins row
  pins the BYTES committed here; it is never re-derived from a rebuild to "verify" a
  vendoring.
- Patched 2026-12-07 (`vizmaster.1`): receiver-bound host UI calls, background `signin`, HTML OAuth callback page. The vendor gate
  (`vendor-agent-pins.mjs`, `tests/release-vendor-agent.test.ts`) pins its digest/size
  and proves `dist/pi-extension/index.bundled.js` == the shipped
  `assets/extensions/vclaw-agent.js` by extraction.
- Supersedes the 2.5.0 archive (`33cdda2f…`, agent-sdk `0378869`), kept on disk with its
  note; the active pin (`artifacts.vclawhub-agent` + `packages."node_modules/@vclawhub/agent"`)
  now points at this row.
- 2026-12-06: `package.json` aligned to this row —
  `"@vclawhub/agent": "file:vendor/vclawhub-agent-3.0.5.tgz"` (was 2.5.0);
  `npm install --ignore-scripts` clean.

## Patched 2026-12-07 (vizmaster.1)

Source patches (agent-sdk, same source revision + reviewed diff):

- `src/extension/pi-adapter.ts` `toHostUI`: host UI methods invoked through the receiver.
- `src/pi-extension/features/vclaw-lifecycle.ts`: `/vclaw` notify receiver-bound; `signin --wait` detaches (turn returns, listener runs up to 10 min); desktop listener uses the 600 000 ms cap regardless of a short `--wait`.
- `src/pi-extension/features/a2a-commands.ts`: buddy `confirm` receiver-bound.
- `src/vclaw/verbs/signin.ts`: OAuth callback answers a minimal HTML page instead of bare text.

Rebuilt via the clean-dist chain (`npm run build` → `npm run build:extensions` → `npm pack`), manifest renamed, member copied rename-only. `dist/ext-synadia`, `dist/cli.js` and `dist/arc/index.js` are byte-identical to the 3.0.5 archive.

## Why this re-vendor: the `a2ui` room frame class

`81a9ad5` adds the ruled `a2ui` class to the ARC seam. In this build:

- `dist/arc/rate-limit.js` line 116: `a2ui: { tokensPerSecond: 0.2, burstMax: 3 }` — the
  dedicated 0.2 tokens/s · burst 3 send bucket (no longer the default bucket).
- `dist/arc/client.js` line 618: `cls === "msg" || cls === "action" || cls === "notice"
  || cls === "a2ui" ? roomSubject(room) : roomControlSubject(room)` — `a2ui` frames route
  on the room msg subject, not control.
- `dist/pi-extension/index.bundled.js`: same constants/routing in the injected bundle.
- The 2.5.0 pin lacked the class entirely: its type union had no `a2ui` (forcing the
  temporary cast in `electron/main/people/rooms-service.ts`) and unknown classes fell
  through to the control subject on the default bucket. That cast is removed with this
  pin.

## Pinned contents

| file | bytes | SHA-256 |
| `dist/pi-extension/index.bundled.js` → shipped as `assets/extensions/vclaw-agent.js` | 1,571,880 | `f3f97ddc31d2f72751d4855e142f0fac117e1b9d8efff76f0a70fb154dbd701a` — member == shipped (rename only, never rebuilt); v3.0.5 + vizmaster.1 receiver-bound UI, background signin, HTML callback |
| `dist/ext-synadia/index.bundled.js` | 364,336 | `18b74246350154dfa73d0a9075d1d3536a89c8dac4cae837b1b3f117c03ace23` — the local site-fabric sibling extension |
| `dist/cli.js` | 13,647 | `3a3f0174127a975a95518fdeb3d5161a565f1886465860322737f3ba48ef3d8b` — the CLI entry covered by the vendor-pin parser contract |
| `dist/arc/index.js` | 206,979 | `4896555bf8e6638a15d5c9c7e1dcebe12a96dace571776a78108b5f7fbb6018e` — the ARC client (destination PEP), a2ui routing included |
