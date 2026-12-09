import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { VclawInboxMessage, VclawInboxSnapshot, VclawInboxState } from '../../src/types/api'
import { describeInboxState, INBOX_STATE_LABEL } from '../../src/lib/inbox-state'
import { inboxSpoolDirectory, vclawConfigDirectory, vclawCredentialsPath, vclawPendingFlagPath } from './vclaw-sdk-root'

export type { VclawInboxMessage, VclawInboxSnapshot, VclawInboxState }
export { describeInboxState, INBOX_STATE_LABEL }

/**
 * vclaw inbox spool — the read side of agent-sdk's durable spool.
 *
 * Contract frozen at pin bf1e237f (bundle 407c8722):
 *   ~/.vclaw/inbox/<tenant>__<self8>.jsonl   mode 0600, append-only, one JSON record per line
 *   record = the inbox `data.messages[]` entry; `kind` first; `seq` monotonic PER FILE
 *
 * THREE STATE LABELS AND NOTHING FINER — 'complete' does not exist in this vocabulary,
 * because the fabric grants agents no durable consumer: with the session closed the
 * spool is what was captured, not what was sent.
 *
 * `from`/`fromName` are ASSERTED by the sender (A2A publish is tenant-wide), never
 * verified. The pane keeps labelling them as a claim.
 */
const SELF_LENGTH = 8

/** First 8 characters of the own nkey — the only discriminator in the spool filename. */
export function selfPrefix(nkey: string): string {
  return nkey.trim().slice(0, SELF_LENGTH)
}

/** Where the winning identity nkey was found. */
export type IdentitySource = 'member' | 'vclaw-legacy'

/**
 * Reads the nkey out of the agent-sdk credentials file without trusting anything
 * else in the file. READ-ONLY, forever: the legacy fallback below only ever reads —
 * there is no write, migrate, or copy path in this module (operator ruling
 * 2026-11-30). Returns null when neither file is usable.
 *
 * Precedence: member `<sdkRoot>/config/credentials.json` wins; the legacy generic
 * `~/.config/vclaw/credentials.json` is the fallback (same resolver convention as
 * vclaw-sdk-root when no member root is pinned — never a second path scheme).
 * If both exist with DIFFERENT keys, member wins and one warning names the two
 * FILE PATHS (never the key values).
 */
export function readOwnNkey(
  readFile: (path: string) => string,
  home: string,
  warn: (message: string) => void = console.warn,
): { nkey: string; identitySource: IdentitySource } | null {
  const memberPath = vclawCredentialsPath(home)
  const member = readNkeyAt(readFile, memberPath)
  // Under the generic profile the legacy path IS the member path; don't read it twice.
  const legacyPath = join(home, '.config', 'vclaw', 'credentials.json')
  const legacy = legacyPath === memberPath ? null : readNkeyAt(readFile, legacyPath)
  if (member !== null && legacy !== null && legacy !== member) {
    warn(
      `Vclaw inbox identity: ${memberPath} and ${legacyPath} carry different public keys; using the member file.`,
    )
  }
  if (member !== null) return { nkey: member, identitySource: 'member' }
  if (legacy !== null) return { nkey: legacy, identitySource: 'vclaw-legacy' }
  return null
}

/**
 * `nkey` is the SDK-store writer's field; `public_key` is what the vendored
 * @vclawhub/agent CLI writes (measured 2026-11-19: keys are agent_nkey,
 * created_at, name, public_key, seed, steward — status prints public_key as
 * THE identity nkey). Missing the fallback made every CLI-onboarded host
 * read as no-identity on the desktop.
 */
function readNkeyAt(readFile: (path: string) => string, path: string): string | null {
  try {
    const parsed = JSON.parse(readFile(path)) as Record<string, unknown>
    const candidate = parsed.nkey ?? parsed.nKey ?? parsed.NKey ?? parsed.public_key
    return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null
  } catch {
    return null
  }
}

/**
 * True while the SDK's pending-claim flag names THIS identity. `beginSignup`
 * persists the seed and the flag BEFORE the human approves, so credentials
 * alone are not evidence of a usable identity: an unlinked shell must keep the
 * connect affordance until the approval poll clears the flag.
 *
 * The flag is identity-keyed (`signup.js` writes the public key; `status` is
 * conservative for an empty/unreadable flag). A flag naming a DIFFERENT key is
 * stale and does not describe this identity.
 */
