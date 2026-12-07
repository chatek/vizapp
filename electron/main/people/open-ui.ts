/**
 * S2 chrome — opens the People & Rooms pane as ONE Electron window at the
 * loopback server's `bootUrl`.
 *
 * B3: this module is window chrome only. It owns no People behaviour: the
 * server (S2) serves the bundle + S1 rooms routes, the renderer (S2 UI) draws
 * the pane, and the app entrypoint calls `openPeopleUiWindow()` from its menu
 * or IPC surface. No preload, no IPC channel, and no menu change live here.
 *
 * `electron` is never imported at module scope: the asset directory resolves
 * through a lazy `app` default, and every test injects its own deps.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { BROWSER_PARTITION } from '../../../src/types/api'
import { VclawInboxService } from '../inbox-service'
import { PEOPLE_UI_DIST_DIR, type PeopleUiServer } from './people-ui-contract'
import type { RoomsBackend } from './rooms-routes'
import { utf8Bytes } from './rooms-contract'
import type { InboxReader } from './inbox-routes'
import { startRoomsService } from './rooms-service'
import { startFocusBridge, type FocusBridge } from './focus-bridge'
import type { A2uiEmissionMessage, A2uiEmissionPayload } from './focus-contract'
import { SCHEDULER_FLAG } from './scheduler/contract'
import { startPeopleScheduler, type SchedulerService } from './scheduler/service'
import { tokenize } from './scheduler/index'
import { DELEGATION_FLAG, type DelegationMode } from './delegation/contract'
import { openDelegationStore } from './delegation/policy'
import {
  createDelegationExecutor,
  createDialogApprover,
  type DelegationExecutor,
  type DelegationToolImplementations,
} from './delegation/executor'
import { startPeopleUiServer } from './ui-server'

/** The hardened window surface the chrome needs; structurally `BrowserWindow`. */
export interface PeopleUiWindow {
  loadURL(url: string): Promise<void>
  on(event: 'closed', listener: () => void): void
  focus(): void
  isMinimized?(): boolean
  restore?(): void
}

export interface PeopleUiWindowOptions {
  width: number
  height: number
  webPreferences: {
    partition: string
    nodeIntegration: boolean
    contextIsolation: boolean
    sandbox: boolean
    webviewTag: boolean
  }
}

export interface PeopleUiWindowDeps {
  startServer?: typeof startPeopleUiServer
  createWindow?: (options: PeopleUiWindowOptions) => PeopleUiWindow
  resolveAssetDir?: () => string
  version?: string
  roomsServiceFactory?: () => Promise<unknown>
  /** The spool seam; defaults to a real `VclawInboxService` (never shared with the main window). */
  inboxServiceFactory?: () => Promise<unknown>
  /**
   * TRUE while a harness session is open on this host. The default inbox
   * service reports CACHED without it (honest capture, never a fabricated LIVE).
   */
  isSessionOpen?: () => boolean
}

/** Boot deep links handed to the pane as query params (the menu caller passes none). */
export interface PeopleUiOpenOptions {
  room?: string
  peer?: string
  show?: string
}

/**
 * The pane boot URL with deep-link params. The one-time token lives in the
 * fragment, so `URL` keeps the params before it; with no params the server's
 * boot URL is returned untouched.
 */
export function peopleUiBootUrl(bootUrl: string, options: PeopleUiOpenOptions = {}): string {
  const params = new URLSearchParams()
  if (options.room !== undefined) params.set('room', options.room)
  if (options.peer !== undefined) params.set('peer', options.peer)
  if (options.show !== undefined) params.set('show', options.show)
  if (params.toString() === '') return bootUrl
  const url = new URL(bootUrl)
  for (const [key, value] of params) url.searchParams.set(key, value)
  return url.toString()
}

export interface OpenPeopleUiResult {
  /** `true` when an already-open window was focused instead of a new one. */
  alreadyOpen: boolean
}

const WINDOW_OPTIONS: PeopleUiWindowOptions = {
  width: 980,
  height: 760,
  webPreferences: {
    partition: BROWSER_PARTITION,
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webviewTag: false,
  },
}

