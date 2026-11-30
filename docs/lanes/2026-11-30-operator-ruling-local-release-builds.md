# Operator ruling — VizApp macOS release builds move to the workstation (2026-11-30)

**Ruled by the operator, in response to the measured 1.1.22 release timeline.**

From this ruling, **macOS release builds for VizApp are cut on the workstation**
(the VizMaster checkout machine, Apple M2 Pro) and **`mac-m4-zhou` is retired as the VizApp
build host.**

## Why (measured, 1.1.22)

| stage | arm64 | x64 | cause |
| --- | --- | --- | --- |
| transfer (37 MB source tar, workstation → host) | 393 s | 1 384 s | DERP-only relay |
| build (actual compile + electron-builder on the host) | 66 s | 69 s | **not the problem** |
| collect (257 MB dmg pull, host → workstation) | **6 755 s (~113 min)** | failed (truncated pull) | same relay |

Compute parity is measured: both machines are 10-core/16 GB Apple Silicon (M2 Pro vs M4), and
this workstation already runs the full gate suite locally in ~40 s (216 files / 2 500+ tests).
The relay link, not compute, consumed >90 % of the release wall time.

## What does NOT change

- **Windows** builds stay on the ct18 KVM guest (`BUILD_WIN.md`); VM off after each use.
- **Provenance gates all stay**, and are now the load-bearing part of the flow:
  1. build from a **clean tracked tree** at the **pushed pin commit** (`build-info.mjs` refuses
     dirty; the release id is the parent-repo commit that pins VizApp);
  2. `package.mjs` post-build verifier (`verify-package` / `verify-cross-platform-package`) —
     including `assertPackagedExtensionContent` (the agent-sdk bundle digest);
  3. publish via `scripts/release/publish-feed.mjs` (feeds composed from the verified artefacts,
     both mac arches) and the release index (sha256 per artefact), digest-checked by download;
  4. unsigned/QA status is stated in the manifest, as before.

## How (measured commands, this workstation)

```bash
# worktree at the pushed pin (never build from the dirty shared checkout)
git worktree add --detach /tmp/vmbuild <pinned-commit>
cd /tmp/vmbuild && git submodule update --init VizApp vendors/oh-my-pi
ln -sfn <main>/node_modules node_modules && ln -sfn <main>/product/app/node_modules product/app/node_modules
ln -sfn <main>/.env.d .env.d
rsync -a <main>/vendors/oh-my-pi/releases/ vendors/oh-my-pi/releases/
VCLAW_SRC=./VizApp node scripts/build-info.mjs --out release/out
npm run bundle:vcclaw && npm run integrate:vcclaw -- --vclaw ./VizApp

# per arch (M2 Pro: electron-builder dmg+zip ≈ 1–2 min)
VCLAW_SRC=./VizApp node scripts/release/package.mjs --qa --platform mac --arch arm64
VCLAW_SRC=./VizApp node scripts/release/package.mjs --qa --platform mac --arch x64
# → release/mac/<arch>/VizMaster-<ver>-vizmaster-<arch>.{dmg,zip} + blockmaps + latest-mac.yml
```

Then publish exactly as the 1.1.21/1.1.22 releases did: presigned/R2 upload of the five files
per arch, `verify` by download+hash, index + `BUILD.json` + `SHA256SUMS`, feeds via
`scripts/release/publish-feed.mjs`, exporter swap, live card check.

## Environment constraints on this workstation (measured 2026-11-30)

- node 24 via nvm (`PATH=$HOME/.nvm/versions/node/v24.19.0/bin:$PATH`); `ELECTRON_MIRROR`
  npmmirror for the electron fetch.
- **28 GiB free disk (94 % full)** — build inside a throwaway worktree and delete it after
  publish; do not run `npm ci` in the shared checkout for a release build.
- The machine also hosts live lanes (dev servers, registry): the builder bursts are short, but
  do not schedule concurrent heavy jobs.

`BUILD_LOCAL.md`'s QA framing remains for ad-hoc smoke builds that don't meet the release
conditions above; this ruling supersedes it **for VizApp macOS releases only**.
