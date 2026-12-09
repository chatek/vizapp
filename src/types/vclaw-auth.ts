/**
 * The vendored vclaw SDK's identity verbs, defined ONCE.
 *
 * Two surfaces issue them and must never drift apart:
 * - the top-right toolbar button (main process, `electron/main/vclaw-identity.ts`);
 * - the `/vclaw` panel composer (renderer, `src/lib/vclaw-channel.ts`).
 *
 * Units are part of the SDK contract, not a style choice: `signin` and `login`
 * read `--wait` in MILLISECONDS, `signup` reads it in SECONDS. A value of `600`
 * on `signin` means six tenths of a second, which is why the number lives here
 * instead of at each call site.
 */
export const VCLAW_IDENTITY = {
  /** `signin` listener window; the SDK caps it at 600000 ms. */
  signinWaitMs: 600_000,
  /** `login` claim-approval poll budget. */
  loginWaitMs: 300_000,
  /** `signup` mints and returns immediately; approval is polled by `login`. */
  signupWaitSeconds: 0,
} as const

/** `['signin', '--wait', '<ms>']` — argv form, for `runVclaw`. */
export function signinArgv(waitMs: number = VCLAW_IDENTITY.signinWaitMs): string[] {
  return ['signin', '--wait', String(waitMs)]
}

/** `['login', '--wait', '<ms>']` — argv form, for `runVclaw`. */
export function loginArgv(waitMs: number = VCLAW_IDENTITY.loginWaitMs): string[] {
  return ['login', '--wait', String(waitMs)]
}

/** `['signup', '--wait', '<seconds>']` — argv form; SECONDS, not milliseconds. */
export function signupArgv(waitSeconds: number = VCLAW_IDENTITY.signupWaitSeconds): string[] {
  return ['signup', '--wait', String(waitSeconds)]
}

/** `--wait <ms>` — the listener flag a typed `signin` is missing. */
export function signinWaitFlag(waitMs: number = VCLAW_IDENTITY.signinWaitMs): string {
  return `--wait ${waitMs}`
}

/** `/vclaw signin --wait <ms>` — the composer line for the same verb. */
export function signinCommandLine(waitMs: number = VCLAW_IDENTITY.signinWaitMs): string {
  return `/vclaw ${signinArgv(waitMs).join(' ')}`
}
