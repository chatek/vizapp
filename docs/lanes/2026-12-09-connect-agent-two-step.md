# Connect your agent becomes sign-in → claim — 2026-12-09

Date: 2026-12-09. Branch: `bump/vclaw-sdk-3.1.5`. Surface: the top-right
`Connect your agent` button, its main-process flow, and the preload contract.
SDK facts below are measured from the shipped member
`assets/extensions/vclaw-agent.js` (vclaw SDK `3.1.5`).

## Requirement

Operator ruling: the human authenticates against `https://auth.vclawhub.com/`
FIRST, in the vendor's own OIDC sign-in verb. Only after that succeeds does
the app onboard the current OMP agent and bounce the human to
`https://login.vclawhub.com/a/<hash>` to approve the agent claim. The previous
flow had no human step at all.

## What was there

`runConnectFlow` in `electron/main/vclaw-identity.ts` went straight to the
agent claim verbs, in this order:

```ts
const login = await runner(['login', '--wait', wait])
const link = claimUrlOf(login)
if (link) return { status: 'link', claimUrl: link, message: login.text }
if (login.data?.claim === 'approved') return { status: 'authenticated', message: login.text }
if (login.exit === 0) return { status: 'authenticated', message: login.text }
if (login.exit !== 4) return { status: 'error', message: login.text }
// verification guard ...
const signup = await runner(['signup', '--wait', wait])
```

No `signin` call, no pane navigation before the claim, and no way to report
the human authorization link to the renderer while the flow was still
running.

## SDK facts relied on

- `runVclaw(argv, onProgress?)` dispatches through `spec.run({args, flags,
  onProgress})`; `signin` prints its authorization URL only as progress lines.
- `signin --wait <ms>` defaults to `0` (prints the URL and returns without a
  listener). The cap is `SIGNIN_WAIT_CAP_MS = 10 * 60 * 1000`
  (`assets/extensions/vclaw-agent.js:34555`). With `--wait>0` the verb emits
  exactly three progress lines, in order (`:34699-34701`):
  `vclaw signin — open this link in a browser and sign in:`, the URL itself,
  and `listening on http://localhost:41720/callback (up to Ns)`.
- Every authorize URL carries a `code_challenge=` param; that identifies the
  line to open.
- `signin` outcomes: already signed in → exit 0, `data.human === 'signed-in'`;
  success → exit 0, `data.human === 'signed-in'`; timeout → exit 0,
  `data.human === 'pending'`; listener-bind failure → exit 3, `data.reason`;
  auth failures → exit 3/4 with `data.human === 'signed-out'` and
  `data.error` = the code (`invalid_state`, `invalid_grant`, …).
- Each `signin` run mints a fresh state/nonce: a previously printed URL dies.
  The loopback listener closes when the verb resolves or times out.
- `login --wait <ms>` needs no human session. No identity → exit 4 with
  `data.needsSignup === true`; approved → `data.claim === 'approved'`; pending
  → exit 0/degraded with `data.claimUrl`; fabric fault → exit 3.
- `signup --wait <s>` takes SECONDS, unlike the ms verbs. It prints the claim
  URL in `data.claimUrl`; `data.claimed === true` when approved inside the
  wait; exit 0 with a `data.claimUrl` even on a local-write failure.
- `CONNECT_WAIT_SECONDS = 90` still applies to `login` and `signup`.
  `CONNECT_SIGNIN_WAIT_MS = 600_000` is the sign-in window.

## New flow

1. `signin --wait 600000`. The main process watches `onProgress`; the
   `code_challenge=` URL becomes `{ step: 'auth', url }` and the renderer opens
   it in the pane immediately. A `data.human === 'pending'` timeout is a typed
   stop (`signin_timeout`); the claim verbs are not run.
2. Sign-in success → `login --wait 90`. A link in `data` becomes
   `{ step: 'claim', url }` and the renderer opens
   `https://login.vclawhub.com/a/<hash>`. `claim === 'approved'` or exit 0
   without a link becomes `{ step: 'authenticated' }`.
3. `login` exit 4 (no identity) → `signup --wait 90`; its `data.claimUrl`
   becomes the claim step, and `data.claimed === true` / exit 0 without a link
   becomes authenticated.
4. Any verb-level failure becomes `{ step: 'error', message }` and the matching
   `ConnectAgentOutcome.code`; the flow never silently retries past a timeout.

## Contracts

- `ConnectAgentStep` in `src/types/api.ts`:
  `{ step: 'auth'; url: string } | { step: 'claim'; url: string } |
  { step: 'authenticated' } | { step: 'error'; message: string }`.
  `ConnectAgentOutcome` keeps `status`, `claimUrl`, `message` and gains the
  optional typed `code`.
- `window.prime.vclawIdentity.onStep(callback)` subscribes to live steps and
  returns an unsubscribe function. Main pushes on `vclaw-identity:step`
  (main → renderer, trusted-renderer gated like `vclaw-inbox:changed`).
- Verification context: `connectFlowContextFromArgv` (the
  `--packaged-smoke` flag or `VIZMASTER_VERIFICATION` / `VCLAW_VERIFICATION`)
  SKIPS the sign-in wait and starts at `login`, so a smoke run can never block
  for 10 minutes. The signup refusal in that context is unchanged (a packaged
  smoke run never mints).

## Tests added

- `tests/backend/vclaw-identity.test.ts`: sign-in runs first and its progress
  URL is reported as the `auth` step; the sign-in argv is
  `['signin', '--wait', '600000']`; a `pending` timeout yields the typed
  timeout outcome without calling `login`; a verification context skips
  `signin` and calls `login` directly; the existing login → signup ordering
  and credentials guards still hold.
- `tests/backend/preload-contract.test.ts`: `vclawIdentity.onStep` maps to the
  `vclaw-identity:step` subscription and its returned function unsubscribes.

## Residual risks

- The sign-in window is 10 minutes. After it closes the listener is gone and
  the printed URL is dead; the operator must re-run `signin` for a fresh state.
- The callback listener binds IPv4 only (`127.0.0.1`), so a browser that
  resolves `localhost` to `::1` first can miss the redirect.
- A second concurrent `signin` replaces the pending state; the first URL is
  then refused (`invalid_state`).
