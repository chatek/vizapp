# VClaw inspector tab composer - packaged probes (2026-12-07)

Source: VizApp `d523cc85` (VClaw tab redesigned: full-height console with its own composer at the bottom; main OMP agent + composer stay on the left). Installed QA build 1.1.24 from this commit; `verify-package` passed (`Local QA mac/arm64 package pipeline passed`); bundled harness sha `83eac6bb...` (v19.2.1-vclaw.2).

## Automated probes (Playwright over CDP, isolated `--user-data-dir`, port 9724)
1. Tab strip: People, VizShows, VClaw, Files, Summary; `#inspector-tab-browser` absent.
2. Two distinct composers: `textarea[aria-label="Message OMP"]` (left) and `textarea[aria-label="VClaw command"]` inside the VClaw tab; send button aria-label `Send VClaw command`.
3. Project activation via `window.prime.projects.grantInferred('/Users/chance/.vizmaster/default','omp')`; reload; main composer enabled.
4. Typed bare `who` into the VClaw composer and clicked Send: dispatched `/vclaw who`; console row `/who failed` with the real error (`identity not ready — the claim is not approved yet ...`); VClaw draft cleared; main composer remained empty/untouched.
5. Restart persistence: relaunched the packaged app with the same user data; the VClaw log still contained the `/who` row (plus prior `/status`, `/signin`, `/doctor` rows from the project's existing sessions).
6. Quick verbs (Status/Who/Doctor/Sign in) remain; empty-state copy names the composer below.
