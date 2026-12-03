/**
 * S5 composition — the only module that binds the rule store, the engine, the
 * publish pipeline, the local index and the room-line subscriber together.
 *
 * Fail-closed ladder:
 *   - `VIZMASTER_SCHEDULER` must be the literal `1` and a room sender must be
 *     injected; otherwise the service is `off` with an honest reason and no
 *     store, timer, watcher or index is opened.
 *   - A corrupt rule store or an unopenable index also yields `off` (nothing
 *     arms) rather than a half-live scheduler.
 *
 * The service is deterministic: no model is imported or invoked anywhere in
 * this path. `stop()` is the kill switch — it clears every engine timer and
 * closes the index; `onRoomLine()` is the subscriber feed shared with the room
 * loop through `open-ui.ts`.
 */

import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  SCHEDULER_FLAG,
  SCHEDULER_STATE,
  type RuleRunResult,
  type ScheduleRule,
  type SchedulerCaps,
  type SchedulerRuleView,
  type SchedulerSnapshot,
} from './contract'
import { startSchedulerEngine, type SchedulerEngine, type SchedulerRunMode } from './engine'
import { openKbIndex, type KbIndex } from './index'
import { canonicalJson, loadManifest, manifestDigest, publishRule } from './pipeline'
import type { SchedulerBackend } from './routes'
import { openRuleStore, RULE_ID_PATTERN, type RuleStore } from './rules'
import { createKbSubscriber, type KbSubscriberResult, type RoomLine } from './subscriber'

/** The rooms seam the publisher announces through (plain frame fields only). */
export type SchedulerSend = (
  room: string,
  frame: { class: 'notice'; text: string; tags?: Record<string, string> },
) => Promise<unknown>

export interface StartPeopleSchedulerOptions {
  /** Member profile root; rules, manifest, index and artifacts live under it. */
  homeDir: string
  /** Test seam; defaults to `process.env[VIZMASTER_SCHEDULER]`. */
  flag?: string
  /** The rooms service send; without it the scheduler is `off` (fail-closed). */
  send?: SchedulerSend
  /** Clock seam (epoch ms); defaults to the wall clock. */
  now?: () => number
  /** Contract caps override; the rule store and pipeline both consume it. */
  caps?: SchedulerCaps
  /** Directory watcher seam for `watch` rules; absent ⇒ no watcher arms. */
  watchFactory?: (dir: string, onChange: () => void) => () => void
}

/** The backend the API routes and the pane consume, plus lifecycle seams. */
export interface SchedulerService extends SchedulerBackend {
  /** Kill switch: clears every timer/watcher and closes the index. Idempotent. */
  stop(): Promise<void>
  /** Subscriber feed: a KB announcement from ANY joined room. */
  onRoomLine(line: RoomLine): Promise<KbSubscriberResult>
  /** The local index accessor; `undefined` while the service is `off`. */
  index(): KbIndex | undefined
  /** The engine accessor (tests assert timers are gone after `stop`). */
  engine(): SchedulerEngine | undefined
}

/** Same directory sanitising the pipeline uses for the artifact store. */
function safeRuleDir(ruleId: string): string {
  return ruleId.replace(/[^A-Za-z0-9._-]/g, '_')
}

function skipped(id: string, at: string, error: string): RuleRunResult {
  return { ruleId: id, at, status: 'skipped', changed: 0, published: 0, error }
}

/**
 * The fail-closed shell: every verb answers honestly, nothing was opened and
 * no timer exists. `degraded` carries the verbatim reason for the pane.
 */
function offService(reason: string, clock: () => number): SchedulerService {
  const snapshot = (): SchedulerSnapshot => ({
    state: 'off',
    paused: false,
    rules: [],
    index: { documents: 0 },
    degraded: reason,
  })
  return {
    snapshot,
    async run(id: string, _mode: SchedulerRunMode): Promise<RuleRunResult> {
      return skipped(id, new Date(clock()).toISOString(), reason)
    },
    pause: snapshot,
    resume: snapshot,
    async stop(): Promise<void> {
      // Nothing started.
    },
    async onRoomLine(): Promise<KbSubscriberResult> {
      return 'ignored'
    },
    index(): undefined {
      return undefined
    },
    engine(): undefined {
      return undefined
    },
  }
}

function cloneView(rule: ScheduleRule, lastRun: RuleRunResult | undefined): SchedulerRuleView {
  const view: SchedulerRuleView = { ...rule, globs: [...rule.globs], trigger: { ...rule.trigger } }
  if (lastRun !== undefined) view.lastRun = { ...lastRun }
  return view
}

/**
 * Reads the bytes an announcement points at. The publisher addresses individual
 * artifacts `<home>/kb/<ruleId>/<sha256><ext>` and announces the manifest digest;
 * a matching artifact wins, and otherwise the canonical manifest bytes are the
 * addressable bundle (the subscriber re-hashes whatever is returned, so a
 * mismatched digest is honestly reported as `failed`).
 */