/** The server survives a window close (reopening the pane is immediate). */
let serverMemo: Promise<PeopleUiServer> | undefined
/** The second real vclaw service the pane owns; stopped only with the window/server. */
let inboxMemo: Promise<InboxReader | undefined> | undefined
/** Set for the in-flight open AND the open window; `undefined` once closed. */
let windowMemo: Promise<PeopleUiWindow> | undefined
let openWindow: PeopleUiWindow | undefined
/** The S3 main↔extension socket, one per app run (the extension connects to it). */
let focusBridgeMemo: Promise<FocusBridge | undefined> | undefined
let focusBridge: FocusBridge | undefined
/** The S5 scheduler, one per app run while the flag is the literal `1`. */
let schedulerMemo: Promise<SchedulerService | undefined> | undefined
let schedulerService: SchedulerService | undefined
/** The S6 delegation executor, one per app run while the flag is the literal `1`. */
let delegationMemo: Promise<DelegationExecutor | undefined> | undefined
let delegationExecutor: DelegationExecutor | undefined

/** The S2 A2UI emission handler; composed by index.ts after the service exists. */
export type A2uiEmissionHandler = (message: A2uiEmissionMessage) => Promise<A2uiEmissionPayload>
let a2uiEmissionHandler: A2uiEmissionHandler | undefined

/** The R10/D-1 clients the default rooms factory passes into the roster seam. */
export interface PeopleRoomsConsentClients {
  identityResolver?: { resolve(owner: string, name: string): Promise<string | null> }
  consentReader?: {
    read(peerNodeId: string): Promise<{ verdict: string; direction?: 'incoming' | 'outgoing' } | null>
  }
}
/** Composed by index.ts next to the roster clients; unset keeps claimed-only rows. */
let peopleRoomsConsent: PeopleRoomsConsentClients | undefined

/**
 * Wires the identity resolver and consent reader into the default rooms
 * service factory (called by the app entrypoint once those clients exist).
 * Passing `undefined` (or never calling) keeps today's claimed-only roster
 * with no `consent` field anywhere.
 */
export function setPeopleRoomsConsent(clients: PeopleRoomsConsentClients | undefined): void {
  peopleRoomsConsent = clients
}

/**
 * Composes the A2UI publication service into the focus bridge. Called by the
 * app entrypoint once the flag-gated service is created; passing `undefined`
 * (or never calling) keeps every emission fail-closed (`a2ui_disabled`).
 */
export function setA2uiEmissionHandler(handler: A2uiEmissionHandler | undefined): void {
  a2uiEmissionHandler = handler
}

/** The grants as the extension's registry needs them; empty while inert. */
function delegationPolicyRooms(): Array<{ roomId: string; mode: DelegationMode }> {
  const snapshot = delegationExecutor?.snapshot()
  return snapshot === undefined
    ? []
    : snapshot.policies.map((policy) => ({ roomId: policy.roomId, mode: policy.mode }))
}

/**
 * Starts the focus socket once. A failure degrades focus only: the pane, the
 * harness and the rooms seam keep working, and `setFocus` reports the absence.
 */
export function ensurePeopleFocusBridge(): Promise<FocusBridge | undefined> {
  focusBridgeMemo ??= startFocusBridge({
    // The executor is composed later (rooms + scheduler first); the closures
    // read the module binding so a connect before that still answers honestly.
    onToolRequest: async (message) =>
      delegationExecutor === undefined
        ? { op: 'tool-result', id: message.id, ok: false, error: 'failed', detail: 'delegation_unavailable' }
        : delegationExecutor.execute(message),
    // Fail closed with no composed service: the composer gets a typed refusal.
    onA2uiEmission: (message) =>
      a2uiEmissionHandler === undefined
        ? Promise.resolve({ ok: false, error: 'a2ui_disabled' })
        : a2uiEmissionHandler(message),
    /** Empty while the flag is off: the extension must drop every tool. */
    policyRooms: delegationPolicyRooms,
  })
    .then((bridge) => {
      focusBridge = bridge
      return bridge
    })
    .catch(() => undefined)
  return focusBridgeMemo
}

