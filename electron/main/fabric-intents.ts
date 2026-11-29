import { homedir } from 'node:os'
import { join } from 'node:path'
import type { FabricIntent, FabricIntentFailureCode, FabricIntentResult } from '../../src/types/fabric-intents'
import type { VclawRosterPeer } from '../../src/types/roster'
import { vclawSdkRootDirectory } from './vclaw-sdk-root'

/**
 * FabricIntentExecutor — the People surface's ONE intent executor, fail-closed.
 *
 * Dependency map against the vendored `@vclawhub/agent` 2.5.0 verb registry
 * (`assets/extensions/vclaw-agent.js`):
 *
 *   connect      → `follow <handle> --kind discover`                     LIVE
 *   accept       → `approve <edge_id>` (consent_edges, ARC v0.3.0)       TARGET
 *   request      → same approve/consent_edges path                       TARGET
 *   share-show   → NO peer-directed prompt-share verb exists             BLOCKED
 *                  (`share <file.md>` publishes a signed public KB
 *                  artifact; it is not a peer share, so this executor
 *                  never runs it for a share-show intent)
 *   revoke       → `revoke <edge_id>` (consent_edges)                    TARGET
 *
 * There is no `steer`/`pause` verb in the registry and none is invoked here.
 *
 * Handle-boundary exception (documented, deliberate): `follow` takes a HANDLE,
 * not a node_id. Ruling 3 keeps `nodeId` as the only intent key, so the gate
 * below requires a resolved `nodeId` BEFORE the display handle is read; the
 * handle exists only to satisfy the verb's argv contract. If a resolved row
 * carries no handle, the roster `key` is passed (never a guessed name).
 *
 * Fail-closed gates, in order, for EVERY intent:
 *   1. `peerId` must match a roster snapshot row → else `unknown_peer`.
 *   2. That row must carry a real `nodeId` (not `claimedOnly`, not empty) →
 *      else `unresolved_identity`. Nothing executes on a display/asserted key.
 *   3. Only then may a verb run. Accept/request/share never reach the runner
 *      today; they answer their typed "not built" code instead of inventing an
 *      edge id or silently publishing a KB artifact.
 */

export const ARC_TARGET_DETAIL = 'approve requires consent_edges (ARC v0.3.0 target)'
export const PEER_SHARE_DETAIL =
  'ARC has no peer-directed prompt-share verb; share publishes a signed .md KB artifact'
export const UNRESOLVED_IDENTITY_DETAIL =
  'peer identity is unresolved — waiting for the R10 node_id resolver'
export const UNKNOWN_PEER_DETAIL = 'peer is not in the current roster snapshot'
export const NO_SHOW_DETAIL = 'no show is attached to this share intent'
export const INVALID_INTENT_DETAIL = 'intent did not match the typed dispatch contract'

/** Subset of the roster service the executor needs (peer lookup only). */
export interface FabricIntentRoster {
  findPeer(peerId: string): VclawRosterPeer | undefined
}

export interface FabricIntentRunResult {
  state: string
  exit: number
  data?: Record<string, unknown>
  text: string
}

export type FabricIntentRunner = (argv: string[]) => Promise<FabricIntentRunResult>

export interface FabricIntentExecutorOptions {
  roster: FabricIntentRoster
  /** Injected in tests; defaults to the vendored CLI's in-process runner. */
  runner?: FabricIntentRunner
  /** Extra sink for the IPC fan-out (the class also exposes `onResult`). */
  sink?: (result: FabricIntentResult) => void
}

type VclawRunModule = {
  runVclaw(argv: string[]): Promise<{
    result: { state: string; data?: Record<string, unknown> }
    exit: number
    text: string
  }>
}

let defaultRunnerPromise: Promise<FabricIntentRunner> | null = null

/**
 * Pins the member-profile agent-sdk root around an in-process verb run, exactly
 * as the identity and roster flows do. The generic app keeps host env
 * passthrough untouched.
 */
