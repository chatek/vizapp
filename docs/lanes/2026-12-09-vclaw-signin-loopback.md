# VClaw panel sign-in loopback — 2026-12-09

Date: 2026-12-09. Branch: `bump/vclaw-sdk-3.1.5`. Surface: the VClaw
inspector tab (`#inspector-panel-vclaw`) on a packaged, isolated-profile build.

## Symptom

Operator clicks the panel's `Sign in` quick action, reads an authorization
link in the newest output row, approves at the IdP, and lands on a dead
localhost redirect. Reported shape, verbatim:

```
https://auth.vclawhub.com/oauth2/authorize?...
-> approve at the IdP
-> http://localhost:41720/callback?code=...&state=...
-> This site can't be reached
-> localhost refused to connect
```

The authorization URL is printed and the `state` is recorded, so the flow
looks like it started; only the redirect back fails.

## Evidence

Build under test: `/Users/chance/Applications/VizMaster.app`, version
`1.1.24`, shipped `extensions/vclaw-agent.js` sha256
`3e8b2944881e3fce5fabbc084547973431e042bad016048dcf83819ac3c5e956`,
1,610,092 B, vclaw SDK `3.1.4`.

Panel quick action before the fix (no `--wait`):

```
{ label: 'Sign in', command: '/vclaw signin' }
```

Panel quick action after the fix, in `src/components/inspector/VclawPanel.tsx`:

```
{ label: 'Sign in', command: '/vclaw signin --wait 600' }
```

SDK behavior, read from the shipped bundle:

- `signinVerb` computes `waitMs = Math.min(Math.max(Number(ctx.flags.wait ?? 0)
  || 0, 0), SIGNIN_WAIT_CAP_MS)` — the default is `0`.
- The `node:http` callback listener (`srv.listen(port, "127.0.0.1")`) is
  constructed only when `waitMs > 0`; the `waitMs === 0` branch prints the
  authorization URL and returns.
- The extension rewrites a `--wait` signin into a background run with
  `--wait=600000` and caps at 600000 ms (`SIGNIN_WAIT_CAP_MS = 10 * 60 * 1000`).
- `beginHumanSignIn()` writes `pending` (state, nonce, PKCE verifier) to the
  human store (`human.json` under the vclaw config dir) before the
  `waitMs === 0` return, so the redirect URL is issued even with no listener.

Live measurement on the QA build, isolated profile:

- `/vclaw signin --wait 300` in the panel bound `127.0.0.1:41720`. `lsof -nP
  -iTCP:41720 -sTCP:LISTEN` showed a single `omp` runtime process on that
  address (PID not retained in this record).
- The listener survived more than 90 s of an idle turn.
- `GET /wrong` returned 404 on both `http://127.0.0.1:41720` and
  `http://localhost:41720` — the port was live.
- `http://[::1]:41720` refused: the bind is IPv4-only.

Current pin on this branch: `scripts/release/dependency-pins.json`
`artifacts.vclawhub-agent.shipped.sha256` =
`c9df3fe573044e61673fd1b4d8c830def00a28e0ec99f888bf9c16736018b3c0`,
1,610,412 B, SDK `3.1.5`. The same file read in this tree shows
`ctx.flags.wait ?? 0` and `SIGNIN_WAIT_CAP_MS = 10 * 60 * 1000`, so the
mechanism is unchanged by the `3.1.4` -> `3.1.5` bump.

## Cause

`/vclaw signin` without `--wait` is a print-only verb: the SDK issues an
authorization URL whose `redirect_uri` is
`http://localhost:<signin-port>/callback` (`41720` by default), writes the
pending state, and exits. No process is listening on `41720`, so the browser's
redirect after IdP approval is refused at the TCP layer. The panel's quick
action dispatched exactly that argument-less command, so every sign-in from
the quick action produced a dead link.

## Fix

- `src/components/inspector/VclawPanel.tsx`: the `Sign in` quick action is
  `{ label: 'Sign in', command: '/vclaw signin --wait 600' }`.
- `src/lib/vclaw-channel.ts` (`normalizeVclawCommand`): append `--wait 600` to
  any `/vclaw signin` that lacks `--wait`; leave `--wait` / `--wait=N`
  invocations and every other verb untouched, so hand-typed sign-in in the
  panel composer also gets a listening window.
- The vendored extension was not edited. Its shipped bytes are pinned at
  `scripts/release/dependency-pins.json` `artifacts.vclawhub-agent.shipped.sha256`
  and must stay byte-identical to the archive member
  `package/dist/pi-extension/index.bundled.js` (the vendor gate proves it);
  patching a vendored archive member would also fork upstream `signin`
  semantics. The call site owns the argument, so the call site carries the
  fix.

## Residual risk

- IPv4-only bind: `srv.listen(port, "127.0.0.1")` leaves `[::1]:41720`
  refused, so a browser that resolves `localhost` to IPv6 first can still miss
  the callback.
- The listener lives only as long as the background run that started it. It
  survives idle turns (measured >90 s), but a project/cwd change or a panel
  unmount ends that run and the port with it — [INFERENCE] from the listener's
  ownership by the run process, not measured in this lane.
- The window is bounded: after `--wait 600` (cap 600000 ms) the listener
  closes and the printed URL is dead again. An operator who waits out the
  window must re-run sign-in.
- A second `signin --wait` while one listener holds `41720` fails at bind; the
  bundle reports `could not bind the callback listener`.
- Upstream recommendation: agent-sdk should make the listening window the
  default for `signin` (or keep a listener alive for the printed URL's
  pending-session TTL), so no client can emit a link that is dead on arrival.
- No PASS/FAIL counts are claimed. This was a defect investigation, not a verb
  sweep.
