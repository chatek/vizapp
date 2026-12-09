# Connect your agent becomes sign-in → claim — 2026-12-09

Date: 2026-12-09. Branch: `bump/vclaw-sdk-3.1.5`. Final tip for this record:
`4747d0e8` (`cdc721d3` connect-flow fix + corrected QA driver); the semantics
below are in `cdc721d3`. Surface: the top-right `Connect your agent` button,
its main-process flow, and the preload contract. SDK facts below are measured
from the shipped member `assets/extensions/vclaw-agent.js` (vclaw SDK `3.1.5`).

## Requirement

Operator ruling: the human authenticates against `https://auth.vclawhub.com/`
FIRST, in the vendor's own OIDC sign-in verb. Only after that succeeds does
the app onboard the current OMP agent and bounce the human to
`https://login.vclawhub.com/a/<hash>` to approve the agent claim. The previous
flow had no human step at all.

## What was there (historical, superseded)

`runConnectFlow` in `electron/main/vclaw-identity.ts` originally went straight
to the agent claim verbs:

```ts
const login = await runner(['login', '--wait', wait])
const link = claimUrlOf(login)
if (link) return { status: 'link', claimUrl: link, message: login.text }
if (login.data?.claim === 'approved') return { status: 'authenticated', message: login.text }
if (login.exit === 0) return { status: 'authenticated', message: login.text }
if (login.exit !== 4) return { status: 'error', message: login.text }
const signup = await runner(['signup', '--wait', wait])
```

No `signin` call, no pane navigation before the claim, and no way to report
the human authorization link to the renderer while the flow was still
running. The first two-step revision fixed the order but used `login --wait 90`
before surfacing the link, so a pending claim's link arrived only after the
poll budget and the human sat on the IdP page. `cdc721d3` corrects that.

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
  line to open. The SDK prints it BEFORE it binds the listener.
- The callback port is `oidc.signin-port` from the SDK config, defaulting to
  `41720`; the bind is IPv4 (`127.0.0.1`) only.
- `signin` outcomes: already signed in → exit 0, `data.human === 'signed-in'`;
  success → exit 0, `data.human === 'signed-in'`; timeout → exit 0,
  `data.human === 'pending'`; listener-bind failure → exit 3, `data.reason`
  (`EADDRINUSE` / `address already in use`); auth failures → exit 3/4 with
  `data.human === 'signed-out'` and `data.error` (`invalid_state`,
  `invalid_grant`, …).
- Each `signin` run mints a fresh state/nonce and writes the pending state
  BEFORE binding. A second run on the same port would overwrite the winner's
  state; the app must refuse first.
- `login --wait <ms>` needs no human session. No identity → exit 4 with
  `data.needsSignup === true`; approved → `data.claim === 'approved'`; pending
  → exit 0/degraded with `data.claimUrl`; fabric fault → exit 3. `--wait 0`
  is the no-wait probe.
- `signup --wait <s>` takes SECONDS, unlike the ms verbs. It prints the claim
  URL in `data.claimUrl`; `data.claimed === true` when approved inside the
  wait; exit 0 with a `data.claimUrl` even on a local-write failure.
- Flow constants in `vclaw-identity.ts`: `CONNECT_SIGNIN_WAIT_MS = 600_000`,
  `CONNECT_LOGIN_WAIT_MS = 300_000`, `CONNECT_SIGNUP_WAIT_SECONDS = 0`,
  `DEFAULT_SIGNIN_PORT = 41720`.

## New flow (at cdc721d3)

Guards run before any verb:

1. `inspectCredentialsState()` — a credentials file that exists but fails
   shape validation is `credentials_invalid`; the flow never mints over it.
2. Verification context (`--packaged-smoke`, `VIZMASTER_VERIFICATION=1`,
   `VCLAW_VERIFICATION=1`) — human sign-in is skipped and signup is refused.
   There is NO escape hatch (`--allow-unapproved` is ignored with a notice).
3. Sign-in port preflight — a bind-and-release on
   `127.0.0.1:<oidc.signin-port>` (default 41720). A busy port is
   `signin_listener_busy` BEFORE `signin` runs, so the loser cannot overwrite
   the winner's pending OIDC state.

Then:

1. `signin --wait 600000`. `onProgress` extracts the `code_challenge=` URL.
   The app waits (bounded, ~3 s) for the loopback listener to accept a TCP
   connection, then emits `{ step: 'auth', url }`; the renderer opens it in the
   pane. `exit ≠ 0` suppresses the URL entirely: `EADDRINUSE` →
   `signin_listener_busy`, otherwise `signin_failed`; `data.human ≠ 'signed-in'`
   → `signin_timeout`.
2. `login --wait 0` probe. A link in `data` becomes `{ step: 'claim', url }`
   immediately — no blocking wait before the link. In a verification context
   the link is terminal. Otherwise `login --wait 300000` polls approval:
   `claim === 'approved'` → `{ step: 'authenticated' }`; a timeout/fault keeps
   the first valid link (the human may already have approved it; no re-issued
   URL is opened).
3. `login` probe approved → `authenticated`. Exit not 0/4 → `error` (fabric
   fault; re-running signup would hit the same wall). Exit 0 without
   `claim: approved` → `claim_unconfirmed` (pending/already-signed-up shapes
   are not proof of an identity).
