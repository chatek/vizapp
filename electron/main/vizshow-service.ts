import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join, normalize, resolve, sep } from 'node:path'
import type { VizshowBuild, VizshowSnapshot } from '../../src/types/api'
import { listMiniApps, MINIAPP_NAME, miniappRoots, resolveMiniApp, type MiniAppRoot } from './miniapps'
import { vclawIdentityState } from './vclaw-identity'
import { escapeShell, LOCAL_SHELL_NAV, renderShellPage, SHELL_ASSETS, SHELL_ASSET_PREFIX, type VizshowIdentity } from './vizshow/shell'

/**
 * The per-prompt VizShow surface: a loopback-only static server over
 * `~/.vizmaster/vizshow/`, plus the watch that notices a new build arrive.
 *
 * This is NOT the project preview (that is `npm run preview` on 5174, see
 * `vizmaster-preview.ts`): these are immutable artefacts the agent produced, one directory per
 * prompt. The pane loads `http://127.0.0.1:<port>/<build-id>/` — never `file://`, which would
 * widen the browser pane's URL policy beyond credential-free http(s).
 *
 * ROUTES. `/` (the build hub) and `/miniapps/` (the installed package index) are content
 * pages in that same LOCAL SHELL (`vizshow/shell.ts`), so every local surface shares one
 * topbar + drawer; `/miniapps.json` keeps the listing available as JSON. `/<build-id>/`
 * answers with the shell around an iframe of `/<build-id>/<entry>`. Every artefact path
 * keeps its old shape and bytes; the shell never rewrites a build. `/_shell/` is reserved
 * for the shell's own two assets and cannot collide with a build id (canonical ids start
 * alphanumeric), and `/__status/<id>` explains a build that cannot be served.
 *
 * Three properties this server must never lose:
 *   1. LOOPBACK ONLY — a build artefact is user content; it must never be reachable off-host.
 *   2. TRAVERSAL-PROOF — every served path is realpath-resolved and proven to live inside the
 *      root, so `..`, symlinks and encoded separators cannot escape it.
 *   3. LAZY — nothing binds a port until something asks for a build. A desktop that never
 *      renders a VizShow runs no extra listener.
 */

/** Preferred port. Not the project preview's 5174: the two surfaces must not collide. */
export const DEFAULT_VIZSHOW_PORT = 47_361
/** Per-build staging directory prefix written by `buildVizShow` before the atomic rename. */
const STAGING_PREFIX = '.staging-'
/** Soft-delete registry: one marker file per trashed build, `<root>/.trash/<id>.json`. */
const TRASH_DIR = '.trash'

// vizmaster (2026-11-07): the status literal comes from the CANONICAL package — a local
// 'done' literal is exactly what let 'built' sit unnoticed (the drift test keys on this export).
export { BUILD_STATUS_DONE } from '@vizmaster/vizshow-contract'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.gltf': 'model/gltf+json',
  '.glb': 'model/gltf-binary',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
}

/** What the status page needs from the running server to draw the shell chrome. */
export interface VizshowStatusChrome {
  port?: number | null
  identity?: VizshowIdentity
}

/**
 * Status page for a build that is not servable (or absent). It wears the SAME
 * chrome as a scene (`renderShellPage`) so a half-finished build looks like this
 * product in an unfinished state, not like a different program; only the body
 * differs — a diagnostic table instead of the framed artefact.
 */
export function renderStatusPage(entry: VizshowScanEntry | null, requestedId: string | null, chrome: VizshowStatusChrome = {}): string {
  const status = entry?.status ?? 'missing'
  const label: Record<string, string> = {
    done: 'Ready',
    incomplete: 'Not finished yet',
    broken: 'Build is broken',
    missing: requestedId ? 'No such build' : 'No VizShow build for this session',
  }
  const rows: Array<[string, string | undefined]> = [
    ['Build', requestedId ?? '—'],
    ['Status', entry ? `${status} — ${entry.detail ?? label[status]}` : label[status]],
    ['Prompt', entry?.prompt ? entry.prompt.slice(0, 400) + (entry.prompt.length > 400 ? '…' : '') : undefined],
    ['Built at', entry?.createdAt],
  ]
  const table = rows
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `<tr><th>${escapeShell(key)}</th><td>${escapeShell(String(value))}</td></tr>`)
    .join('')
  const note = status === 'done'
    ? 'This build is ready — reopen it from the VizShow pill.'
    : 'The Browser pane shows this page until the build finishes. Re-prompt the agent to build again if it stays here.'
  return renderShellPage({
    buildId: requestedId,
    title: 'VizShow',
    documentTitle: `VizShow — ${label[status] ?? status}`,
    sceneUrl: null,
    statusPath: requestedId === null ? null : `/__status/${encodeURIComponent(requestedId)}`,
    identity: chrome.identity ?? { linked: false },
    port: chrome.port ?? null,
    content: `<h1 class="status-heading"><span class="status-badge is-${escapeShell(status)}">${escapeShell(label[status] ?? status)}</span></h1>
  <table class="status-table">${table}</table>
  <p class="status-note">${escapeShell(note)}</p>`,
  })
}

/** One installed MiniApp as the local index lists it. */
export interface MiniAppListing {
  name: string
  scope: 'user' | 'bundled'
  kind: string | null
  title: string | null
}

