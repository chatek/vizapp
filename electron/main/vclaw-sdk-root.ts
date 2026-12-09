import { join } from 'node:path'

/**
 * Home-relative root for agent-sdk state (spool, credentials, pears, identity).
 * The generic app (id 'vclaw') keeps agent-sdk's legacy split layout —
 * ~/.vclaw for the spool, ~/.config/vclaw for credentials — byte-for-byte;
 * a member product roots ALL of it under ~/.<profile-id> instead, and the
 * child gets that root via VCLAW_HOME (explicit per-family env vars and CLI
 * flags still win inside agent-sdk).
 */
export function vclawSdkRootDirName(profileId: string): string | null {
  return profileId === 'vclaw' ? null : `.${profileId}`
}

let sdkRootDir: string | null = vclawSdkRootDirName('vclaw')

/**
 * Pins the agent-sdk root from the active product profile. Called once at
 * startup, right after the profile loads and before any spool/credential
 * path is resolved or any harness child is spawned.
 */
export function setVclawSdkRootDirectory(profileId: string): void {
  sdkRootDir = vclawSdkRootDirName(profileId)
}

/** The pinned agent-sdk root, relative to the user's home; null = legacy layout. */
export function vclawSdkRootDirectory(): string | null {
  return sdkRootDir
}

/** Directory holding the durable inbox spool for the active profile. */
export function inboxSpoolDirectory(home: string): string {
  return sdkRootDir ? join(home, sdkRootDir, 'inbox') : join(home, '.vclaw', 'inbox')
}

/** Canonical agent-sdk config directory for the active profile. */
export function vclawConfigDirectory(home: string): string {
  return sdkRootDir ? join(home, sdkRootDir, 'config') : join(home, '.config', 'vclaw')
}

/** Path of the agent-sdk credentials file for the active profile. */
export function vclawCredentialsPath(home: string): string {
  return join(vclawConfigDirectory(home), 'credentials.json')
}

/** Path of the agent-sdk `config.json` (holds `oidc.signin-port`). */
export function vclawConfigPath(home: string): string {
  return join(vclawConfigDirectory(home), 'config.json')
}

/**
 * The pending-claim flag the SDK writes when an identity is minted but not yet
 * approved. It sits beside credentials, NOT in the inbox spool directory, which
 * is why the spool watcher never sees approval state change.
 */
export function vclawPendingFlagPath(home: string): string {
  return join(vclawConfigDirectory(home), '.pending')
}

/**
 * Path of the human OIDC session store (`human.json`) for the active profile —
 * the bundle resolves it as `vclawConfigDir()/human.json`
 * (vclaw-agent.js:30246-30253), where `vclawConfigDir` is `VCLAW_CREDS_DIR`
 * ?? `<sdkRoot>/config` ?? `~/.config/vclaw`. The profile root is already
 * pinned here, so callers pass `homedir()` and get the same path the verbs see.
 */
export function vclawHumanStorePath(home: string): string {
  return join(vclawConfigDirectory(home), 'human.json')
}
