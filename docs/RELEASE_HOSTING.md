# Where builds and the updater feed live

Two destinations, and they are different things:

| what | where | who writes it |
|---|---|---|
| **release assets** (the thing a person downloads) | this repository's release page | the maintainer, from a verified build |
| **updater feed** | `https://assets.vclawhub.com/vclaw-desktop/latest.yml` (and `latest-mac.yml`, `latest-linux.yml`) | the maintainer, after a verified release — pass the electron-builder output directory explicitly (`release/mac/arm64`); the upload script's default `dist` predates `build.directories.output=release` |

Only artefacts from a verified release build are upload candidates — see
[BUILD.md](BUILD.md). A local QA build prints `ARTEFACT(not-evidence)` and must never be
published here.

`package.json` → `build.publish` is the **generic** provider pointing at that base. That is
what electron-builder bakes into `app-update.yml` inside the app, so **new builds check that
feed**.

## The part that surprises people: `generic` does not upload

electron-builder's `generic` provider has **no uploader**. It writes the feed (`latest*.yml`) and the app's
`app-update.yml`, and then stops. Hosting is the caller's job, which is why the upload script exists. If you
run `electron-builder --publish always` and see nothing on the feed host, this is why — not a broken credential.

## Migration, and what it means for existing installs

- Installs **already shipped** with an older `app-update.yml` keep reading their previous
  feed until they take one build produced after the repoint; that old feed is frozen, not
  maintained by this flow.
- New builds read `https://assets.vclawhub.com/vclaw-desktop/latest.yml`, so a build that is
  attached to a release but not uploaded to the feed reaches nobody's updater.

## Two rules from measurement

1. **Artefact names already carry the version** (`${productName}-${version}-${arch}.${ext}`), so a new build never
   overwrites an old one. Keep it that way — the domain serves `cache-control: max-age=14400`.
2. **`latest*.yml` is reused by design** — it is the feed pointer. electron-updater requests it with a `?noCache=`
   query for exactly this reason, so anything in front of the host must pass query strings through unchanged.

## Verify after publishing

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://assets.vclawhub.com/vclaw-desktop/latest.yml   # 200
curl -s https://assets.vclawhub.com/vclaw-desktop/latest.yml | head -5                            # has this version
```

## Correction 2026-11-30 — the updater feed was never served (measured)

Probes against the host baked into every shipped app (`app-update.yml` → `build.publish.url`):

| URL | result |
| --- | --- |
| `https://assets.vclawhub.com/vclaw-desktop/latest.yml` | **404** (landing SPA HTML) |
| `…/latest-mac.yml` | **404** |
| `…/latest-linux.yml` | **404** |

So **no install had ever been offered an update** — 1.1.19/1.1.20/1.1.21 all polled a dead
feed. Two independent defects fed this:

1. `scripts/publish-r2.sh` (the sanctioned feed uploader) sources `<superproject>/.env`, which does
   **not exist** on the VizMaster checkout; and this checkout's R2 token is bucket-scoped to
   `vizmaster`, so `vclawhub-assets` answers `AccessDenied`. The feed step could never have run here.
2. `electron-builder` writes `latest-mac.yml` **per arch**; the second mac build overwrites the
   first, so even a published feed would have stranded one architecture (arm64 install offered an
   x64 zip).

Fix in this change:

- `build.publish.url` is now `https://assets.vizmaster.app/vclaw-desktop/` (our bucket, same key
  layout). A build produced after this change bakes the new URL.
- `scripts/release/publish-feed.mjs` publishes both feeds from the **verified artefacts**: it
  copies the zips/exe from `releases/` into `vclaw-desktop/`, streams the public URL to compute
  `sha512` (base64) + size, and writes `latest-mac.yml` (both arch zips) and `latest.yml` (exe)
  via `scripts/release/feed.mjs` — which is unit-tested against the per-arch-overwrite regression.
  The publisher proves both feed URLs with a `?noCache=` request, exactly as electron-updater does.

Migration for **already-installed** apps (they keep reading the legacy host until they take one
build produced after the repoint): the operator, holding the vclawhub credentials, publishes the
same feed + artefacts to `vclawhub-assets/vclaw-desktop/` — i.e. run
`vclaw-desktop/scripts/publish-r2.sh` (or the equivalent copy+put) against a dist dir containing
`VizMaster-<ver>-vizmaster-{arm64,x64}.zip`, the win exe, and the two composed feed files. Only
the credential holder can do this step; nothing in the agent-side flow may mint or copy that
secret.

### Prefix split (lead ruling, 2026-11-30)

`vclaw-desktop/` on that bucket is the **VClaw product's** prefix; VizApp publishing there would
overwrite the other product's `latest.yml`/`latest-mac.yml` (mutual clobber — a live bug in the
first version of this fix). VizApp's feed prefix is therefore **`vizmaster-desktop/`**:

```
https://assets.vizmaster.app/vizmaster-desktop/latest-mac.yml
https://assets.vizmaster.app/vizmaster-desktop/latest.yml
```

`build.publish.url` and `scripts/release/publish-feed.mjs` default to it. The `vclaw-desktop/`
objects this repo briefly created there are removed; the VClaw product keeps its own prefix on
its own host.

### Pin anchoring (lead ruling, 2026-11-30)

The SDK version **label is not an anchor**: agent-sdk tag `76ab9abb` ships *different bytes* and
also self-reports `2.5.0`. Every pin, note and release record therefore cites
**`agent-sdk@0378869`** plus digests. `scripts/build-info.mjs` now emits into `BUILD.json`:

```jsonc
"agentSdk": { "anchor": "agent-sdk@0378869", "revision": "0378869",
              "tarball": {"sha256","size"}, "shipped": {"path","sha256","size"} },
"omp": { "release": "v18.16.0", "darwin-arm64": {"sha256": "…"}, "darwin-x64": {"sha256": "…"} }
```

so a release names the SDK bytes it injected and the harness it expects to load into. SDK↔harness
compatibility is **unverified** (SDK docs target OMP 19.2.1; VizApp bundles 18.16.0) — the `omp`
block makes that gap visible and testable, it does not close it.

### Known agent-sdk defects to pin around (lead, 2026-11-30)

- **G17** — reconnect re-register: a reconnecting SDK process can re-register a peer.
- **G10** — kill leak: terminated agent processes can leak until reconnect.
- **JSR-tarball gaps** — the published JSR tarball is not byte-identical to the accepted build
  surface; do not substitute it for the vendored archive.
- **JSR latest is not a freshness oracle** — `latest` lags; the pin is revision + digest, never
  "latest".

The lead will cut `agent-sdk-v2.5.1` at `0378869` and publish it to JSR as the registry anchor;
no re-vendor is needed for that (same bytes).