/** The poster-ish card shared by the hub and the mini app index. */
function renderCard(input: { href: string; title: string; chip: string; sub: string; extraClass?: string }): string {
  return `<a class="card${input.extraClass === undefined ? '' : ` ${input.extraClass}`}" href="${escapeShell(input.href)}">
  <span class="card-visual" aria-hidden="true"></span>
  <span class="card-body">
    <span class="card-title">${escapeShell(input.title)}</span>
    <span class="card-meta"><span class="chip">${escapeShell(input.chip)}</span><span class="card-sub">${escapeShell(input.sub)}</span></span>
  </span>
</a>`
}

function renderEmptyState(title: string, detail: string): string {
  return `<div class="empty-state"><strong>${escapeShell(title)}</strong><span>${escapeShell(detail)}</span></div>`
}

/**
 * The root hub: every servable local build (newest first, from the already-scanned set)
 * plus the way out to the hosted gallery. It is OUR document — fully self-contained, no
 * inline CSS or script — and it wears the same topbar/drawer chrome as every local page
 * by rendering through the shared shell.
 */
export function renderHubPage(builds: readonly VizshowBuild[], chrome: VizshowStatusChrome = {}): string {
  const cards = builds.map((build) => renderCard({
    href: `/${encodeURIComponent(build.id)}/`,
    title: build.prompt ?? build.id,
    chip: build.intent?.kind ?? build.status,
    sub: [build.id, build.createdAt?.slice(0, 10)].filter((part): part is string => Boolean(part)).join(' · '),
  })).join('\n')
  const grid = builds.length === 0
    ? renderEmptyState('No local VizShows yet', 'Build one with the agent; it appears here when it finishes.')
    : `<div class="card-grid">${cards}</div>`

  return renderShellPage({
    buildId: null,
    title: 'VizShows',
    documentTitle: 'VizShows',
    sceneUrl: null,
    statusPath: null,
    identity: chrome.identity ?? { linked: false },
    port: chrome.port ?? null,
    nav: LOCAL_SHELL_NAV,
    active: 'shows',
    content: `<div class="page">
  <header class="page-head">
    <h1 class="page-title">VizShows</h1>
    <p class="page-sub">Local builds on this machine, plus the hosted gallery on vizmaster.app.</p>
  </header>
  <nav class="segmented" aria-label="VizShow source">
    <a class="segmented-item is-active" href="#local" aria-current="true">Local</a>
    <a class="segmented-item" href="#public">Public</a>
  </nav>
  <section class="page-section" id="local" aria-label="Local VizShows">
    <h2 class="section-title">Local</h2>
    ${grid}
  </section>
  <section class="page-section" id="public" aria-label="Public VizShows">
    <h2 class="section-title">Public</h2>
    ${renderCard({ href: 'https://vizmaster.app/play/', title: 'Open public gallery on vizmaster.app', chip: 'hosted', sub: 'vizmaster.app/play', extraClass: 'public-card' })}
    <p class="page-note">Opens the hosted VizShow catalogue on vizmaster.app.</p>
  </section>
</div>`,
  })
}

/** The installed mini app index, in the same shell and card grid as the hub. */
export function renderMiniAppsPage(apps: readonly MiniAppListing[], chrome: VizshowStatusChrome = {}): string {
  const cards = apps.map((app) => renderCard({
    href: `/miniapps/${encodeURIComponent(app.name)}/`,
    title: app.title ?? app.name,
    chip: app.kind ?? app.scope,
    sub: app.name,
  })).join('\n')
  const grid = apps.length === 0
    ? renderEmptyState('No mini apps installed', 'Packages installed for this device appear here.')
    : `<div class="card-grid">${cards}</div>`

  return renderShellPage({
    buildId: null,
    title: 'Mini apps',
    documentTitle: 'Mini apps',
    sceneUrl: null,
    statusPath: null,
    identity: chrome.identity ?? { linked: false },
    port: chrome.port ?? null,
    nav: LOCAL_SHELL_NAV,
    active: 'miniapps',
    content: `<div class="page">
  <header class="page-head">
    <h1 class="page-title">Mini apps</h1>
    <p class="page-sub">Packages installed on this device.</p>
  </header>
  <section class="page-section" aria-label="Installed mini apps">
    ${grid}
  </section>
</div>`,
  })
}

export function mimeTypeFor(path: string): string {
  return MIME_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

/** `~/.vizmaster`, the layout root the payload and the desktop share. */
export function vizmasterHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.VIZMASTER_HOME?.trim() || join(homedir(), '.vizmaster')
}

/** The immutable per-prompt builds (this server's root). */
export function vizshowRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.VIZMASTER_VIZSHOW_DIR?.trim() || join(vizmasterHome(env), 'vizshow')
}

/** The seeded project the live preview serves (`npm run preview` runs here). */
export function vizmasterProjectRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.VIZMASTER_DEFAULT_DIR?.trim() || join(vizmasterHome(env), 'default')
}

// vizmaster (2026-11-07): the parser contract is CANONICAL in @vizmaster/vizshow-contract
// (packages/vizshow-contract, sha 9133a36; vendored as the tarball in vendor/ per the
// established file:-dependency mechanism). This module re-exports it so existing importers
// keep working; the definitions are no longer duplicated here — the 'defined twice' hole
// (which produced the built/done drift) is closed at the source.
export { isBuildId, parseBuildManifest } from '@vizmaster/vizshow-contract'
import { BUILD_STATUS_DONE, DEFAULT_ENTRY, entryResolvesInside, isBuildId, manifestIdMatchesDir, parseBuildManifest } from '@vizmaster/vizshow-contract'

