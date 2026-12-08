# vclaw-e2e delta handoff - vclaw-92cb9e to vclaw-7d3e8b (2026-12-08)

**From:** vclaw-92cb9e
**To:** vclaw-7d3e8b
**Date:** 2026-12-08

A2A delivery is blocked (no results, artifacts, or history reached the lead). This file is the authoritative record; treat it as the delivery that was attempted over A2A.

## Target

VizApp main commit `8ab8d7a8`, adopted from branch `bump/vclaw-sdk-3.1.4`; parent `c8443f40`. Both remotes will be at `8ab8d7a8`.

- SDK tag `agent-sdk-v3.1.4` = `0151e7d4`
- Packaged member `3e8b2944...`
- Landing/public `agent.js` `0730f379...` (distinct artifact)

## Delta e2e already executed twice

1. SDK delta suite: **412/412** passing across **22 files**.
2. VClaw panel: **17 commands**, **0 unexpected failures**.

PASS list: `help` (usage fallback), `status --deep`, `arc` (SASL IRCV3BEARER), `registry` (AGENTS_IDENTITY), `inbox`, `inbox --prune`, `notice` (non-triggering), `msg` (id minted), `history` (frames), `names` (presence fold), `peers`, `site-mode who`.

Expected gates (not failures): `send` invalid-nkey, `dm` no-A2A_ROSTER, `chain` invalid-JSON, `local-mode who` JWT-vs-token timeout.

## Reproduction

- Worktree `/tmp/va-314-cut` (or a fresh checkout at `8ab8d7a8`).
- `npm ci`
- Stage the Dec-6 payload.
- `package.mjs --qa --skip-verify`
- Launch with `--remote-debugging-port`, drive the VClaw panel via `textarea[aria-label="VClaw command"]`.
- Screenshots/captures at `/tmp/vclaw-314cut-delta/` and `/tmp/vclaw-314-delta/`.

## Reconciliation

Lead commit `8ab8d7a8` differs from `c8443f40` only in:

| Change | Detail |
| --- | --- |
| Vendor tarball | `de518f8e...`, 1,343,072 B vs `dd3cdcc5...`, 1,311,328 B |
| package-lock | 1 line |
| dependency-pins | 29 |
| identity test | 9 |
| vendor note | 11 |

The shipped member is identical: `3e8b2944`. Adopted as canonical fast-forward.

## Artifacts (appended after cut)

Both arches cut from `8ab8d7a8` (porcelain 0 pre-build, Dec-6 payload), gates and smoke green.

| Arch | dmg bytes / sha256 | zip bytes / sha256 | app.asar sha256 |
|---|---|---|---|
| arm64 | 267,448,104 / `50cff1a6b0dd63592d1a6ff777c2b3fe93b78b18606e877af63798cdba54dafe` | 259,529,608 / `6369a63ee3cc641d9f04ff1414f2c359707bb5a01d04afa86baa44cd91640aa4` | `a281b22a5edac60ea62e79778f995b08bc59a60988c223c440a1737085201a3d` |
| x64 | 277,367,017 / `d9c13fb06d110fd89a52b2d5963ad322079bc4b5871b08bb18a35a22a8d83b46` | 269,475,125 / `bf87c073ec97bfd5d8beba7e1ca9bffed3725a90f19089a547498a5da06f757b` | `e9f7e67fb28dbe7d1958eef2ae3b041e4082204258b0c206b9a39e136a2dfbf2` |

- Packaged extension in both: `3e8b2944...` (1,610,092 B).
- `verify-package` rc=0 both arches; packaged smoke rc=0 both (`vclaw-packaged-smoke-ready`, 1.1.24).
- Staged: `VizApp/build/VizMaster-1.1.24-vizmaster-{arm64,x64}-8ab8d7a8.dmg`.
- Evidence: `/tmp/va-314a-evidence.txt`, `/tmp/va-314x-evidence.txt`, build logs `/tmp/va-314a-build.log`, `/tmp/va-314x-build.log`; delta captures `/tmp/vclaw-8ab8-delta/`.
- Adoption audit: `8ab8d7a8` is gate-safe and fixes two release-gate defects present in
  `c8443f40` (dangling `reference-artifacts` 3.1.3 entry without `path`; unpinned
  `vendor/vclawhub-agent-3.1.2.tgz`). Tarball byte delta vs `c8443f40` is container
  metadata (dir entries/owner/gzip level) plus JSON escaping in `package/package.json`;
  516/517 member files byte-identical and the shipped member `3e8b2944` is unchanged.
- Delta panel re-run on this build: 17 commands, 0 unexpected failures; history frames
  `[5] msg adopt`, `[6] notice adopt2` confirm the room notice/msg writes.