async function withProfileSdkEnvironment<T>(run: () => Promise<T>): Promise<T> {
  const sdkRoot = vclawSdkRootDirectory()
  if (!sdkRoot) return run()
  const root = join(homedir(), sdkRoot)
  const previousHome = process.env.VCLAW_HOME
  const previousCredsDir = process.env.VCLAW_CREDS_DIR
  process.env.VCLAW_HOME = root
  process.env.VCLAW_CREDS_DIR = join(root, 'config')
  try {
    return await run()
  } finally {
    if (previousHome === undefined) delete process.env.VCLAW_HOME
    else process.env.VCLAW_HOME = previousHome
    if (previousCredsDir === undefined) delete process.env.VCLAW_CREDS_DIR
    else process.env.VCLAW_CREDS_DIR = previousCredsDir
  }
}

function loadDefaultRunner(): Promise<FabricIntentRunner> {
  defaultRunnerPromise ??= (async () => {
    // DYNAMIC IMPORT IS REQUIRED: the verbs module's URL only exists after the
    // package's exports map resolves at runtime (vendored inside app.asar).
    // Same measured rule as vclaw-identity / roster-service.
    const entryUrl = import.meta.resolve('@vclawhub/agent')
    const module = await import(new URL('./vclaw/run.js', entryUrl).href) as VclawRunModule
    return async (argv) => {
      const { result, exit, text } = await withProfileSdkEnvironment(() => module.runVclaw(argv))
      return { state: result.state, exit, data: result.data ?? {}, text }
    }
  })()
  return defaultRunnerPromise
}

function bounded(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}

function firstLine(text: string): string {
  return text.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? ''
}

/**
 * Strips path and credential noise from a diagnostic before it reaches the
 * renderer. Order matters: credentials first (their values may contain `/`),
 * then absolute paths, then long opaque tokens (nkeys, bearer fragments).
 */