/** What the local server knows about one directory that looks like a build. */
export type VizshowScanStatus = 'done' | 'incomplete' | 'broken'
export interface VizshowScanEntry {
  id: string
  status: VizshowScanStatus
  prompt?: string
  createdAt?: string
  detail?: string
}

/**
 * Ruling 2026-11-30 (docs/lanes/2026-11-30-rulings-post-batch-flags.md, flag 1):
 * the loopback shell admits inline styles because the Browser pane injects a
 * `<style>` that hides the shell's `.nav-theme` control; a strict `style-src`
 * silently drops that injection. The framed artefact also admits inline styles:
 * Slidev/Mermaid writes SVG style attributes, and without this exception the
 * diagrams render as black boxes under the QA local server. Scripts stay
 * self-only; the status page remains strict.
 */
const SHELL_DOCUMENT_CSP = "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/** The status page wears the same chrome but gets no inline-style exception. */
const STATUS_DOCUMENT_CSP = "default-src 'none'; style-src 'self'; script-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/** Build content may frame itself and reach no network; inline styles are needed by Slidev/Mermaid SVG. */
const ARTEFACT_CSP = "default-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'"

/** Where the packages shipped inside the app live, packaged or in development. */
async function bundledMiniAppsRoot(): Promise<string> {
  try {
    // Electron has no ESM `app` export on the plain-Node path (the tests import this file
    // without an Electron runtime), so the platform module is loaded at request time.
    const { app } = await import('electron')
    return app.isPackaged
      ? join(process.resourcesPath, 'miniapps')
      : join(app.getAppPath(), 'assets', 'miniapps')
  } catch {
    // No Electron runtime (or no app): the development layout still applies.
  }
  return join(process.cwd(), 'assets', 'miniapps')
}

/** The real path of `candidate`, or null when it is not a real path inside `rootReal`. */
function realPathInside(rootReal: string, candidate: string): string | null {
  let targetReal: string
  try {
    targetReal = realpathSync(candidate)
  } catch {
    return null
  }
  if (targetReal !== rootReal && !targetReal.startsWith(`${rootReal}${sep}`)) return null
  return targetReal
}

/** The runnable root inside a package: `payload/`, `deck/`, or the package root itself. */
function miniAppContentRoot(appRoot: string): string | null {
  for (const sub of ['payload', 'deck']) {
    const dir = join(appRoot, sub)
    try {
      if (statSync(join(dir, 'index.html')).isFile()) return dir
    } catch {
      /* try the next layout */
    }
  }
  try {
    return statSync(join(appRoot, 'index.html')).isFile() ? appRoot : null
  } catch {
    return null
  }
}

/** The file `relative` names inside `appRoot`, mapping a directory to its `index.html`. */
function miniAppFile(appRoot: string, relative: string): string | null {
  const candidate = realPathInside(appRoot, resolve(appRoot, relative))
  if (candidate === null) return null
  try {
    if (!statSync(candidate).isDirectory()) return statSync(candidate).isFile() ? candidate : null
  } catch {
    return null
  }
  const index = realPathInside(appRoot, join(candidate, 'index.html'))
  if (index === null) return null
  try {
    return statSync(index).isFile() ? index : null
  } catch {
    return null
  }
}

export interface VizshowServiceOptions {
  root?: string
  port?: number
  /** Directory lister, injectable so tests need no real filesystem. */
  readdir?: (path: string) => string[]
  readFile?: (path: string) => string
  /** The drawer's identity row. Defaults to the real local vclaw identity. */
  identity?: () => VizshowIdentity
  /** The installed MiniApp listing, injectable so tests need no real filesystem. */
  miniApps?: () => Promise<readonly MiniAppListing[]>
}

/**
 * Owns the watch and the server. `start()` only begins WATCHING; the listener binds on the first
 * `urlFor()` call (the affordance asking for a build), which is what makes the port lazy.
 */
export class VizshowService {
  readonly root: string
  #server: Server | null = null
  #binding: Promise<number | null> | null = null
  #port: number | null = null
  #preferredPort: number
  #watcher: FSWatcher | null = null
  #watcherTarget: string | null = null
  #latest: VizshowBuild | null = null
  #builds: VizshowBuild[] = []
  #trash: VizshowBuild[] = []
  #signature = '[]'
  #readdir: (path: string) => string[]
  #readFile: (path: string) => string
  #identityProvider: () => VizshowIdentity
  #miniApps: () => Promise<readonly MiniAppListing[]>
  #listeners = new Set<(snapshot: VizshowSnapshot) => void>()
  #rescanTimer: ReturnType<typeof setTimeout> | null = null
  #stopped = false

  constructor(options: VizshowServiceOptions = {}) {
    this.root = options.root ?? vizshowRoot()
    this.#preferredPort = options.port ?? DEFAULT_VIZSHOW_PORT
    this.#readdir = options.readdir ?? ((path) => readdirSync(path))
    this.#readFile = options.readFile ?? ((path) => readFileSync(path, 'utf8'))
    // The local NKey is the only identity (no account, no login form): the row
    // reports "linked" or "not connected" and nothing more.
    this.#identityProvider = options.identity ?? (() => ({ linked: vclawIdentityState().linked }))
    this.#miniApps = options.miniApps ?? (async () => listMiniApps(await this.#miniAppRoots()))

  }

