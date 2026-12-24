/**
 * Build → registry draft sync.
 *
 * The desktop's registry cache (`dataset.ts`) stores one link per VizShow
 * build. This service decides which local builds are eligible (a finished
 * BUILD.json carrying a render intent), POSTs the consent-free draft body to
 * the loopback vizshare broker, and records the registry id on success.
 *
 * The broker (not this module) owns the OIDC token and the registry base URL:
 * `POST /v1/draft` accepts the file-delivered agent capability, maps the body
 * by `buildId`, and forwards it to `PUT /api/vizshows/by-build/:buildId`.
 *
 * Failure policy, deliberately narrow:
 *   - 401/403 means the desktop has no usable session — report `auth_required`
 *     and leave no retry behind (the human signs in and syncs again).
 *   - every other failure is queued as an `upsert` outbox op so a later sync
 *     can retry without losing the draft body; `syncAll` never throws.
 */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  enqueue,
  linksDirectory,
  opId,
  readLink,
  registryRoot as defaultRegistryRoot,
  writeLink,
  type LinkRecord,
} from './dataset'
import { isRecord } from './validation'
import type {
  RegistryState,
  VizshowBuildIntent,
  VizshowRenderKind,
} from '../../src/types/api'

export type VizShareFetch = (input: string, init?: RequestInit) => Promise<Response>

export type RegistryParam = string | number | boolean

const KINDS = ['elucim', 'vectorplay', 'three'] as const
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const REQUEST_TIMEOUT_MS = 30_000

export interface RegistrySyncOptions {
  /** `~/.vizmaster/vizshow/<buildId>/BUILD.json` root. */
  vizshowRoot?: string
  /** The local link/outbox directory; defaults to dataset's member profile. */
  registryRoot?: string
  /** Loopback broker origin, e.g. `http://127.0.0.1:49152`. */
  brokerUrl: string
  /** The vizshare agent capability file written by the broker at startup. */
  capPath: string
  /** In-memory main-process capability for `POST /v1/local/submit` (never on disk). */
  localCap?: string
  /** Injectable for tests; defaults to the process `fetch`. */
  fetchImpl?: VizShareFetch
}

export type RegistrySyncStatus = 'synced' | 'skipped' | 'pending' | 'auth_required'

/** Outcome of one local submission, with the refreshed registry state. */
export interface RegistryLocalSubmitOutcome {
  status: 'ok' | 'auth_required' | 'error'
  result?: { id: string; state: 'submitted'; revision: number; status: string }
  error?: string
  state?: RegistryState
}

/** One build's outcome from `syncAll`; the IPC layer aggregates these. */
export interface RegistrySyncItem {
  buildId: string
  status: RegistrySyncStatus
  error?: string
  link?: LinkRecord
}

/** An eligible build plus the intent and local link the sync needs. */
export interface RegistryEligibleBuild {
  buildId: string
  intent: VizshowBuildIntent
  prompt: string
  link?: LinkRecord
}

/** `~/.vizmaster`, the layout root the payload and the desktop share. */
export function defaultVizshowRoot(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const home = env.VIZMASTER_HOME?.trim() || join(homedir(), '.vizmaster')
  return env.VIZMASTER_VIZSHOW_DIR?.trim() || join(home, 'vizshow')
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

function readParams(value: unknown): Record<string, RegistryParam> | null {
  if (!isRecord(value)) return null
  const params: Record<string, RegistryParam> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0 || key.length > 64) continue
    if (typeof entry === 'string' || typeof entry === 'boolean') {
      params[key] = entry
      continue
    }
    if (typeof entry === 'number' && Number.isFinite(entry)) params[key] = entry
  }
  return params
}

export function readIntent(value: unknown): VizshowBuildIntent | null {
  if (!isRecord(value)) return null
  const tutorialId = typeof value.tutorialId === 'string' ? value.tutorialId.trim() : ''
  if (tutorialId.length === 0 || tutorialId.length > 64) return null
  const kind = typeof value.kind === 'string' ? value.kind.trim() : ''
  if (!(KINDS as readonly string[]).includes(kind)) return null
  const params = readParams(value.params)
  if (params === null) return null
  const intent: VizshowBuildIntent = {
    tutorialId,
    kind: kind as VizshowRenderKind,
    params,
  }
  const frame = value.frame
  if (typeof frame === 'number' && Number.isSafeInteger(frame) && frame >= 0) intent.frame = frame
  return intent
}