export function hasPendingClaim(
  readFile: (path: string) => string,
  listDirectory: (path: string) => string[],
  home: string,
  nkey: string,
): boolean {
  let entries: string[]
  try {
    entries = listDirectory(vclawConfigDirectory(home))
  } catch {
    return false
  }
  if (!entries.includes('.pending')) return false
  try {
    const body = readFile(vclawPendingFlagPath(home)).trim()
    return body.length === 0 || body === nkey
  } catch {
    return true
  }
}

/**
 * Finds this identity's spool by SCANNING THE DIRECTORY rather than composing the name:
 * the filename carries a tenant token we would otherwise have to decode from a JWT, and
 * a directory scan is rename-tolerant by construction. Multiple matches are a defect
 * elsewhere; the newest wins deterministically so the pane never flaps.
 * Generic profile: ~/.vclaw/inbox; member: <root>/inbox.
 */
export function findSpoolPath(listDirectory: (path: string) => string[], home: string, self8: string): string | null {
  const directory = inboxSpoolDirectory(home)
  let entries: string[]
  try {
    entries = listDirectory(directory)
  } catch {
    return null
  }
  const matches = entries
    .filter((name) => name.endsWith(`__${self8}.jsonl`))
    .sort()
  if (matches.length === 0) return null
  return join(directory, matches[matches.length - 1])
}

/** Parses the spool; malformed lines are skipped, never fatal (the file is append-only). */
export function parseSpool(text: string): VclawInboxMessage[] {
  const messages: VclawInboxMessage[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (typeof parsed !== 'object' || parsed === null) continue
    const record = parsed as Record<string, unknown>
    if (typeof record.seq !== 'number' || !Number.isFinite(record.seq)) continue
    if (typeof record.kind !== 'string') continue
    messages.push(record as unknown as VclawInboxMessage)
  }
  return messages.sort((a, b) => a.seq - b.seq)
}

/**
 * Merge a fresh read over what the pane has already shown.
 *
 * The spool may be REPLACED by rename (a --prune rewrite, an editor save, a copy). A
 * replaced file can carry fewer or no rows for seqs we already rendered; dropping them
 * would be a lost row, so the merge is a union keyed by `seq`, and `lastSeq` only ever
 * advances. That is what makes row 3 ("re-tail from the last seq, not a lost row") true.
 */
export function mergeSpool(previous: readonly VclawInboxMessage[], next: readonly VclawInboxMessage[]): VclawInboxMessage[] {
  const bySeq = new Map<number, VclawInboxMessage>()
  for (const record of previous) bySeq.set(record.seq, record)
  for (const record of next) bySeq.set(record.seq, record)
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

export function lastSeqOf(messages: readonly VclawInboxMessage[]): number {
  return messages.reduce((max, message) => (message.seq > max ? message.seq : max), 0)
}

/**
 * The whole state vocabulary, in one place: no identity ⇒ unavailable; identity but no
 * open harness session ⇒ cached (the spool may have gaps); session open ⇒ live.
 * There is deliberately no fourth value and no 'complete'.
 */
export function classifyState(hasIdentity: boolean, sessionOpen: boolean): VclawInboxState {
  if (!hasIdentity) return 'unavailable'
  return sessionOpen ? 'live' : 'cached'
}

export function unreadCount(messages: readonly VclawInboxMessage[]): number {
  return messages.filter((message) => message.read !== true).length
}

/** Snapshot builder shared by the service and its tests, so both speak one shape. */
export function buildSnapshot(input: {
  hasIdentity: boolean
  identitySource: IdentitySource | null
  sessionOpen: boolean
  spoolPath: string
  messages: readonly VclawInboxMessage[]
  now: () => Date
  warning?: string
}): VclawInboxSnapshot {
  const messages = [...input.messages]
  return {
    state: classifyState(input.hasIdentity, input.sessionOpen),
    identitySource: input.hasIdentity ? input.identitySource : null,
    spoolPath: input.spoolPath,
    messages,
    lastSeq: lastSeqOf(messages),
    unread: unreadCount(messages),
    sessionOpen: input.sessionOpen,
    observedAt: input.now().toISOString(),
    ...(input.warning ? { warning: input.warning } : {}),
  }
}

/**
 * A spool readable by anyone else is a leak, not a style nit: DM bodies sit in it.
 * The pane keeps reading (the data is the user's) but must SAY the mode is wrong —
 * silent absorption would hide the leak behind a working-looking view.
 */
export function spoolModeWarning(mode: number): string | undefined {
  const permissions = mode & 0o777
  if (permissions === 0o600) return undefined
  return `Spool permissions are ${permissions.toString(8).padStart(3, '0')} — expected 600. Messages in it may be readable by other users on this machine.`
}

/** Directory listing helper for the service (kept here so tests can stub it). */
export function listInboxDirectory(directory: string): string[] {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}