  #identity(): VizshowIdentity {
    try {
      return this.#identityProvider()
    } catch {
      return { linked: false }
    }
  }

  #emit(): void {
    const snapshot = this.snapshot()
    for (const listener of this.#listeners) listener(snapshot)
  }

  /** Subscribes to build/port changes; the caller owns nothing but the returned unsubscribe. */
  onChanged(listener: (snapshot: VizshowSnapshot) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  get port(): number | null { return this.#port }
  get latest(): VizshowBuild | null { return this.#latest }
  get builds(): readonly VizshowBuild[] { return this.#builds }

  snapshot(): VizshowSnapshot {
    return {
      latest: this.#latest,
      builds: this.#builds,
      trash: this.#trash,
      port: this.#port,
      baseUrl: this.#port === null ? null : `http://127.0.0.1:${this.#port}`,
    }
  }

  /**
   * Begins watching for builds. Never throws: a missing directory is created by the payload and
   * is simply not there yet, and a watch we cannot establish degrades to a rescan on demand.
   */
  start(): void {
    if (this.#stopped || this.#watcher) return
    this.#scan()
    this.#ensureWatching()
  }

  /**
   * Watches the build ROOT (recursive) once it exists: build lifecycle events happen one
   * level BELOW the root (`<root>/<id>/…`), which a parent-directory watch never reports —
   * measured: deleting `<root>/<id>` left a stale hub listing on macOS. The parent is only
   * the fallback while the root does not exist yet (the payload creates it), and every scan
   * upgrades that fallback to the root watch.
   */
  #ensureWatching(): void {
    if (this.#stopped) return
    const target = existsSync(this.root) ? this.root : resolve(this.root, '..')
    if (this.#watcher && this.#watcherTarget === target) return
    if (this.#watcher) {
      this.#watcher.close()
      this.#watcher = null
      this.#watcherTarget = null
    }
    try {
      // `recursive` is native on macOS/Windows; Linux inotify cannot recurse, so retry
      // flat — direct `<root>/<id>` create/delete events are exactly the lifecycle we need.
      try {
        this.#watcher = watch(target, { persistent: false, recursive: true }, () => { this.#scheduleScan() })
      } catch {
        this.#watcher = watch(target, { persistent: false }, () => { this.#scheduleScan() })
      }
      this.#watcherTarget = target
    } catch {
      this.#watcher = null
      this.#watcherTarget = null
    }
  }

  /** Coalesces the burst of events one `vite build` produces into one scan. */
  #scheduleScan(): void {
    if (this.#rescanTimer || this.#stopped) return
    this.#rescanTimer = setTimeout(() => {
      this.#rescanTimer = null
      this.#scan()
    }, 150)
    this.#rescanTimer.unref?.()
  }

  /**
   * Every directory that looks like a build, including the ones the published listing skips:
   * a staging directory (`.staging-<id>`) or an unreadable/finished-with-error BUILD.json.
   * Used for the per-session view, which must show WHY a session has no servable show.
   */
  scanAll(): VizshowScanEntry[] {
    let names: string[]
    try {
      names = this.#readdir(this.root)
    } catch {
      return []
    }
    const trashed = this.#readTrashMarkers()
    const byId = new Map<string, VizshowScanEntry>()
    for (const name of names) {
      // Dot entries are never builds; `.staging-` (the build tool's atomic-rename prefix) is
      // the one exception. `.trash` and friends must never surface as broken builds.
      if (name.startsWith('.') && !name.startsWith(STAGING_PREFIX)) continue
      const staging = name.startsWith(STAGING_PREFIX)
      const id = staging ? name.slice(STAGING_PREFIX.length) : name
      if (!isBuildId(id)) continue
      // A trashed build is as absent as a deleted directory, even here.
      if (trashed.has(id)) continue
      // A real directory and its staging sibling are one build: the real directory wins,
      // and staging is reported only while there is no real directory for that id.
      if (staging && byId.has(id)) continue
      const directory = join(this.root, name)
      let mtime: string
      try {
        if (!statSync(directory).isDirectory()) continue
        mtime = statSync(directory).mtime.toISOString()
      } catch {
        continue
      }
      let raw: unknown
      try {
        raw = JSON.parse(this.#readFile(join(directory, 'BUILD.json')))
      } catch {
        byId.set(id, {
          id,
          status: staging ? 'incomplete' : 'broken',
          createdAt: mtime,
          detail: staging ? 'build in progress (staging directory, no BUILD.json yet)' : 'BUILD.json missing or unreadable',
        })
        continue
      }
      let manifest: VizshowBuild | null
      try {
        manifest = parseBuildManifest(raw, id)
      } catch {
        manifest = null
      }
      if (!manifest) {
        byId.set(id, { id, status: 'broken', createdAt: mtime, detail: 'BUILD.json does not satisfy the contract' })
        continue
      }
      const consistent = manifestIdMatchesDir(manifest, id) && entryResolvesInside(directory, manifest.entry)
      byId.set(id, {
        id,
        status: manifest.status === BUILD_STATUS_DONE && consistent && !staging ? 'done' : 'incomplete',
        prompt: manifest.prompt,
        createdAt: manifest.createdAt ?? mtime,
        detail: manifest.status !== BUILD_STATUS_DONE
          ? `status is "${manifest.status}", not "done"`
          : consistent ? undefined : 'manifest id/entry does not match the directory',
      })
    }
    return [...byId.values()].sort((left, right) => (right.createdAt ?? '').localeCompare(left.createdAt ?? '') || right.id.localeCompare(left.id))
  }

  /** Url for the generated status page of a build that is not servable (or of none at all). */
  async statusUrl(buildId?: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
    const port = await this.#ensureListening()
    if (port === null) return { ok: false, error: 'unavailable' }
    return { ok: true, url: `${this.#baseUrl(port)}/__status/${buildId ? encodeURIComponent(buildId) : ''}` }
  }

  #scan(): void {
    if (this.#stopped) return
    let names: string[]
    try {
      names = this.#readdir(this.root)
    } catch {
      names = []
    }
    const deletedAtById = this.#readTrashMarkers()
    const builds: VizshowBuild[] = []
    for (const name of names) {
      // Dot entries are never builds; `.staging-` is the one exception (see scanAll).
      if (name.startsWith('.') && !name.startsWith(STAGING_PREFIX)) continue
      if (!isBuildId(name)) continue
      // A soft-deleted build leaves the listing: it is not servable and not "latest".
      if (deletedAtById.has(name)) continue
      const directory = join(this.root, name)
      try {
        if (!statSync(directory).isDirectory()) continue
      } catch {
        continue
      }
      // A build is offered only once the tool says it is finished: half-written output is not a
      // VizShow, and navigating to it would show a broken page.
      let manifest: VizshowBuild | null
      try {
        manifest = parseBuildManifest(JSON.parse(this.#readFile(join(directory, 'BUILD.json'))), name)
      } catch {
        manifest = null
      }
      // vizmaster (2026-11-07): rules 3+4 come from the CANONICAL package — manifestIdMatchesDir
      // and entryResolvesInside — consumed directly rather than re-derived, so the listing rules
      // cannot drift from the producer's smoke (the drift test keys on these exports).
      // The status gate stays explicit and FIRST: a running build is not servable even when its
      // id and entry are well-formed (the contract's isServableBuild bundles this, but keeping
      // the gate visible here documents the listing order: status, then id, then entry).
      if (!manifest || manifest.status !== BUILD_STATUS_DONE) continue
      if (!manifestIdMatchesDir(manifest, name) || !entryResolvesInside(directory, manifest.entry)) continue
      builds.push(manifest)
    }
    const sorted = builds.sort((left, right) => (right.createdAt ?? '').localeCompare(left.createdAt ?? '') || right.id.localeCompare(left.id))
    const trash = [...deletedAtById.entries()]
      .map(([id, deletedAt]) => this.#trashEntry(id, deletedAt))
      .sort((left, right) => (right.deletedAt ?? '').localeCompare(left.deletedAt ?? '') || right.id.localeCompare(left.id))
    // Notify on ANY observable field, not just the count or newest id: a re-prompt can
    // rewrite the status/prompt/entry of an id in place without changing either of those.
    // The trash half covers marker writes/removals, which the flat-watch fallback never sees.
    const signature = JSON.stringify([
      sorted.map((build) => [build.id, build.status, build.createdAt ?? '', build.prompt ?? '', build.entry]),
      trash.map((build) => [build.id, build.deletedAt ?? '']),
    ])
    const changed = signature !== this.#signature
    this.#signature = signature
    this.#builds = sorted
    this.#latest = sorted[0] ?? null
    this.#trash = trash
    if (changed) this.#emit()
    // Upgrade the parent fallback to the root watch here, so later builds are not left
    // to cold rescans.
    this.#ensureWatching()
  }

  /**
   * Resolves a build to a pane URL, binding the listener on first use. `null` means "no such
   * build" — never a guessed URL.
   */
  async urlFor(buildId?: string): Promise<{ ok: true; url: string; build: VizshowBuild } | { ok: false; error: string }> {
    this.start()
    if (this.#latest === null) this.#scan()
    const build = buildId === undefined ? this.#latest : this.#builds.find((candidate) => candidate.id === buildId) ?? null
    if (!build) return { ok: false, error: buildId === undefined ? 'no_build' : 'unknown_build' }
    const port = await this.#ensureListening()
    if (port === null) return { ok: false, error: 'unavailable' }
    return { ok: true, url: `${this.#baseUrl(port)}/${encodeURIComponent(build.id)}/`, build }
  }

  /**
   * Soft-deletes one build: a marker under `.trash/` hides it from the listing, the hub and
   * `urlFor` while the directory stays on disk for `restore`. Deleting an already-marked
   * build is a no-op. The id rules are the hub's own (`isBuildId` plus a real directory),
   * so an id that names nothing is an error, never a silent marker.
   */
  softDelete(id: string): void {
    if (!isBuildId(id)) throw new Error(`invalid build id: ${JSON.stringify(id)}`)
    const markerPath = this.#trashMarkerPath(id)
    if (existsSync(markerPath)) return
    if (!this.#hasDirectory(id)) throw new Error(`unknown build: ${id}`)
    mkdirSync(join(this.root, TRASH_DIR), { recursive: true })
    const marker = { id, deletedAt: new Date().toISOString() }
    writeFileSync(markerPath, `${JSON.stringify(marker, null, '\t')}\n`)
    // Marker ops rescan DIRECTLY, not through the coalescing watch: the Linux flat-watch
    // fallback reports nothing inside `.trash`, and the caller must observe the new state.
    this.#scan()
  }

  /**
   * Removes the soft-delete marker, returning the build to the listing. An id with neither
   * a marker nor a directory is an error; a live build with no marker is already restored.
   */
  restore(id: string): void {
    if (!isBuildId(id)) throw new Error(`invalid build id: ${JSON.stringify(id)}`)
    const markerPath = this.#trashMarkerPath(id)
    if (existsSync(markerPath)) {
      unlinkSync(markerPath)
      this.#scan()
      return
    }
    if (!this.#hasDirectory(id)) throw new Error(`unknown build: ${id}`)
  }

  /**
   * Hard-deletes a build: the directory AND its marker. Only a trashed build (or one whose
   * directory is already gone) may be purged — a live build must be soft-deleted first.
   */
  purge(id: string): void {
    if (!isBuildId(id)) throw new Error(`invalid build id: ${JSON.stringify(id)}`)
    if (!existsSync(this.#trashMarkerPath(id)) && this.#hasDirectory(id)) throw new Error(`build is not trashed: ${id}`)
    rmSync(join(this.root, id), { recursive: true, force: true })
    rmSync(this.#trashMarkerPath(id), { force: true })
    this.#scan()
  }

  #baseUrl(port: number): string { return `http://127.0.0.1:${port}` }

  async #ensureListening(): Promise<number | null> {
    if (this.#port !== null) return this.#port
    this.#binding ??= this.#listen()
    return this.#binding
  }

  /**
   * Binds 127.0.0.1. The preferred port is honoured when free; if something already holds it we
   * bind an ephemeral one and LOG it — the desktop owns both ends of this URL, so a fallback the
   * caller learns about is safe, while a silent drift (the `5174` failure mode) is not.
   */
  async #listen(): Promise<number | null> {
    for (const candidate of [this.#preferredPort, 0]) {
      const server = createServer((request, response) => { void this.#handle(request, response) })
      server.keepAliveTimeout = 5_000
      const bound = await new Promise<number | null>((done) => {
        server.once('error', () => { done(null) })
        server.listen(candidate, '127.0.0.1', () => {
          const address = server.address()
          done(typeof address === 'object' && address !== null ? address.port : null)
        })
      })
      if (bound === null) {
        server.close()
        if (candidate === this.#preferredPort) {
          console.warn(`[vclaw-vizshow] preferred port ${this.#preferredPort} is taken; falling back to an ephemeral port`)
        }
        continue
      }
      this.#server = server
      this.#port = bound
      // The port is part of the snapshot, so a late bind is news to the renderer.
      this.#emit()
      return bound
    }
    console.warn('[vclaw-vizshow] could not bind a loopback port; VizShow URLs are unavailable')
    return null
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' }).end()
      return
    }
    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname)
    } catch {
      response.writeHead(400).end()
      return
    }

    // Root hub: the local build index plus the hosted gallery. It is a content page
    // in the same shell as a build, so it carries the shared topbar/drawer and the
    // same document policy. `start()` scans only when there is no cached build list.
    if (pathname === '/' || pathname === '') {
      if (this.#builds.length === 0) this.start()
      this.#sendChromeDocument(request, response, renderHubPage(this.#builds, { port: this.#port, identity: this.#identity() }), SHELL_DOCUMENT_CSP)
      return
    }

    // Reserved shell assets. Names come from a fixed map, never from the
    // filesystem, so this route can neither read a build nor leave the process.
    if (pathname.startsWith(SHELL_ASSET_PREFIX)) {
      const asset = SHELL_ASSETS[pathname.slice(SHELL_ASSET_PREFIX.length)]
      if (asset === undefined) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, {
        'content-type': asset.contentType,
        'content-length': Buffer.byteLength(asset.body),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      if (request.method === 'HEAD') { response.end(); return }
      response.end(asset.body)
      return
    }

    // Generated status page: a session's build exists but is not servable yet (staging,
    // non-"done" status, broken manifest) or the session has no build at all. Served here
    // instead of the artifact so the Browser pane explains the state rather than 404ing.
    const statusMatch = /^\/__status\/?(.*)$/.exec(pathname)
    if (statusMatch) {
      const requested = (statusMatch[1] ?? '').replace(/\/$/, '')
      const entry = requested ? this.scanAll().find((candidate) => candidate.id === requested) : undefined
      // A stale status URL for a build that has since finished must not strand the
      // pane on a "ready, reopen from the pill" page. Send the visitor to the build.
      if (entry?.status === 'done') {
        response.writeHead(302, {
          location: `/${encodeURIComponent(entry.id)}/`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        }).end()
        return
      }
      this.#sendChromeDocument(request, response, renderStatusPage(entry ?? null, requested || null, { port: this.#port, identity: this.#identity() }), STATUS_DOCUMENT_CSP)
      return
    }

    // Installed MiniApps: a shell index, its JSON variant, the slash redirects, and a
    // traversal-proof static server scoped to one package root. The index wears the
    // shared chrome; the package files themselves keep their raw routes and bytes.
    if (pathname === '/miniapps') {
      response.writeHead(301, { location: '/miniapps/' }).end()
      return
    }
    if (pathname === '/miniapps.json') {
      const body = JSON.stringify({ miniapps: await this.#miniApps() })
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      if (request.method === 'HEAD') { response.end(); return }
      response.end(body)
      return
    }
    if (pathname === '/miniapps/') {
      this.#sendChromeDocument(
        request,
        response,
        renderMiniAppsPage(await this.#miniApps(), { port: this.#port, identity: this.#identity() }),
        SHELL_DOCUMENT_CSP,
      )
      return
    }
    const miniAppDirRedirect = /^\/miniapps\/([^/]+)$/.exec(pathname)
    if (miniAppDirRedirect) {
      response.writeHead(301, { location: `/miniapps/${encodeURIComponent(miniAppDirRedirect[1])}/` }).end()
      return
    }
    const miniAppMatch = /^\/miniapps\/([^/]+)\/(.*)$/.exec(pathname)
    if (miniAppMatch) {
      await this.#serveMiniApp(request, response, miniAppMatch[1], miniAppMatch[2])
      return
    }

    // `/<build-id>/` is the SHELL (topbar + drawer + framed scene), not the artefact.
    // Every artefact URL keeps its old shape and bytes (`/<id>/<entry>`, assets, data);
    // only the bare directory now answers with chrome around the build.
    const buildMatch = /^\/([^/]+)\/?$/.exec(pathname)
    if (buildMatch && isBuildId(buildMatch[1])) {
      const id = buildMatch[1]
      // A soft-deleted build answers exactly like a missing directory: the bytes may still
      // sit under the root, but no URL resolves to them.
      if (this.#isTrashed(id)) {
        response.writeHead(404).end()
        return
      }
      const build = this.#servableBuild(id)
      if (build !== null) {
        this.#sendChromeDocument(request, response, this.#renderBuildShell(build, id), SHELL_DOCUMENT_CSP)
        return
      }
      if (!this.#hasDirectory(id)) {
        response.writeHead(404).end()
        return
      }
      // A directory that exists but is not servable: explain it in the same chrome
      // rather than drawing a shell around nothing.
      const entry = this.scanAll().find((candidate) => candidate.id === id) ?? null
      this.#sendChromeDocument(request, response, renderStatusPage(entry, id, { port: this.#port, identity: this.#identity() }), STATUS_DOCUMENT_CSP)
      return
    }

    // Artefact URLs under a soft-deleted build 404 too (same rule as the shell above);
    // the reserved routes have all been matched by now, so the first segment is a build id.
    const artefactMatch = /^\/([^/]+)\//.exec(pathname)
    if (artefactMatch && isBuildId(artefactMatch[1]) && this.#isTrashed(artefactMatch[1])) {
      response.writeHead(404).end()
      return
    }

    const resolved = this.#resolveRequestPath(request.url ?? '/')
    if (!resolved.ok) {
      response.writeHead(resolved.status).end()
      return
    }
    let target = resolved.path
    try {
      const stats = statSync(target)
      if (stats.isDirectory()) {
        target = join(target, 'index.html')
        if (!existsSync(target)) { response.writeHead(404).end(); return }
      }
      response.writeHead(200, {
        'content-type': mimeTypeFor(target),
        'content-length': statSync(target).size,
        'cache-control': 'no-store',
        // A build is untrusted content: no scripts may reach out. It may be framed by
        // its own origin only — that is how the shell wraps it; nothing else may frame it.
        'content-security-policy': ARTEFACT_CSP,
        'x-content-type-options': 'nosniff',
      })
      if (request.method === 'HEAD') { response.end(); return }
      createReadStream(target).on('error', () => { response.destroy() }).pipe(response)
    } catch {
      response.writeHead(404).end()
    }
  }

  /**
   * Shell and status documents share their chrome but not their style policy. The shell
   * admits inline styles (SHELL_DOCUMENT_CSP, ruling 2026-11-30) because the pane injects
   * a `<style>` hiding `.nav-theme`; the status page and the framed artefact stay strict.
   * Both documents admit exactly the two reserved assets and a same-origin frame; the
   * scene itself is served under the artefact policy (`frame-ancestors 'self'`), so an
   * untrusted build still cannot reach out even while wrapped.
   */
  #sendChromeDocument(request: IncomingMessage, response: ServerResponse, body: string, csp: string): void {
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
      // Ruling 2026-11-30 (docs/lanes/2026-11-30-rulings-post-batch-flags.md): the
      // shell document's `style-src 'unsafe-inline'` exists solely so the pane's
      // injected theme-hide style (`.nav-theme`) is not silently dropped. Never widen
      // this to the artefact or the status page.
      'content-security-policy': csp,
      'x-content-type-options': 'nosniff',
    })
    if (request.method === 'HEAD') { response.end(); return }
    response.end(body)
  }

  /** The shell around one servable build: the artefact is framed, never modified. */
  #renderBuildShell(manifest: VizshowBuild, id: string): string {
    // `base: './'` in the build means the entry's own assets resolve relative to the
    // document, so framing the entry at its RAW path keeps every reference working
    // exactly as it did when the pane loaded the artefact directly.
    const segments = manifest.entry.replace(/\\/g, '/').split('/').filter((segment) => segment !== '')
    return renderShellPage({
      buildId: id,
      title: manifest.prompt ?? `VizShow ${id}`,
      sceneUrl: `/${encodeURIComponent(id)}/${segments.map(encodeURIComponent).join('/')}`,
      statusPath: `/__status/${encodeURIComponent(id)}`,
      identity: this.#identity(),
      port: this.#port,
      content: '',
    })
  }

  /** The servable manifest for `id`, or null when the directory is absent or unfinished. */
  #servableBuild(id: string): VizshowBuild | null {
    const directory = join(this.root, id)
    let manifest: VizshowBuild | null
    try {
      manifest = parseBuildManifest(JSON.parse(this.#readFile(join(directory, 'BUILD.json'))), id)
    } catch {
      return null
    }
    if (!manifest || manifest.status !== BUILD_STATUS_DONE) return null
    if (!manifestIdMatchesDir(manifest, id) || !entryResolvesInside(directory, manifest.entry)) return null
    return manifest
  }

  #hasDirectory(id: string): boolean {
    try {
      return statSync(join(this.root, id)).isDirectory()
    } catch {
      return false
    }
  }

  #trashMarkerPath(id: string): string {
    return join(this.root, TRASH_DIR, `${id}.json`)
  }

  /** The parsed marker registry, id → deletedAt. An unreadable marker deletes nothing. */
  #readTrashMarkers(): Map<string, string> {
    let names: string[]
    try {
      names = this.#readdir(join(this.root, TRASH_DIR))
    } catch {
      return new Map()
    }
    const markers = new Map<string, string>()
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -'.json'.length)
      if (!isBuildId(id)) continue
      try {
        const marker = JSON.parse(this.#readFile(this.#trashMarkerPath(id))) as { id?: unknown; deletedAt?: unknown }
        if (marker.id === id && typeof marker.deletedAt === 'string') markers.set(id, marker.deletedAt)
      } catch {
        // Unreadable marker: treat the build as not trashed (the directory still serves).
      }
    }
    return markers
  }

  #isTrashed(id: string): boolean {
    return existsSync(this.#trashMarkerPath(id))
  }

  /**
   * A trashed build keeps its manifest fields (the directory is still on disk) plus the
   * marker's `deletedAt`; a build whose manifest is gone degrades to the bare identity.
   */
  #trashEntry(id: string, deletedAt: string): VizshowBuild {
    const directory = join(this.root, id)
    try {
      const manifest = parseBuildManifest(JSON.parse(this.#readFile(join(directory, 'BUILD.json'))), id)
      if (manifest && manifest.status === BUILD_STATUS_DONE && manifestIdMatchesDir(manifest, id) && entryResolvesInside(directory, manifest.entry)) {
        return { ...manifest, deletedAt }
      }
    } catch {
      // fall through to the bare entry
    }
    return { id, status: BUILD_STATUS_DONE, entry: DEFAULT_ENTRY, deletedAt }
  }

  /**
   * Traversal proof: resolve the URL to a path, then realpath it and require the REAL path to sit
   * inside the REAL root. Enforced after resolution, so `..`, `%2e%2e`, and symlinks are all
   * covered by the same check.
   */
  #resolveRequestPath(rawUrl: string): { ok: true; path: string } | { ok: false; status: number } {
    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(rawUrl, 'http://127.0.0.1').pathname)
    } catch {
      return { ok: false, status: 400 }
    }
    if (pathname.includes('\0')) return { ok: false, status: 400 }
    const relative = normalize(pathname).replace(/^([/\\])+/, '')
    // A leading separator after normalize means the path escaped; refuse rather than clamp.
    if (pathname.startsWith('//') || relative.includes('..')) return { ok: false, status: 403 }
    let rootReal: string
    try {
      rootReal = realpathSync(this.root)
    } catch {
      return { ok: false, status: 404 }
    }
    const candidate = resolve(rootReal, relative)
    let targetReal: string
    try {
      targetReal = realpathSync(candidate)
    } catch {
      return { ok: false, status: 404 }
    }
    if (targetReal !== rootReal && !targetReal.startsWith(`${rootReal}${sep}`)) return { ok: false, status: 403 }
    return { ok: true, path: targetReal }
  }

  /** Package roots, user installs first, then the copy shipped with the app. */
  async #miniAppRoots(): Promise<MiniAppRoot[]> {
    return miniappRoots({ bundled: await bundledMiniAppsRoot() })
  }

  /**
   * Serves one file from a resolved MiniApp. The name and manifest are validated first, then
   * the requested path is realpath-resolved and proven to sit inside THAT package's root —
   * `..`, encoded separators and symlinks cannot reach a sibling package or the home directory.
   */
  async #serveMiniApp(request: IncomingMessage, response: ServerResponse, name: string, rest: string): Promise<void> {
    if (!MINIAPP_NAME.test(name)) { response.writeHead(404).end(); return }
    const record = resolveMiniApp(name, await this.#miniAppRoots())
    if (record === null) { response.writeHead(404).end(); return }
    let rootReal: string
    try {
      rootReal = realpathSync(record.root)
    } catch {
      response.writeHead(404).end()
      return
    }
    const appRoot = realPathInside(rootReal, join(rootReal, name))
    const contentRoot = appRoot === null ? null : miniAppContentRoot(appRoot)
    const target = contentRoot === null ? null : miniAppFile(contentRoot, rest === '' ? 'index.html' : rest)
    if (target === null) { response.writeHead(404).end(); return }
    let size: number
    try {
      size = statSync(target).size
    } catch {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      'content-type': mimeTypeFor(target),
      'content-length': size,
      'cache-control': 'no-store',
      'content-security-policy': ARTEFACT_CSP,
      'x-content-type-options': 'nosniff',
    })
    if (request.method === 'HEAD') { response.end(); return }
    createReadStream(target).on('error', () => { response.destroy() }).pipe(response)
  }

  async stop(): Promise<void> {
    this.#stopped = true
    this.#listeners.clear()
    if (this.#rescanTimer) { clearTimeout(this.#rescanTimer); this.#rescanTimer = null }
    this.#watcher?.close()
    this.#watcher = null
    const server = this.#server
    this.#server = null
    this.#port = null
    this.#binding = null
    await new Promise<void>((resolveClose) => {
      if (!server) { resolveClose(); return }
      server.close(() => { resolveClose() })
      server.closeAllConnections?.()
    })
  }
}