/** Deterministic hash of the render params, independent of key insertion order. */
export function hashParams(params: Record<string, RegistryParam>): string {
  const sorted: Record<string, RegistryParam> = {}
  for (const key of Object.keys(params).sort()) sorted[key] = params[key]!
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
}

/** The broker enforces 8–80 characters; short prompts fall back to the build id. */
export function deriveTitle(prompt: string, buildId: string): string {
  const trimmed = prompt.trim()
  const candidate = trimmed.length >= 8 ? trimmed : `VizShow ${buildId}`
  const bounded = candidate.slice(0, 80).trimEnd()
  return bounded.length >= 8 ? bounded : `VizShow ${buildId}`.slice(0, 80)
}

/** The broker enforces 40–280 characters; a short prompt gets a descriptive fallback. */
export function deriveBlurb(prompt: string): string {
  const trimmed = prompt.trim()
  if (trimmed.length >= 40) return trimmed.slice(0, 280).trimEnd()
  const fallback = `Built in the VizMaster desktop workspace. Prompt: ${trimmed}`.trimEnd()
  return fallback.length > 280 ? `${fallback.slice(0, 277)}...` : fallback
}

/**
 * The broker writes a JSON capability file (`{version,pid,port,cap}`), while a
 * deployment/test may hand us a plain capability string. Accept both: the
 * header must carry the capability itself, never the JSON envelope.
 */
function readCapability(path: string): string {
  const raw = readFileSync(path, 'utf8').trim()
  if (raw.length === 0) throw new Error(`The vizshare capability at ${path} is empty`)
  if (!raw.startsWith('{')) return raw
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && typeof parsed.cap === 'string' && parsed.cap.length > 0) return parsed.cap
  } catch {
    // Fall through to the shape error: a JSON-looking file that will not parse
    // is not a capability either.
  }
  throw new Error(`The vizshare capability at ${path} has an unexpected shape`)
}

function draftBody(build: RegistryEligibleBuild): Record<string, unknown> {
  const { intent, prompt } = build
  return {
    buildId: build.buildId,
    tutorialId: intent.tutorialId,
    kind: intent.kind,
    params: intent.params,
    ...(intent.frame === undefined ? {} : { frame: intent.frame }),
    reproducible: true,
    title: deriveTitle(prompt, build.buildId),
    blurb: deriveBlurb(prompt),
    tags: ['vizshow'],
    subject: 'general',
    lang: 'en',
    promptPublished: false,
  }
}

/** The outbox op payload is exactly the wire body a retry would POST. */
function pendingOp(build: RegistryEligibleBuild, body: Record<string, unknown>, message: string) {
  return {
    id: opId('upsert', build.buildId, hashParams(build.intent.params)),
    kind: 'upsert' as const,
    buildId: build.buildId,
    payload: body,
    attempts: 0,
    nextAttemptAt: Date.now(),
    lastError: message,
  }
}

export class RegistrySyncService {
  private readonly vizshowRoot: string
  private readonly registryRoot: string
  private readonly brokerUrl: string
  private readonly capPath: string
  private readonly localCap: string | undefined
  private readonly fetchImpl: VizShareFetch
  private lastAuthRequired = false
  private lastError: string | undefined

  constructor(options: RegistrySyncOptions) {
    if (typeof options.brokerUrl !== 'string' || options.brokerUrl.trim().length === 0) {
      throw new TypeError('RegistrySyncService requires a broker URL')
    }
    this.vizshowRoot = resolve(options.vizshowRoot ?? defaultVizshowRoot())
    this.registryRoot = resolve(options.registryRoot ?? defaultRegistryRoot())
    this.brokerUrl = options.brokerUrl.trim().replace(/\/+$/, '')
    this.capPath = options.capPath
    this.localCap = options.localCap
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
  }

  /**
   * Finished builds whose BUILD.json carries a render intent. A build without
   * `intent`, a non-`done` build, or a malformed intent is never eligible — the
   * registry has nothing to draft from it.
   */
  scanEligible(): RegistryEligibleBuild[] {
    let names: string[]
    try {
      names = readdirSync(this.vizshowRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => entry.name)
    } catch {
      return []
    }

    const eligible: RegistryEligibleBuild[] = []
    for (const buildId of names.sort()) {
      if (!SAFE_ID.test(buildId)) continue
      const raw = readJson(join(this.vizshowRoot, buildId, 'BUILD.json'))
      if (!isRecord(raw)) continue
      const status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : ''
      if (status !== 'done') continue
      const intent = readIntent(raw.intent)
      if (intent === null) continue
      const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : ''
      const link = this.safeReadLink(buildId)
      eligible.push({
        buildId,
        intent,
        prompt,
        ...(link === null ? {} : { link }),
      })
    }
    return eligible
  }

