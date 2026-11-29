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
