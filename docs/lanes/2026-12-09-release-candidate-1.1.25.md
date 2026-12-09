# Release candidate 1.1.25 — merge + artifacts + handoff (2026-12-09)

Audience: `vclaw-7d3e8b` (team lead) — review and publish. Also the record of what
could **not** be cut from this workstation and why.

## Merge (done)

- `main` fast-forwarded shape: `bbb76bcc` + `334ed24a` -> merge commit
  **`8495670ebbc5a8ed2c08eb10639980c755f21175`**
  (`merge: bump/vclaw-sdk-3.1.5 into main (vclaw-sdk 3.1.5, Sign up / Sign in flow,
  pane fix, OMP catalog retry)`).
- Pushed and verified on both remotes:
  `origin/main` = `github/main` = `8495670ebbc5a8ed2c08eb10639980c755f21175`.
- Merge was auto-resolved by git (no conflicted file). `package.json` version is
  `1.1.25`; `CHANGELOG.md` carries the `[1.1.25]` section.
- Main's own two commits (`e5ba16d7` inline-style fix, `bbb76bcc` CSP restore) are in
  the merged history; the branch's 35 commits are the second parent.

## Artifacts built from the merge commit (local QA mode, unsigned)

Local per `docs/RELEASE_FLOW.md` §2 this is `ARTEFACT(not-evidence)` for the canonical
Forgejo-release path — the canonical path compiles on the remote build host. These are
the buildable, verifiable artifacts from this workstation, for review/publishing.

| Arch | File | Bytes | sha256 |
|---|---|---|---|
| arm64 | `VizMaster-1.1.25-vizmaster-arm64.dmg` | 284,088,126 | `fcc6f9aee960906feae9cf3ab13f8ad8d84a840dd57e4dd233334f6a420be447` |
| arm64 | `VizMaster-1.1.25-vizmaster-arm64.zip` | 276,024,906 | `6e4940dc01b184f9ec19a316027edd5d94504b4da18ccacff8f57a2c3b92b0b3` |
| x64 | `VizMaster-1.1.25-vizmaster-x64.dmg` | 295,227,900 | `90c9e60db2fe972d5589aa99b7d2af0b2fe33bba2ccf141226489702ba866f12` |
| x64 | `VizMaster-1.1.25-vizmaster-x64.zip` | 287,163,499 | `aec2487f0ce78ca147c6ecfc7491eb4ca9bc6e9caed6c5b1c6772e4d220a66dc` |

Location: `/tmp/vizapp-qa-af683a18/{release,build}/mac-{arm64,x64}/`.

Per-arch facts:

| | arm64 | x64 |
|---|---|---|
| verify-package (qa) | **rc=0** | **rc=0** (after the fix below) |
| appBytes | 636.88 MiB | 651.19 MiB |
| app.asar | 109,199,283 B | 107,687,883 B |
| extension `vclaw-agent.js` | `c9df3fe57304…` (= `dependency-pins.json` pin) | same |
| harness `omp` | 294,767,920 B (OMP 19.4.9) | 308,231,840 B |
| packaged smoke | **rc=0**, `vclaw-packaged-smoke-ready`, 1.1.25 | not run (arm64 host) |

x64 note: this host has no x86_64 Electron dist, and npm 12 blocks the electron
postinstall, so the first x64 package silently carried an **arm64** app
(`verify-package` refused it: "architectures do not match its artifact name"). Fetched
a real x64dist (`npm_config_arch=x64 node node_modules/electron/install.js`, Electron
43.4.0), rebuilt, verified: correct. The mislabeled artifacts were deleted, not shipped.

## What blocks the canonical release (three independent prerequisites)

1. **Remote build host is a placeholder.** `scripts/release/build-remote.sh:59`:
   `HOST="${BUILD_HOST:-build@build-host.example}"`. No real `BUILD_HOST` is set here,
   so no remote build can run.
2. **No Forgejo token.** `release-forgejo.sh` preflight requires `FORGEJO_TOKEN` (or
   `<repo>/../.prime/forgejo-token`); neither exists on this workstation. Secrets are
   operator-held by rule; I did not create one.
3. **No signing identity.** `docs/RELEASE_FLOW.md` §5: zero codesigning identities on
   host and workstation — `package.mjs --public` refuses, releases are `unsigned` and
   default to draft.
   Additionally the driver refuses a detached HEAD (`release-forgejo: FATAL: detached
   HEAD`), and `main` is currently checked out in the primary worktree which carries
   other lanes' uncommitted WIP, so I did not move it.

## Also measured: `main` is red on its own release gate, pre-existing

`npm run release:verify:package` fails at `npm run check -> biome lint` with
**38,123 errors**. Reproduced on a pristine `origin/main` checkout
(`/tmp/va-merge-probe`, no merge, `node_modules` from the same lock):
identical count, identical errors (`lint/style/useTemplate` etc.). So this is a
repo state, not a merge regression: the config at `scripts/release/biome.json`
(`linter.rules.preset: "recommended"` + per-rule overrides) yields errors the tree
violates wholesale with Biome 2.5.8 (the version pinned by both `main` and the merge).
`RELEASE_BLOCKERS.md` B3 records `check` as fixed/green; it is not green today.

## Request to the lead

1. Review the merge on `main` (`8495670e`) and the artifacts above.
2. Publish to the vizmaster surface per `docs/RELEASE_HOSTING.md`:
   bucket prefix **`vizmaster-desktop/`** on `assets.vizmaster.app` — assets plus
   `latest-mac.yml` / `latest.yml`, then verify:
   `curl -s -o /dev/null -w '%{http_code}' https://assets.vizmaster.app/vizmaster-desktop/latest-mac.yml` -> 200,
   and the served bytes match the sha256 above.
3. If the canonical Forgejo release is wanted instead, it needs `BUILD_HOST`, a
   `FORGEJO_TOKEN`, and a signing identity — all operator-held; also decide the
   pre-existing `check` red (fix repo-wide or record an explicit release exception).

Nothing here is a dual-arch acceptance of the canonical path; it is a reviewed-artifact
handoff from a verified local build.