  /**
   * Sync every eligible build. Already-linked builds (a ULID, no conflict) are
   * skipped; a 401/403 yields `auth_required` with no outbox entry; every other
   * failure enqueues an upsert retry and yields `pending`. Never throws.
   */
  async syncAll(): Promise<RegistrySyncItem[]> {
    this.lastAuthRequired = false
    this.lastError = undefined
    let eligible: RegistryEligibleBuild[]
    try {
      eligible = this.scanEligible()
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      return []
    }

    const results: RegistrySyncItem[] = []
    for (const build of eligible) {
      const existing = build.link ?? null
      if (existing !== null && existing.ulid.length > 0 && (existing.conflict === undefined || existing.conflict === null)) {
        results.push({ buildId: build.buildId, status: 'skipped', link: existing })
        continue
      }

      const body = draftBody(build)
      try {
        const response = await this.post(body)
        if (response.status === 401 || response.status === 403) {
          this.lastAuthRequired = true
          results.push({ buildId: build.buildId, status: 'auth_required', error: 'The desktop is not signed in to the registry' })
          continue
        }
        if (response.status === 200 || response.status === 201) {
          const created = await readJsonResponse(response)
          const id = isRecord(created) && typeof created.id === 'string' ? created.id : ''
          if (id.length === 0) throw new Error('The broker did not return a VizShow id')
          const now = new Date().toISOString()
          const link = writeLink({
            schemaVersion: 1,
            buildId: build.buildId,
            ulid: id,
            revision: 1,
            status: 'draft',
            paramsHash: hashParams(build.intent.params),
            updatedAt: now,
            lastSyncedAt: now,
          }, this.registryRoot)
          results.push({ buildId: build.buildId, status: 'synced', link })
          continue
        }
        throw new Error(await responseMessage(response))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        try {
          enqueue(pendingOp(build, body, message), this.registryRoot)
        } catch {
          // The draft stays pending even when the outbox cannot be written.
        }
        this.lastError ??= message
        results.push({ buildId: build.buildId, status: 'pending', error: message })
      }
    }
    return results
  }

