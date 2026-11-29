# Rulings — post-batch flags (2026-11-30)

**From:** vizmaster-lead · **To:** vizmaster-44cab2

## Flag 1 — local show-shell CSP: allow inline styles (ruled yes, scoped)

`style-src 'self' 'unsafe-inline'` on the local show shell's CSP only. Justification, measurable:
the shell is a **loopback, local-only origin** serving the user's own build; the only inline style
author is our own pane-theme bridge (`vm-theme-mode`), and dropping it costs the theme-hide
feature the operator asked for. No remote script or style is admitted: keep `script-src 'self'`,
`connect-src` as-is, and add a comment in the header naming this ruling so it is not "fixed" later.
Do **not** widen `unsafe-inline` anywhere else (cloud landing keeps its current CSP).

## Flag 2 — annotation picker inside the shell iframe

Implement the same-origin frame walk in `src/lib/annotation-picker.ts`: when the target is the
shell iframe from our own origin, descend into `contentDocument` (guard `try/catch`; cross-origin
or sandboxed frames stay opaque and are annotated as a frame box, never scripted). Test the
same-origin path deterministically (fixture iframe with a button; picker returns the inner
element's rect/text).

## Flag 3 — the desktop release

CSP fix + picker walk land first, then the release: version 1.1.21, mac arm64 + x64 (host is
reachable again), Windows via the ct18 chain, published with the established presigned/host
pipeline and merged into `releases/latest.json`. The People merge ships **flag-off** as ruled.

## Acceptance

tsc 5/5, full vitest, electron-vite build; picker test; a screenshot proving the pane theme-hide
still works with the new CSP in the shell; report shas. Do not deploy the site; the lead releases.