async function readArtifact(homeDir: string, ref: string, sha256: string): Promise<Uint8Array | null> {
  if (!ref.startsWith('kb:')) return null
  const ruleId = ref.slice(3)
  if (!RULE_ID_PATTERN.test(ruleId) || ruleId === '.' || ruleId === '..') return null
  const digest = sha256.toLowerCase()
  const dir = join(homeDir, SCHEDULER_STATE.artifacts, safeRuleDir(ruleId))

  let names: string[] = []
  try {
    names = await readdir(dir)
  } catch {
    names = []
  }
  const artifact = names.find((name) => name === digest || name.startsWith(`${digest}.`))
  if (artifact !== undefined) {
    try {
      return await readFile(join(dir, artifact))
    } catch {
      return null
    }
  }

  try {
    const manifest = await loadManifest(homeDir)
    if (manifestDigest(manifest) !== digest) return null
    return new TextEncoder().encode(canonicalJson(manifest))
  } catch {
    return null
  }
}

/**
 * Opens the store + index, arms the engine and returns the live service.
 * Any open failure degrades to `off` without ever arming a timer.
 */
export async function startPeopleScheduler(
  options: StartPeopleSchedulerOptions,
): Promise<SchedulerService> {
  const clock = options.now ?? Date.now
  const flag = options.flag ?? process.env[SCHEDULER_FLAG]
  if (flag !== '1') return offService('scheduler flag is off', clock)
  const send = options.send
  if (send === undefined) return offService('no room sender for scheduled publishes', clock)

  let store: RuleStore
  try {
    store = openRuleStore({
      homeDir: options.homeDir,
      ...(options.caps === undefined ? {} : { caps: options.caps }),
    })
  } catch (error) {
    const reason = error instanceof Error && error.message.length > 0 ? error.message : 'scheduler failed'
    return offService(`scheduler rules unavailable: ${reason}`, clock)
  }

  let kbIndex: KbIndex
  try {
    kbIndex = await openKbIndex({ homeDir: options.homeDir })
  } catch (error) {
    const reason = error instanceof Error && error.message.length > 0 ? error.message : 'scheduler failed'
    return offService(`knowledge index unavailable: ${reason}`, clock)
  }

  const lastRun = new Map<string, RuleRunResult>()
  let documents = 0
  let lastIndexedAt: string | undefined
  try {
    documents = await kbIndex.documents()
    lastIndexedAt = await kbIndex.lastIndexedAt()
  } catch {
    documents = 0
    lastIndexedAt = undefined
  }

  const subscriber = createKbSubscriber({
    homeDir: options.homeDir,
    index: kbIndex,
    readArtifact: (ref, sha256) => readArtifact(options.homeDir, ref, sha256),
    now: () => new Date(clock()),
  })

  const runRule = async (rule: ScheduleRule, mode: SchedulerRunMode): Promise<RuleRunResult> => {
    const result = await publishRule({
      rule,
      mode,
      homeDir: options.homeDir,
      send,
      now: () => new Date(clock()),
      ...(options.caps === undefined ? {} : { caps: options.caps }),
    })
    lastRun.set(rule.id, result)
    return result
  }

  const engine = startSchedulerEngine({
    store,
    runRule,
    now: clock,
    ...(options.watchFactory === undefined ? {} : { watchFactory: options.watchFactory }),
  })

  let stopped = false

  const snapshot = (): SchedulerSnapshot => {
    const result: SchedulerSnapshot = {
      state: 'live',
      paused: engine.isPaused(),
      rules: store.list().map((rule) => cloneView(rule, lastRun.get(rule.id))),
      index: {
        documents,
        ...(lastIndexedAt === undefined ? {} : { lastIndexedAt }),
      },
    }
    return result
  }

  engine.start()

  return {
    snapshot,

    async run(id: string, mode: SchedulerRunMode): Promise<RuleRunResult> {
      if (stopped) return skipped(id, new Date(clock()).toISOString(), 'scheduler stopped')
      const result = await engine.runNow(id, mode)
      lastRun.set(id, result)
      return result
    },

    pause(): SchedulerSnapshot {
      engine.pauseAll()
      return snapshot()
    },

    resume(): SchedulerSnapshot {
      engine.resumeAll()
      return snapshot()
    },

    async stop(): Promise<void> {
      if (stopped) return
      stopped = true
      engine.stop()
      kbIndex.close()
    },

    async onRoomLine(line: RoomLine): Promise<KbSubscriberResult> {
      if (stopped) return 'ignored'
      const result = await subscriber.onRoomLine(line)
      if (result === 'indexed') {
        try {
          documents = await kbIndex.documents()
          lastIndexedAt = await kbIndex.lastIndexedAt()
        } catch {
          // The index is the source of truth; a stale count is never fatal.
        }
      }
      return result
    },

    index(): KbIndex {
      return kbIndex
    },

    engine(): SchedulerEngine {
      return engine
    },
  }
}
