# Sign-up/Sign-in affordance + one argv source for the identity verbs (2026-12-09)

Date: 2026-12-09. Branch: `bump/vclaw-sdk-3.1.5`, on top of `ddf1abbe`
(`feat(ui): disable redundant Connect your agent button`).

## Decision

The top-right affordance was named for the wrong actor and had been compiled out
(`CONNECT_AGENT_BUTTON_ENABLED = false`). Operator ruling 2026-12-09: name it for the
human action - `Sign up / Sign in` - and have it issue the SAME `/vclaw` commands the
inspector tab's composer issues.

Is that novel? The renaming is the necessary part; "issues the same commands" is only
true when both surfaces read the verbs from ONE place. They did not: the main flow held
literal argv arrays (`['signin','--wait',String(ms)]`) while the renderer held its own
constant, and that drift already shipped once - a `--wait 600` (six tenths of a second
on `signin`, which counts milliseconds) reached the tree alongside a `--wait 600000`
cap. So the change is: one shared contract, two call sites, and a label that names the
human.

The alternative - make the button a thin alias that types into the panel composer -
is not implementable today: the panel's channel runtime is spawned per project cwd and
disables itself with `Open a project to use the VClaw channel.` (`useVclawChannel`,
`DISABLED_REASON`). Onboarding must work before any project is open, so the identity
verbs stay executable from the main process.

## Changes

- NEW `src/types/vclaw-auth.ts` - `VCLAW_IDENTITY` (signin 600000 ms, login 300000 ms,
  signup 0 s) plus `signinArgv`, `loginArgv`, `signupArgv`, `signinWaitFlag`,
  `signinCommandLine`. Units are in the doc comment because `signin`/`login` take
  milliseconds and `signup` takes seconds.
- `electron/main/vclaw-identity.ts` - the three literal argv arrays are gone; every call
  site uses the builders. `CONNECT_SIGNIN_WAIT_MS` / `CONNECT_LOGIN_WAIT_MS` /
  `CONNECT_SIGNUP_WAIT_SECONDS` now derive from `VCLAW_IDENTITY` with the same values.
  Flow order, step names and outcome codes unchanged; the login no-wait probe is
  `loginArgv(0)`, preserving `['login','--wait','0']`.
- `src/lib/vclaw-channel.ts` - `withSigninListener` appends `signinWaitFlag()`, so a typed
  `signin` still becomes `/vclaw signin --wait 600000`.
- `src/components/SignInButton.tsx` (`ConnectAgentButton.tsx` deleted),
  `TitleToolbar.tsx` (kill switch removed, button renders whenever `identityLinked === false`),
  `src/lib/i18n.tsx` (keys renamed to `identity.signin*`, en + zh):
  visible text `Sign up / Sign in`, busy `Signing in…`, cancel `Cancel sign-in`,
  aria-label `Sign up or sign in to VClaw, then approve this agent in the pane that opens`.
- `scripts/qa/vclaw-drive.mjs` - row 3 locates the button by the new accessible name.
- Comments in `electron/main/ipc.ts`, `src/types/api.ts`, `src/App.tsx`,
  `src/lib/connect-agent.ts` now say `Sign up / Sign in`.

## Defect found while verifying (pre-existing, not from this change)

The step reached the renderer but the pane stayed on
`https://vizmaster.app/?embed=vizapp`. `BrowserPanel`'s `navigate()` did
`webviewRef.current?.loadURL(url)` and the request effect then called
`onNavigationRequestHandled` unconditionally - a null ref dropped the URL silently
while marking it delivered. The `inspector-<generation>` key remount makes that race
reachable.

Fix in `src/components/inspector/BrowserPanel.tsx`: a stable `attachWebview` ref
callback sets `viewReady`; the delivery effect requires `domReady && viewReady`, and
only marks a request handled after `navigate()` reports the load was issued (identity
of the request object, not its id, because App ids restart after each handled
request). No timers.

Also found: QA row 3 passed on the IPC step alone (`waitForConnectUrl` returned as soon
as `step?.url` existed), so a pane that never navigated was recorded PASS in the
`eacdc859` arm64 acceptance. Row 3 now requires the authorize URL as a CDP
page/webview target (`requireTarget: true`) and fails naming the missing pane target;
probe 4 keeps IPC-only acceptance only when no pane target exists.

## Measured evidence

Static (this tree, after the last edit):

- `tsc --noEmit` for `tsconfig.node.json`, `tsconfig.web.json`, `tsconfig.tests.json` - all rc=0.
- `vitest run` over `browser-panel-annotations`, `browser-panel-slot`,
  `browser-panel-theme-owner`, `vclaw-auth-contract`, `vclaw-channel`, `vclaw-panel`,
  `connect-agent`, `vclaw-identity`, `preload-contract` - **9 files, 241 tests, all pass**.
- `biome lint` over the changed union - 3 warnings, all pre-existing
  `useOptionalChain` suggestions in `vclaw-channel.ts` (2) and `vclaw-drive.mjs` (1).

Live (unpackaged dev build, isolated `HOME` + `--user-data-dir`, fresh profile):

- Toolbar renders exactly one button: text `Sign up / Sign in`, aria-label as above;
  `getByRole('button', { name: /Connect your agent/ })` count **0**.
- Busy state: `["Signing in…", "Cancel sign-in"]`.
- One click: step `{ step: 'auth', url: 'https://auth.vclawhub.com/oauth2/authorize?...' }`
  and a `127.0.0.1:41720` listener owned by the Electron main pid.
- Pane after the fix: CDP target `type=webview`,
  `url=https://auth.vclawhub.com/oauth2/authorize?...` (the DOM `src` attribute stays the
  initial home value; `loadURL` does not rewrite it - assert on the target, not the attribute).

## Known limitation (measured, unchanged by this work)

Cancel does not free `41720`: the aborted sign-in verb keeps its listener until its
window ends, so an immediate retry is refused with a typed error
`Sign up / Sign in — the sign-in callback port is already in use by another sign-in
(possibly one that was cancelled and is still closing)`. The same error appears once
after killing an app instance whose socket is still closing; the next attempt succeeds.
The `App.tsx` comment "the renderer stops waiting and can retry immediately" is
therefore wrong in practice - retry can be refused for the remainder of the window.

## Not covered here

- Packaged artifact: needs a re-cut from this commit; the arm64 acceptance of record
  pins `eacdc859`, which predates all of this.
- Rows 4/5 (IdP approval + claim) stay operator-only; no credentials entered or approved.
- x64 remains HELD on the Rosetta dispatch budget recorded in
  `2026-12-09-connect-agent-handoff-qa-build.md`; row 3's new target requirement makes
  the x64 re-run stricter, not looser.