4. `login` exit 4 (no identity) → `signup --wait 0`; its `data.claimUrl`
   becomes the claim step immediately and `login --wait 300000` polls approval.
   `data.claimed === true` → authenticated; a link wins even over a non-zero
   exit (approved-but-local-write-failed keeps the URL); a non-zero exit
   without a link → `error`; exit 0 with neither link nor approval →
   `signup_incomplete`.
5. Cancellation: `vclawIdentity.cancel()` aborts the UI wait via
   `AbortController`; the flow returns `code: 'cancelled'` and the renderer
   does not toast it. The in-process verb keeps running, so the profile env pin
   is held until it settles.

Any verb-level failure becomes `{ step: 'error', message }` and the matching
`ConnectAgentOutcome.code`; the flow never silently retries past a timeout.

## Contracts

- `ConnectAgentStep` in `src/types/api.ts`:
  `{ step: 'auth'; url: string } | { step: 'claim'; url: string } |
  { step: 'authenticated' } | { step: 'error'; message: string }`.
- `ConnectAgentOutcome`: `status` (`link` | `authenticated` | `error`),
  optional `claimUrl`, `message`, and an optional typed `code`:
  `credentials_invalid` | `signin_failed` | `signin_timeout` |
  `signin_listener_busy` | `signup_refused_in_verification` |
  `signup_incomplete` | `claim_unconfirmed` | `cancelled`.
- `window.prime.vclawIdentity.onStep(callback)` subscribes to live steps and
  returns an unsubscribe function. Main pushes on `vclaw-identity:step`
  (main → renderer, trusted-renderer gated like `vclaw-inbox:changed`).
- `window.prime.vclawIdentity.cancel()` is a fire-and-forget IPC send; the
  terminal `connect()` promise settles with `code: 'cancelled'`.
- The renderer opens a given URL at most once per attempt (a `Set` cleared on
  each connect click), because the `claim` step and the resolved `link`
  outcome carry the same bearer-bearing approval URL.
- Only one connect flow is in flight (`connectInFlight`); a second call while
  one runs returns the same promise, and the IPC handler aborts the previous
  controller before starting.

### Refresh and identity state

- `readVclawIdentityState()` treats a pending claim as NOT linked:
  credentials written by signup are not proof until approval, while an inbox
  spool (only an approved identity has one) outranks a stale/live pending flag.
- `broadcastIdentityStep` refreshes the inbox snapshot on `claim` and forces a
  fresh refresh on `authenticated`, then fans the step to every trusted
  renderer. The title toolbar's linked state reads that snapshot, so
  `Connect your agent` disappears without a restart once approval lands.

### Profile environment pin

- `pinProfileSdkEnvironment()` is refcounted over
  `VCLAW_HOME` / `VCLAW_CREDS_DIR`. Identity connect, roster polls and fabric
  intents all hold it; the env is restored only when the LAST holder releases,
  to the values captured before the FIRST acquire.
- A cancelled long `signin` keeps the pin until the in-process verb settles,
  so a later short verb cannot restore `~/.config/vclaw` underneath it and
  mint a second identity.

## Tests added (present in the tree; not run for this record)

- `tests/backend/vclaw-identity.test.ts`: sign-in runs first with
  `['signin', '--wait', '600000']`; the progress URL is reported as `auth`
  after listener confirmation; a `pending` timeout yields `signin_timeout`
  without calling `login`; a verification context skips sign-in and refuses
  signup; `login --wait 0` surfaces a pending claim's link before any poll;
  an unapproved exit 0 is `claim_unconfirmed`, not authenticated;
  signup mints with `--wait 0` and its link is immediate; cancel yields
  `cancelled`.
- `tests/backend/vclaw-profile-env.test.ts`: refcounted pin restores only
  after the last release; overlapping holders do not clobber each other.
- `tests/backend/inbox-spool.test.ts`: pending claim + no spool reports
  unlinked; a spool outranks the pending flag.
- `tests/backend/preload-contract.test.ts`: `vclawIdentity.onStep` maps to the
  `vclaw-identity:step` subscription and unsubscribes; `cancel` maps to
  `vclaw-identity:cancel`.
- `tests/frontend/vclaw-channel.test.ts` / `vclaw-panel.test.tsx`: sign-in
  normalization is `--wait 600000` and the quick action carries the same value.

## Residual risks

- The sign-in window is 10 minutes. After it closes the listener is gone and
  the printed URL is dead; the operator must re-run `signin` for a fresh state.
- The callback listener binds IPv4 only (`127.0.0.1`), so a browser that
  resolves `localhost` to `::1` first can miss the redirect.
- The SDK prints the authorize URL before binding; the ~3 s listener
  confirmation narrows that race, but a bind slower than the window falls back
  to emitting the URL, so a pathological slow bind can still open the pane
  before the port accepts.
- A second concurrent `signin` is refused by the preflight
  (`signin_listener_busy`) because it would replace the pending state; a
  foreign process holding the configured port blocks all sign-ins.
- Cancel releases the UI, not the verb. Until it settles it holds the profile
  pin, and an immediate retry can still see the old listener
  (`signin_listener_busy`).
- The approval poll is 300 s. If the human approves after it returns, the
  emitted claim link remains valid, but the UI does not auto-refresh; running
  `Connect your agent` again (or a status read) picks up the identity.
