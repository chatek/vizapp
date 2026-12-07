# vclawhub-agent 3.0.5

The `@vclawhub/agent` CLI + extension bundle (agent-sdk @ `84fdc03` — vizmaster.2; the
original 3.0.5 gift build was `81a9ad5` — "feat(arc): add the a2ui room frame class").
Vendored from the `npm pack` tarball built on this workstation
from the estate source tree at the pinned revision; main is the latest build channel for
this SDK (see the 2.5.0 note for the settled operator rulings on prepackage vs. installer
vs. JSR).

- Build tree state (vizmaster.1; vizmaster.2 is rebuilt at `84fdc03` — see below): agent-sdk checked out clean at `81a9ad5` in `src`, `scripts`, `bin`,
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
- Tarball SHA-256: `b2dc5619bcf0988a4c5fbcba67afc8d61533529b70f1b553bfa11bbe64967ec3`
  (1,252,905 B, post-rename; tarball name carries the `vizmaster.2` patch suffix; the
  superseded vizmaster.1 build was `82f2e66f…`, 1,249,937 B). As packed by `npm pack`
  the manifest name is `vclaw-sdk` (version already `3.0.5`).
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

## Pinned contents (vizmaster.2)

| file | bytes | SHA-256 |
| `dist/pi-extension/index.bundled.js` → shipped as `assets/extensions/vclaw-agent.js` | 1,577,475 | `ed6c0bb40c158e66dda3487cc97d679ad00d2025cfdc602cc018a7a9631395d1` — member == shipped (rename only, never rebuilt); v3.0.5 + vizmaster.2 /vclaw output as a durable transcript row |
| `dist/ext-synadia/index.bundled.js` | 366,165 | `9fd26393eec142d093e12974262a99125efa21cab0e6c636f7e099b4231f8131` — the local site-fabric sibling extension (rebuilt at agent-sdk 84fdc03: session nonce + local kill control) |
| `dist/cli.js` | 13,647 | `3a3f0174127a975a95518fdeb3d5161a565f1886465860322737f3ba48ef3d8b` — the CLI entry covered by the vendor-pin parser contract |
| `dist/arc/index.js` | 206,979 | `4896555bf8e6638a15d5c9c7e1dcebe12a96dace571776a78108b5f7fbb6018e` — the ARC client (destination PEP), a2ui routing included |

## Patched 2026-12-07 (vizmaster.2)

Source change (agent-sdk, same 3.0.5 version):

- `src/extension/types.ts`, `src/extension/pi-adapter.ts`, `src/extension/host.ts`:
  the seam exposes the host's `pi.sendMessage` as `HostSurface.sendMessage` /
  `FeatureApi.sendMessage` (durable custom row, `triggerTurn` never implied).
  Absent on hosts that cannot persist custom rows — the feature degrades to the
  existing notify-only path.
- `src/pi-extension/features/vclaw-lifecycle.ts`: after the final `/vclaw` text
  is computed, `finish()` appends a `vclaw_cmd` `custom_message` with
  `display: true` and `excludeFromContext: true`, text bounded to 64 KiB on a
  UTF-8 char boundary, and `{ verb, ok }` in `details` (the exit code never
  enters the visible text). The existing `ui.notify` call is unchanged, so the
  transient toast still appears.

Build/provenance:

- Source tree: agent-sdk `84fdc03` plus the uncommitted vizmaster.1 patches and
  the change above; clean-dist chain `rm -rf dist` → `npm run build` →
  `npm run build:extensions` → `npm pack` (520 files).
- Tarball SHA-256: `b2dc5619bcf0988a4c5fbcba67afc8d61533529b70f1b553bfa11bbe64967ec3`
  (1,252,905 B, post-rename). The manifest inside the archive reads
  `@vclawhub/agent` at version `3.0.5`; `package/package.json` is the only
  member changed by the rename.
- The `ext-synadia` bundle is rebuilt at `84fdc03`, so it now includes that
  revision's local-A2A session-nonce/kill-control changes in addition to the
  vizmaster.1 patch set. `dist/cli.js` and `dist/arc/index.js` are
  byte-identical to the vizmaster.1 archive.
- `dist/pi-extension/index.bundled.js` is copied rename-only into
  `assets/extensions/vclaw-agent.js`; the vendor gate pins both digests and
  extracts the archive member to prove they are the same bytes.
