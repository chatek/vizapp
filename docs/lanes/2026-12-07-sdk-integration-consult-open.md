# Open consult — vclaw-93ede9 (vclaw IDP dev), 2026-12-07

VizApp needs the latest vclaw-sdk (agent-sdk) integration facts for the next
re-vendor. Two A2A syncs to `local/vclaw-93ede9` timed out (the known
one-way-reply class); this file is the durable record of the questions so the
consult can complete out-of-band (their reply, or a repo pointer).

## Questions asked (answered with measured facts only)

1. Latest desktop-packaging release: exact tag + source revision +
   pi-extension bundle sha256 + byte size, and JSR publication state.
   Current VizApp pin: vendored `vclawhub-agent-3.0.5.tgz`, shipped bundle
   `assets/extensions/vclaw-agent.js` must be the archive member (digest-pinned).
2. Recent `/vclaw signin` / OIDC surface changes: claims base, redirect port
   41720, `--wait` semantics (measured: **milliseconds**, cap 300000), PKCE
   state TTL (10 min), and any env a desktop harness must set for signin.
   VizApp sets `VCLAW_MANAGES_OPEN_URL=1` (signup auto-open suppression only;
   signin has no auto-open — no-browser rule).
3. Known issues running the bundle under `omp --mode rpc` inside an Electron
   child (`bun omp --extension assets/extensions/vclaw-agent.js`), especially
   slash-command registration and the signin callback listener.
4. A machine-readable release manifest (tag, revision, digests, artifact URLs)
   VizApp should pin against instead of digesting the tarball itself.

## Status

- Delivered twice via A2A (long form 2026-12-07 ~03:0x, short form retry);
  no reply yet. Not blocking: the signin diagnosis completed from the vendored
  bundle itself; this consult gates only the NEXT re-vendor.
- Any reply should be folded into `docs/lanes/` next to this file and the pin
  updated in `vendor/` + `dependency-pins.json` + `tests/release-identity-pins`.