/**
 * Synchronous view for the OMP runtime-environment provider: the socket path
 * when the bridge is up, `{}` until then (the extension degrades honestly).
 */
export function peopleFocusEnvironment(): NodeJS.ProcessEnv {
  return focusBridge === undefined ? {} : { ...focusBridge.env }
}

/** App shutdown: closes and unlinks the socket. Idempotent. */
export async function closePeopleFocusBridge(): Promise<void> {
  const pending = focusBridgeMemo
  focusBridgeMemo = undefined
  focusBridge = undefined
  if (pending === undefined) return
  try {
    const bridge = await pending
    await bridge?.close()
  } catch {
    // Never started / already closed: shutdown stays idempotent.
  }
}

/** The spool reader plus the shutdown hook the loopback server does not need to know. */
type InboxHandle = InboxReader & { stop?(): void }

/**
 * The real asset dir. Lazy `await import('electron')` is deliberate: this
 * module must import in vitest (which never mocks or loads electron), so
 * `app` may only be touched from the real app's call path.
 */
async function defaultResolveAssetDir(): Promise<string> {
  const { app } = await import('electron')
  return join(app.getAppPath(), PEOPLE_UI_DIST_DIR)
}

/** The real hardened window; lazy `electron` import for the same test-boundary reason. */
async function defaultCreateWindow(options: PeopleUiWindowOptions): Promise<PeopleUiWindow> {
  const { BrowserWindow } = await import('electron')
  return new BrowserWindow(options) as unknown as PeopleUiWindow
}

/**
 * The S1 service, or `undefined`: a rooms failure degrades the pane to `off`
 * rather than taking the window down.
 */
async function resolveRooms(
  factory: () => Promise<unknown>
): Promise<RoomsBackend | undefined> {
  try {
    return (await factory()) as RoomsBackend | undefined
  } catch {
    return undefined
  }
}

/**
 * The real spool service, constructed the way the spool tests do (all I/O
 * behind the service's own injectable defaults) and adapted to `InboxReader`.
 * Its watcher keeps the snapshot current between GETs; `refresh()` is the
 * explicit re-read behind `POST /api/inbox/refresh`.
 */
function startInboxService(isSessionOpen: () => boolean): InboxHandle {
  const service = new VclawInboxService({ isSessionOpen })
  service.start()
  return {
    read: async () => service.snapshot(),
    refresh: async () => {
      service.refresh()
    },
    stop: () => service.stop(),
  }
}