export function redactIntentDiagnostic(text: string): string {
  let out = text
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1<redacted>')
  out = out.replace(/\b(nkey|token|secret|password|passwd|api[_-]?key)\b\s*[:=]\s*\S+/gi, '<redacted>')
  out = out.replace(/\/Users\/[^\s'"]+|\/home\/[^\s'"]+|\/private\/[^\s'"]+|\/var\/[^\s'"]+|\/tmp\/[^\s'"]+/g, '<path>')
  out = out.replace(/\/opt\/[^\s'"]+|\/Applications\/[^\s'"]+|\/Volumes\/[^\s'"]+/g, '<path>')
  out = out.replace(/[A-Za-z]:\\[^\s'"]+/g, '<path>')
  out = out.replace(/\b[A-Za-z0-9+/_-]{40,}\b/g, '<redacted>')
  return bounded(out.trim(), 300)
}

/** Validates the untrusted IPC payload; anything else is `invalid_intent`. */
export function parseFabricIntent(raw: unknown): FabricIntent | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const peerId = typeof record.peerId === 'string' ? record.peerId.trim() : ''
  if (peerId === '') return null
  if (record.kind === 'consent') {
    const action = record.action
    if (action !== 'connect' && action !== 'accept' && action !== 'request') return null
    return { kind: 'consent', peerId, action }
  }
  if (record.kind === 'share-show') {
    const showId = record.showId
    if (typeof showId !== 'string' && showId !== null) return null
    return { kind: 'share-show', peerId, showId: typeof showId === 'string' ? showId.trim() : null }
  }
  return null
}

function failure(
  intent: FabricIntent,
  code: FabricIntentFailureCode,
  detail: string,
  extra: Partial<Pick<FabricIntentResult, 'verb' | 'argv' | 'stdout' | 'stderr'>> = {},
): FabricIntentResult {
  return { intent, ok: false, code, detail, ...extra }
}

export class FabricIntentExecutor {
  private readonly roster: FabricIntentRoster
  private readonly runner: FabricIntentRunner | undefined
  private readonly sink: ((result: FabricIntentResult) => void) | undefined
  private readonly listeners = new Set<(result: FabricIntentResult) => void>()

  constructor(options: FabricIntentExecutorOptions) {
    this.roster = options.roster
    this.runner = options.runner
    this.sink = options.sink
  }

  /** Result fan-out; returns an unsubscribe. */
  onResult(listener: (result: FabricIntentResult) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * The one-way IPC entry point. Invalid payloads answer `invalid_intent`
   * synchronously through the same result fan-out; valid ones run and answer
   * when the executor settles. A dispatch never throws into the IPC layer.
   */
  dispatch(raw: unknown): void {
    const intent = parseFabricIntent(raw)
    if (intent === null) {
      this.emit({ ok: false, code: 'invalid_intent', detail: INVALID_INTENT_DETAIL })
      return
    }
    void this.execute(intent).catch(() => {
      this.emit(failure(intent, 'verb_failed', 'intent execution failed'))
    })
  }

  /** Runs one validated intent and emits exactly one result. */
  async execute(intent: FabricIntent): Promise<FabricIntentResult> {
    const result = await this.run(intent)
    this.emit(result)
    return result
  }

  private emit(result: FabricIntentResult): void {
    for (const listener of [...this.listeners]) listener(result)
    this.sink?.(result)
  }

  private async run(intent: FabricIntent): Promise<FabricIntentResult> {
    // Gate 1 — the peer must exist in the CURRENT roster snapshot.
    const peer = this.roster.findPeer(intent.peerId)
    if (peer === undefined) return failure(intent, 'unknown_peer', UNKNOWN_PEER_DETAIL)

    // Gate 2 — a real node_id. `claimedOnly`/bare keys never execute.
    const nodeId = peer.nodeId?.trim() ?? ''
    if (peer.claimedOnly || nodeId === '') {
      return failure(intent, 'unresolved_identity', UNRESOLVED_IDENTITY_DETAIL)
    }

    if (intent.kind === 'share-show') {
      const showId = intent.showId?.trim() ?? ''
      if (showId === '') return failure(intent, 'no_show', NO_SHOW_DETAIL)
      // Gate 3 — no verb exists; never fall through to a public KB `share`.
      return failure(intent, 'peer_share_not_built', PEER_SHARE_DETAIL)
    }

    if (intent.action !== 'connect') {
      // accept / request — consent_edges/approve is TARGET; never invent an edge id.
      return failure(intent, 'arc_target_not_built', ARC_TARGET_DETAIL)
    }

    return this.follow(peer, intent)
  }

  /** connect → `follow <handle> --kind discover`, exactly once. */
  private async follow(peer: VclawRosterPeer, intent: FabricIntent): Promise<FabricIntentResult> {
    // Handle-boundary exception: display-only handle feeds a handle-taking verb,
    // AFTER the node_id gate above passed. The roster key is the honest fallback.
    const handle = (peer.handle ?? '').trim() || peer.key.trim()
    if (handle === '') return failure(intent, 'unresolved_identity', UNRESOLVED_IDENTITY_DETAIL)
    const argv = ['follow', handle, '--kind', 'discover']

    let runner: FabricIntentRunner
    try {
      runner = this.runner ?? await loadDefaultRunner()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return failure(intent, 'verb_failed', redactIntentDiagnostic(message), { verb: 'follow', argv })
    }

    let run: FabricIntentRunResult
    try {
      run = await runner(argv)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return failure(intent, 'verb_failed', redactIntentDiagnostic(message), { verb: 'follow', argv })
    }

    if (run.exit !== 0) {
      const diagnostic = firstLine(run.text) || `follow exited ${run.exit}`
      return failure(intent, 'verb_failed', redactIntentDiagnostic(diagnostic), {
        verb: 'follow',
        argv,
        stderr: redactIntentDiagnostic(run.text),
      })
    }

    return {
      intent,
      ok: true,
      verb: 'follow',
      argv,
      stdout: bounded(run.text, 4_000),
      stderr: '',
    }
  }
}