  /**
   * Submit one ready local build for curator approval through the broker's
   * human-leg route. The broker owns the registry chain; this method records
   * the returned link as `submitted` and returns a refreshed state. Never throws.
   */
  async submitLocal(payload: unknown): Promise<RegistryLocalSubmitOutcome> {
    if (this.localCap === undefined) {
      return { status: 'error', error: 'Local submission is not available', state: await this.state() }
    }
    const buildId = isRecord(payload) && typeof payload['buildId'] === 'string' ? payload['buildId'] : ''
    let response: Response
    try {
      response = await this.fetchImpl(`${this.brokerUrl}/v1/local/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-vizshare-cap': this.localCap },
        body: JSON.stringify(payload ?? null),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { status: 'error', error: `Could not submit VizShow: ${message}`, state: await this.state() }
    }
    const body = await readJsonResponse(response)
    if (response.status === 401) {
      this.lastAuthRequired = true
      return { status: 'auth_required', error: 'Sign in to submit VizShows for review', state: await this.state() }
    }
    if (response.status !== 200 && response.status !== 201) {
      let detail = ''
      if (isRecord(body)) {
        const errorField = body['error']
        const messageField = body['message']
        if (isRecord(errorField) && typeof errorField['message'] === 'string') detail = errorField['message']
        else if (typeof errorField === 'string' && typeof messageField === 'string') detail = messageField
        else if (typeof errorField === 'string') detail = errorField
        else if (typeof messageField === 'string') detail = messageField
      }
      const error = detail.length > 0 ? `Could not submit VizShow (${response.status}): ${detail}` : `Could not submit VizShow (status ${response.status})`
      return { status: 'error', error, state: await this.state() }
    }
    const id = isRecord(body) ? body['id'] : undefined
    const revision = isRecord(body) ? body['revision'] : undefined
    if (typeof id !== 'string' || typeof revision !== 'number') {
      return { status: 'error', error: 'The broker returned an invalid submission response', state: await this.state() }
    }
    const status = isRecord(body) && typeof body['status'] === 'string' ? body['status'] : 'submitted'
    if (buildId.length > 0 && SAFE_ID.test(buildId)) {
      const raw = readJson(join(this.vizshowRoot, buildId, 'BUILD.json'))
      const intent = isRecord(raw) ? readIntent(raw['intent']) : null
      const now = new Date().toISOString()
      try {
        writeLink(
          {
            schemaVersion: 1,
            buildId,
            ulid: id,
            revision,
            status: 'submitted',
            paramsHash: hashParams(intent?.params ?? {}),
            updatedAt: now,
            lastSyncedAt: now,
          },
          this.registryRoot,
        )
      } catch {
        // The submission stands; the local link is a best-effort cache.
      }
    }
    return { status: 'ok', result: { id, state: 'submitted', revision, status }, state: await this.state() }
  }

  /** Local links plus the builds that would be drafted, the newest sync time, and the shared-with-me listing. */
  async state(): Promise<RegistryState> {
    const links = this.listLinks()
    let lastSyncedAt: string | null = null
    for (const link of links) {
      if (lastSyncedAt === null || link.lastSyncedAt > lastSyncedAt) lastSyncedAt = link.lastSyncedAt
    }
    const shared = await this.fetchShared()
    return {
      links,
      eligible: this.scanEligible().map(({ buildId, intent, prompt }) => ({
        buildId,
        kind: intent.kind,
        ...(prompt.length > 0 ? { prompt } : {}),
      })),
      lastSyncedAt,
      ...(this.lastAuthRequired ? { authRequired: true } : {}),
      ...(this.lastError === undefined ? {} : { error: this.lastError }),
      ...shared,
    }
  }

  /**
   * Members-only read through the broker loopback (the broker owns the OIDC
   * token and the registry base URL). Refreshed on every `state()` — the same
   * cadence the renderer's registry poll already serves — and never throws:
   * any failure collapses to `signed_out` (the registry's 401) or `error`.
   */
  private async fetchShared(): Promise<Pick<RegistryState, 'shared' | 'sharedAuth'>> {
    let cap: string
    try {
      cap = readCapability(this.capPath)
    } catch {
      return { sharedAuth: 'error' }
    }
    try {
      const response = await this.fetchImpl(`${this.brokerUrl}/v1/shared-with-me`, {
        headers: { accept: 'application/json', 'x-vizshare-cap': cap },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      if (response.status === 401) return { sharedAuth: 'signed_out' }
      if (response.status !== 200) return { sharedAuth: 'error' }
      const body = await readJsonResponse(response)
      const shows = typeof body === 'object' && body !== null && 'shows' in body && Array.isArray(body.shows)
        ? body.shows
        : null
      return shows === null ? { sharedAuth: 'error' } : { shared: shows as RegistryState['shared'], sharedAuth: 'ok' }
    } catch {
      return { sharedAuth: 'error' }
    }
  }

  private safeReadLink(buildId: string): LinkRecord | null {
    try {
      return readLink(buildId, this.registryRoot)
    } catch {
      return null
    }
  }

  private listLinks(): LinkRecord[] {
    let names: string[]
    try {
      names = readdirSync(linksDirectory(this.registryRoot))
    } catch {
      return []
    }
    const links: LinkRecord[] = []
    for (const name of names.sort()) {
      if (!name.endsWith('.json')) continue
      const buildId = name.slice(0, -'.json'.length)
      if (!SAFE_ID.test(buildId)) continue
      const link = this.safeReadLink(buildId)
      if (link !== null) links.push(link)
    }
    return links
  }

  private async post(body: Record<string, unknown>): Promise<Response> {
    const cap = readCapability(this.capPath)
    return this.fetchImpl(`${this.brokerUrl}/v1/draft`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-vizshare-cap': cap,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  }
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text.length === 0) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

async function responseMessage(response: Response): Promise<string> {
  let detail = ''
  try {
    const text = await response.text()
    if (text.length > 0) {
      try {
        const parsed = JSON.parse(text) as unknown
        const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined
        detail = error !== undefined && typeof error.message === 'string'
          ? error.message
          : typeof parsed === 'object' && parsed !== null && typeof (parsed as Record<string, unknown>).error === 'string'
            ? (parsed as Record<string, string>).error
            : text.slice(0, 300)
      } catch {
        detail = text.slice(0, 300)
      }
    }
  } catch {
    // A body that cannot be read still has a status worth reporting.
  }
  return detail.length > 0 ? `Broker rejected the draft (${response.status}): ${detail}` : `Broker rejected the draft with status ${response.status}`
}