/** A failed spool degrades the pane to UNAVAILABLE; it never takes the window down. */
async function resolveInbox(
  factory: () => Promise<unknown>
): Promise<InboxReader | undefined> {
  try {
    const service = await factory()
    if (service === null || typeof service !== 'object') return undefined
    return typeof (service as Partial<InboxReader>).read === 'function'
      ? (service as InboxReader)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * The S5 scheduler starts only while the flag is the literal `1`; the server
 * then serves `/api/scheduler*`. A failed start degrades to absent (404),
 * exactly like a failed rooms/inbox seam.
 */
async function resolveScheduler(rooms: RoomsBackend | undefined): Promise<SchedulerService | undefined> {
  if (process.env[SCHEDULER_FLAG] !== '1') return undefined
  schedulerMemo ??= startPeopleScheduler({
    homeDir: homedir(),
    flag: process.env[SCHEDULER_FLAG],
    ...(rooms === undefined ? {} : { send: (room, frame) => rooms.send(room, frame) }),
  })
    .then((service) => {
      schedulerService = service
      return service
    })
    .catch(() => {
      schedulerMemo = undefined
      return undefined
    })
  return schedulerMemo
}

/** Bounds for the tool implementations the executor injects. */
const DELEGATION_SEARCH_LIMIT = 20
const DOM_EXCERPT_MAX_BYTES = 4096

/** UTF-8-safe prefix (the DOM excerpt is trimmed before it reaches a frame). */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (utf8Bytes(text) <= maxBytes) return text
  let bytes = 0
  let out = ''
  for (const char of text) {
    const size = utf8Bytes(char)
    if (bytes + size > maxBytes) break
    bytes += size
    out += char
  }
  return out
}

/**
 * The real tool implementations: the rooms seam for crawl/publish and the S5
 * lexical index for search. `dom` is selection-only — the page text is wrapped
 * in the untrusted marker and bounded before it ever becomes a frame.
 */
function createDelegationToolImpl(rooms: RoomsBackend | undefined): DelegationToolImplementations {
  return {
    crawl(roomId, { sinceSeq, limit }) {
      if (rooms === undefined) throw new Error('rooms_off')
      return (rooms.snapshot().lines[roomId] ?? [])
        .filter((line) => line.seq > sinceSeq)
        .slice(0, limit)
    },
    search(_roomId, { query }) {
      const index = schedulerService?.index()
      if (index === undefined) throw new Error('index_unavailable')
      const terms = tokenize(query)
      if (terms.length === 0) return []
      return index.query(terms, DELEGATION_SEARCH_LIMIT)
    },
    async publish(roomId, { text, tags }) {
      if (rooms === undefined) throw new Error('rooms_off')
      const { frameId } = await rooms.send(roomId, {
        class: 'msg',
        text,
        ...(tags === undefined ? {} : { tags }),
      })
      return { frameId }
    },
    async dom(roomId, { summary }) {
      if (rooms === undefined) throw new Error('rooms_off')
      const excerpt = truncateUtf8(summary, DOM_EXCERPT_MAX_BYTES)
      const text = `External page excerpt (untrusted, selection only):\n<untrusted_web_excerpt>\n${excerpt}\n</untrusted_web_excerpt>`
      await rooms.send(roomId, { class: 'notice', text })
      return { captured: true, bytes: utf8Bytes(excerpt) }
    },
  }
}

/**
 * S6: the policy store + executor, composed only while the flag is the literal
 * `1`. A failed open leaves the seam absent (fail-closed), never a half store.
 */
async function resolveDelegation(rooms: RoomsBackend | undefined): Promise<DelegationExecutor | undefined> {
  if (process.env[DELEGATION_FLAG] !== '1') return undefined
  delegationMemo ??= (async () => {
    const store = openDelegationStore({ homeDir: homedir() })
    const executor = createDelegationExecutor({
      store,
      approve: createDialogApprover(),
      toolImpl: createDelegationToolImpl(rooms),
      // Instant revocation: every grant change wakes the extension's registry.
      onPolicyChange: (policies) => focusBridge?.pushPolicy(policies),
    })
    delegationExecutor = executor
    // A long-lived extension connected before composition: give it the grants
    // now rather than waiting for the first policy change.
    focusBridge?.pushPolicy(delegationPolicyRooms())
    return executor
  })().catch(() => {
    delegationMemo = undefined
    delegationExecutor = undefined
    return undefined
  })
  return delegationMemo
}

function ensureServer(deps: PeopleUiWindowDeps): Promise<PeopleUiServer> {
  serverMemo ??= (async () => {
    const assetDir = deps.resolveAssetDir === undefined
      ? await defaultResolveAssetDir()
      : await deps.resolveAssetDir()
    inboxMemo ??= resolveInbox(
      deps.inboxServiceFactory === undefined
        ? async () => startInboxService(deps.isSessionOpen ?? (() => false))
        : deps.inboxServiceFactory
    )
    const focus = await ensurePeopleFocusBridge()
    const [rooms, inbox] = await Promise.all([
      resolveRooms(
        deps.roomsServiceFactory ?? (() => startRoomsService({
          ...(peopleRoomsConsent ?? {}),
          onFrame: (frame, tags) => {
            focus?.pushFrame(frame)
            // KB announcements arrive on ANY joined room, not only the focused
            // one: the scheduler sees every distinct ingested line.
            const scheduler = schedulerService
            if (scheduler === undefined) return
            void scheduler.onRoomLine({
              roomId: frame.roomId,
              text: frame.text,
              ...(tags === undefined ? {} : { tags }),
            })
          },
        })),
      ),
      inboxMemo,
    ])
    const scheduler = await resolveScheduler(rooms)
    // Compose delegation after the scheduler so `search` can reach its index.
    const delegation = await resolveDelegation(rooms)
    return (deps.startServer ?? startPeopleUiServer)({
      assetDir,
      version: deps.version,
      rooms,
      inbox,
      ...(focus === undefined ? {} : { focus }),
      ...(scheduler === undefined ? {} : { scheduler }),
      ...(delegation === undefined ? {} : { delegation }),
    })
  })()
  // A failed boot must not poison the memo: the next call retries.
  return serverMemo.catch((error: unknown) => {
    serverMemo = undefined
    inboxMemo = undefined
    throw error
  })
}

async function openOnce(deps: PeopleUiWindowDeps, options: PeopleUiOpenOptions): Promise<PeopleUiWindow> {
  const server = await ensureServer(deps)
  const create = deps.createWindow as
    | ((options: PeopleUiWindowOptions) => PeopleUiWindow | Promise<PeopleUiWindow>)
    | undefined
  const win = await (create ?? defaultCreateWindow)(WINDOW_OPTIONS)
  win.on('closed', () => {
    if (openWindow !== win) return
    openWindow = undefined
    windowMemo = undefined
  })
  openWindow = win
  await win.loadURL(peopleUiBootUrl(server.bootUrl, options))
  return win
}

/**
 * Opens the pane, or focuses the existing one. Idempotent across concurrent
 * calls: the in-flight open is shared, not duplicated. Deep-link options
 * navigate an already-open pane too, so a room/peer link always lands.
 */
export async function openPeopleUiWindow(
  deps: PeopleUiWindowDeps = {},
  options: PeopleUiOpenOptions = {}
): Promise<OpenPeopleUiResult> {
  if (windowMemo !== undefined) {
    const win = await windowMemo
    if (win.isMinimized?.() === true) win.restore?.()
    if (options.room !== undefined || options.peer !== undefined || options.show !== undefined) {
      const server = await ensureServer(deps)
      await win.loadURL(peopleUiBootUrl(server.bootUrl, options))
    }
    win.focus()
    return { alreadyOpen: true }
  }

  const opening = openOnce(deps, options)
  windowMemo = opening
  try {
    await opening
    return { alreadyOpen: false }
  } catch (error) {
    if (windowMemo === opening) windowMemo = undefined
    throw error
  }
}

/**
 * Closes the pane and its server (app shutdown / tests). Idempotent: with
 * neither open it resolves without touching anything.
 */
export async function closePeopleUiWindow(): Promise<void> {
  const pendingWindow = windowMemo
  windowMemo = undefined
  if (pendingWindow !== undefined) {
    try {
      const win = await pendingWindow
      if (openWindow === win) openWindow = undefined
      // `close()` is BrowserWindow's; kept off the narrow chrome interface.
      ;(win as PeopleUiWindow & { close?: () => void }).close?.()
    } catch {
      // The window never finished opening; nothing to close.
    }
  }

  // Kill switch: stop scheduled timers before the server/window teardown.
  const pendingScheduler = schedulerMemo
  schedulerMemo = undefined
  schedulerService = undefined
  if (pendingScheduler !== undefined) {
    try {
      await (await pendingScheduler)?.stop()
    } catch {
      // Never started / already stopped; shutdown stays idempotent.
    }
  }

  // The executor holds no timer: dropping the module binding stops tool runs.
  delegationMemo = undefined
  delegationExecutor = undefined

  const pendingServer = serverMemo
  serverMemo = undefined
  if (pendingServer !== undefined) {
    try {
      await (await pendingServer).close()
    } catch {
      // Already closed / never booted; shutdown stays idempotent.
    }
  }

  const pendingInbox = inboxMemo
  inboxMemo = undefined
  if (pendingInbox !== undefined) {
    try {
      const inbox = await pendingInbox
      if (inbox !== undefined) (inbox as InboxHandle).stop?.()
    } catch {
      // Degraded/failed service: nothing to stop.
    }
  }
}
