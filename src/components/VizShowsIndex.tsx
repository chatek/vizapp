import { Bookmark, Clock3, ExternalLink, Globe, Grid2x2, Layers, List, Monitor, Plus, RefreshCw, Search, Store } from 'lucide-react'
import type { CSSProperties, UIEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatRelative } from '@/lib/data'
import type { RegistryEligibleBuild, RegistryLink, RegistryLocalSubmitInput, RegistryLocalSubmitOutcome, RegistryState, SharedVizShow, VizshowBuild } from '@/types/api'
import { EmptyState, IconButton } from './ui'
import { VizShowsSubmitModal } from './VizShowsSubmitModal'

export type VizShowsTab = 'mine' | 'published' | 'shared'

export interface VizShowsIndexProps {
  /** Ready local builds, newest change first. */
  builds: VizshowBuild[]
  /** Local registry snapshot, when the main process exposes one. */
  registry?: RegistryState | null
  /** A sync is in flight; disables the per-row Sync buttons. */
  syncPending?: boolean
  /** Opens a build's raw artefact in the in-app Browser focus frame. */
  onOpen(buildId: string): void
  /** Opens a published registry link on the hosted play surface. */
  onOpenPublished?(ulid: string, title: string): void
  /** Opens a VizShow another member shared with this account. */
  onOpenShared?(ulid: string, title: string): void
  /** VizShows other members shared with the signed-in account (snapshot display projection). */
  shared?: SharedVizShow[]
  /** Sign-in state behind the shared list; absent before the first snapshot arrives. */
  sharedAuth?: 'ok' | 'signed_out' | 'error'
  /** Optional: opens a build outside the app (the caller resolves the loopback URL). */
  onOpenExternal?(buildId: string): void
  /** Uploads eligible local builds as registry drafts, then refreshes the snapshot. */
  onSync?(): void | Promise<unknown>
  /** Submits one ready local build for curator approval. */
  onSubmitLocal?(input: RegistryLocalSubmitInput): Promise<RegistryLocalSubmitOutcome>
  /** Starts a fresh session (Create mode). */
  onCreate?(): void
  /** Opens the hosted web surface (Create / Manage modes). */
  onOpenWeb?(): void
  /** Opens this desktop's local VizMaster app (Create / Manage modes). */
  onOpenLocalApp?(): void
  /** Opens the hosted gallery (Manage mode). */
  onOpenHosted?(): void
  /** Renders inside the inspector pane: no page max-width, tighter card grid. */
  compact?: boolean
}

const TAB_OPTIONS: Array<{ value: VizShowsTab; label: string }> = [
  { value: 'mine', label: 'Mine' },
  { value: 'published', label: 'Published' },
  { value: 'shared', label: 'Shared' },
]

type VizShowsMode = 'browse' | 'create' | 'manage'

const MODE_OPTIONS: Array<{ value: VizShowsMode; label: string }> = [
  { value: 'browse', label: 'Browse' },
  { value: 'create', label: 'Create' },
  { value: 'manage', label: 'Manage' },
]

type SyncBadge = 'local' | 'draft' | 'submitted' | 'published' | 'auth_required' | 'conflict'
type ShelfView = 'cards' | 'list'
type VizSource = 'local' | 'published' | 'shared'

const SHELF_VIEW_KEY = 'prime-work.vizshows-view'
const PINNED_KEY = 'prime-work.vizshows-pinned'
const SURFACE_KEY = 'prime-work.vizshows-surface.v1'
const FOCUS_KEY = 'prime-work.vizshows-focus.v1'

const MODE_VALUES: readonly VizShowsMode[] = ['browse', 'create', 'manage']
const TAB_VALUES: readonly VizShowsTab[] = ['mine', 'published', 'shared']

interface SurfaceState {
  mode: VizShowsMode
  tab: VizShowsTab
  query: string
  scrollTop: number
}

const readShelfView = (): ShelfView => {
  try {
    return window.localStorage.getItem(SHELF_VIEW_KEY) === 'list' ? 'list' : 'cards'
  } catch {
    return 'cards'
  }
}

const readPinned = (): Set<string> => {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(PINNED_KEY) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [])
  } catch {
    return new Set()
  }
}

/** Surface state lives in sessionStorage: it survives the focus canvas, not a full restart. */
const readSurface = (): SurfaceState => {
  const fallback: SurfaceState = { mode: 'browse', tab: 'mine', query: '', scrollTop: 0 }
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(SURFACE_KEY) ?? 'null')
    if (typeof parsed !== 'object' || parsed === null) return fallback
    const raw = parsed as Record<string, unknown>
    return {
      mode: MODE_VALUES.includes(raw.mode as VizShowsMode) ? raw.mode as VizShowsMode : fallback.mode,
      tab: TAB_VALUES.includes(raw.tab as VizShowsTab) ? raw.tab as VizShowsTab : fallback.tab,
      query: typeof raw.query === 'string' ? raw.query : fallback.query,
      scrollTop: typeof raw.scrollTop === 'number' && Number.isFinite(raw.scrollTop) && raw.scrollTop > 0 ? raw.scrollTop : 0,
    }
  } catch {
    return fallback
  }
}

const writeSurface = (state: SurfaceState): void => {
  try { window.sessionStorage.setItem(SURFACE_KEY, JSON.stringify(state)) } catch { /* storage may be unavailable */ }
}

/** Event used by the composer's VizShow pill: open the existing VizShows tab in Browse. */
export const VIZSHOWS_BROWSE_EVENT = 'prime:vizshows-browse'

/** Persist Browse for the next mount and nudge a mounted surface immediately. */
export function requestVizShowsBrowse(): void {
  writeSurface({ ...readSurface(), mode: 'browse' })
  try { window.dispatchEvent(new Event(VIZSHOWS_BROWSE_EVENT)) } catch { /* no window */ }
}

const readFocusKey = (): string | null => {
  try {
    const key = window.sessionStorage.getItem(FOCUS_KEY)
    return key ? key : null
  } catch {
    return null
  }
}

const writeFocusKey = (cardKey: string): void => {
  try { window.sessionStorage.setItem(FOCUS_KEY, cardKey) } catch { /* storage may be unavailable */ }
}

/** Stable hue pair per build: the card art is derived, never an image asset. */
const hashString = (value: string): number => {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

const artVars = (seed: string): CSSProperties => {
  const hash = hashString(seed)
  return {
    '--viz-hue': `${hash % 360}`,
    '--viz-hue-2': `${(hash * 7 + 43) % 360}`,
  } as CSSProperties
}

const sourceLabel: Record<VizSource, string> = { local: 'Local', published: 'Published', shared: 'Shared' }
const buildTitle = (build: VizshowBuild): string => build.prompt?.trim() || build.id

interface ShelfCardProps {
  cardKey: string
  seed: string
  title: string
  subtitle: string
  kind: string
  source: VizSource
  badge: SyncBadge | 'shared'
  pinned: boolean
  onOpen(): void
  onTogglePin(): void
  onSubmit?(): void
}

function ShelfCard({ cardKey, seed, title, subtitle, kind, source, badge, pinned, onOpen, onTogglePin, onSubmit }: ShelfCardProps) {
  return <article className={`viz-card${pinned ? ' is-saved' : ''}`} data-viz-card={cardKey}>
    <button type="button" className="viz-card__open" aria-label={`Open ${title}`} title={subtitle} onClick={onOpen}>
      <span className={`viz-card__art viz-card__art--${kind}`} style={artVars(seed)} aria-hidden="true" />
      <span className="viz-card__body">
        <span className="viz-card__title">{title}</span>
        <span className="viz-card__meta">
          <span className={`viz-card__source viz-card__source--${source}`}>{sourceLabel[source]}</span>
          <span className={`viz-card__sync viz-card__sync--${badge}`}>{badge.replace('_', ' ')}</span>
          {kind !== 'unknown' ? <span className="viz-card__kind">{kind}</span> : null}
        </span>
        <span className="viz-card__id">{subtitle}</span>
      </span>
    </button>
    <span className="viz-card__actions">
      <button type="button" className="viz-card__action" onClick={onOpen}>
        <ExternalLink size={12} /> Open
      </button>
      <button
        type="button"
        className={`viz-card__action${pinned ? ' is-saved' : ''}`}
        aria-pressed={pinned}
        aria-label={`${pinned ? 'Unsave' : 'Save'} ${title}`}
        onClick={onTogglePin}
      >
        <Bookmark size={12} fill={pinned ? 'currentColor' : 'none'} /> {pinned ? 'Saved' : 'Save'}
      </button>
      {onSubmit ? (
        <button type="button" className="viz-card__action" onClick={onSubmit}>
          Submit for review
        </button>
      ) : null}
    </span>
    {pinned ? <span className="viz-card__pin" aria-hidden="true"><Bookmark size={11} fill="currentColor" /></span> : null}
  </article>
}

/**
 * The local VizShows index: the builds this desktop has produced, plus the registry links the
 * sync service has recorded. It stays honest off-line: without a registry bridge every row is
 * `local` and the Published tab explains that sharing needs a sign-in. Every row navigates
 * through the caller's resolver; this component never composes a loopback URL itself.
 *
 * Decks are local authoring artefacts and are never synced: a build that carries an intent of
 * kind `deck` renders its kind but no Sync button, exactly like an unregistered build renders
 * `unknown`.
 */
export function VizShowsIndex({
  builds,
  registry,
  syncPending = false,
  onOpen,
  onOpenPublished,
  onOpenShared,
  shared,
  sharedAuth,
  onOpenExternal,
  onSync,
  onSubmitLocal,
  onCreate,
  onOpenWeb,
  onOpenLocalApp,
  onOpenHosted,
  compact = false,
}: VizShowsIndexProps) {
  const [restored] = useState(readSurface)
  const [mode, setMode] = useState<VizShowsMode>(restored.mode)
  const [tab, setTab] = useState<VizShowsTab>(restored.tab)
  const [query, setQuery] = useState(restored.query)
  const [view, setView] = useState<ShelfView>(readShelfView)
  const [pinned, setPinned] = useState<Set<string>>(readPinned)
  const [focusKey] = useState(readFocusKey)
  const [submitBuild, setSubmitBuild] = useState<VizshowBuild | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const browseScrollRef = useRef(restored.scrollTop)
  const focusDoneRef = useRef(false)
  const normalized = query.trim().toLowerCase()
  const mine = useMemo(
    () => builds.filter((build) => !normalized || `${build.prompt ?? ''} ${build.id}`.toLowerCase().includes(normalized)),
    [builds, normalized],
  )

  useEffect(() => {
    try { window.localStorage.setItem(SHELF_VIEW_KEY, view) } catch { /* storage may be unavailable */ }
  }, [view])

  useEffect(() => {
    const onBrowse = () => setMode('browse')
    window.addEventListener(VIZSHOWS_BROWSE_EVENT, onBrowse)
    return () => window.removeEventListener(VIZSHOWS_BROWSE_EVENT, onBrowse)
  }, [])

  useEffect(() => {
    writeSurface({ mode, tab, query, scrollTop: browseScrollRef.current })
  }, [mode, tab, query])

  // The first frame lets the restored tab and filters lay out; keep trying
  // until the scroll height can hold the saved offset so it is not clamped.
  // Reapplied when Browse comes back.
  useEffect(() => {
    if (mode !== 'browse') return
    const root = rootRef.current
    const target = browseScrollRef.current
    if (!root || target <= 0) return
    let frame = 0
    let attempts = 0
    const apply = () => {
      if (root.scrollHeight - root.clientHeight >= target) {
        root.scrollTop = target
        return
      }
      attempts += 1
      if (attempts < 30) frame = window.requestAnimationFrame(apply)
    }
    frame = window.requestAnimationFrame(apply)
    return () => window.cancelAnimationFrame(frame)
  }, [mode])

  // A remount after the focus canvas is a return to this shelf: focus the card
  // that was opened, once, without disturbing the restored scroll position.
  useEffect(() => {
    if (focusKey === null || focusDoneRef.current) return
    let frame = 0
    let attempts = 0
    const attempt = () => {
      const root = rootRef.current
      if (root) {
        for (const element of root.querySelectorAll<HTMLElement>('[data-viz-card]')) {
          if (element.dataset.vizCard !== focusKey) continue
          const control = element.querySelector<HTMLElement>('button') ?? element
          focusDoneRef.current = true
          control.focus({ preventScroll: true })
          return
        }
      }
      attempts += 1
      if (attempts < 30) frame = window.requestAnimationFrame(attempt)
    }
    frame = window.requestAnimationFrame(attempt)
    return () => window.cancelAnimationFrame(frame)
  }, [focusKey])

  const togglePin = (key: string) => {
    setPinned((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      try { window.localStorage.setItem(PINNED_KEY, JSON.stringify([...next])) } catch { /* storage may be unavailable */ }
      return next
    })
  }

  const links = useMemo(() => registry?.links ?? [], [registry?.links])
  const linkByBuild = useMemo(() => {
    const map = new Map<string, RegistryLink>()
    for (const link of links) map.set(link.buildId, link)
    return map
  }, [links])
  const eligibleByBuild = useMemo(() => {
    const map = new Map<string, RegistryEligibleBuild>()
    // `eligible` is an object list; a bare id (an older shape) still renders as unknown kind.
    for (const raw of (registry?.eligible ?? []) as Array<RegistryEligibleBuild | string>) {
      const entry: RegistryEligibleBuild = typeof raw === 'string' ? { buildId: raw, kind: 'unknown' } : raw
      map.set(entry.buildId, entry)
    }
    return map
  }, [registry?.eligible])
  const authRequired = registry?.authRequired === true
  const linkHasConflict = (link: RegistryLink | undefined): boolean =>
    link !== undefined && link.conflict !== undefined && link.conflict !== null
  const canSubmitBuild = (buildId: string): boolean => {
    if (onSubmitLocal === undefined) return false
    const link = linkByBuild.get(buildId)
    if (link === undefined || linkHasConflict(link)) return true
    return link.status !== 'submitted' && link.status !== 'published'
  }

  const badgeFor = (build: VizshowBuild): SyncBadge => {
    const link = linkByBuild.get(build.id)
    if (link !== undefined) {
      if (linkHasConflict(link)) return 'conflict'
      return link.status
    }
    if (eligibleByBuild.has(build.id) && authRequired) return 'auth_required'
    return 'local'
  }

  const openPublished = (ulid: string, title: string, localBuildId?: string) => {
    if (onOpenPublished) onOpenPublished(ulid, title)
    else if (localBuildId) onOpen(localBuildId)
  }
  const sharedShows = useMemo(() => shared ?? [], [shared])
  const openShared = (show: SharedVizShow) => {
    if (onOpenShared) onOpenShared(show.id, show.title)
    else openPublished(show.id, show.title)
  }

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    if (mode !== 'browse') return
    const scrollTop = event.currentTarget.scrollTop
    browseScrollRef.current = scrollTop
    writeSurface({ mode, tab, query, scrollTop })
  }

  /** Remember which card was opened so the remounted shelf can restore focus. */
  const openCard = (cardKey: string, action: () => void) => {
    writeFocusKey(cardKey)
    action()
  }

  const viewToggle = <div className="segmented viz-view-toggle" role="group" aria-label="Shelf layout">
    <button
      type="button"
      className={view === 'cards' ? 'is-active' : ''}
      aria-pressed={view === 'cards'}
      aria-label="Card view"
      title="Card view"
      onClick={() => setView('cards')}
    >
      <Grid2x2 size={13} /><span className="sr-only">Card view</span>
    </button>
    <button
      type="button"
      className={view === 'list' ? 'is-active' : ''}
      aria-pressed={view === 'list'}
      aria-label="List view"
      title="List view"
      onClick={() => setView('list')}
    >
      <List size={13} /><span className="sr-only">List view</span>
    </button>
  </div>

  return <div ref={rootRef} onScroll={onScroll} className={`page scroll-area${compact ? ' vizshows-panel' : ''}`}>
    <div className="page-container">
      <nav className="vizshows-mode-nav" aria-label="VizShows sections">
        {MODE_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            className={`vizshows-mode-btn${mode === option.value ? ' is-active' : ''}`}
            aria-current={mode === option.value ? 'page' : undefined}
            onClick={() => setMode(option.value)}
          >
            {option.label}
          </button>
        ))}
      </nav>
      <header className="page-header">
        <div>
          <h1>VizShows</h1>
          <p>Interactive builds made on this desktop. Open one in the focus canvas, or submit it for curator review.</p>
        </div>
      </header>
      {mode === 'browse' ? (<>
      <div className="page-tools">
        <div className="segmented" role="tablist" aria-label="VizShows catalog">
          {TAB_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={tab === option.value}
              className={tab === option.value ? 'is-active' : ''}
              onClick={() => setTab(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <div className="viz-tools__right">
          {tab === 'mine' ? (
            <label className="page-search page-search--small">
              <Search size={13} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search local builds"
                aria-label="Search local VizShow builds"
              />
            </label>
          ) : <span className="viz-tools__hint">Catalog</span>}
          {viewToggle}
        </div>
      </div>
      <div role="tabpanel" aria-label={TAB_OPTIONS.find((option) => option.value === tab)?.label}>
      {tab === 'mine' ? (
        builds.length === 0 ? (
          <EmptyState icon={<Layers size={24} />} title="No local VizShows yet">
            Builds appear here after a prompt produces a finished VizShow.
          </EmptyState>
        ) : mine.length === 0 ? (
          <EmptyState icon={<Search size={24} />} title="No matching builds">
            Try a different prompt or build id.
          </EmptyState>
        ) : view === 'cards' ? (
          <ul className="viz-shelf" aria-label="Local VizShow builds">
            {mine.map((build) => {
              const title = buildTitle(build)
              const badge = badgeFor(build)
              const kind = build.intent?.kind ?? eligibleByBuild.get(build.id)?.kind ?? 'unknown'
              const source: VizSource = badge === 'published' ? 'published' : 'local'
              return <li key={build.id}>
                <ShelfCard
                  cardKey={build.id}
                  seed={`${kind}:${build.id}`}
                  title={title}
                  subtitle={build.id}
                  kind={kind}
                  source={source}
                  badge={badge}
                  pinned={pinned.has(build.id)}
                  onOpen={() => openCard(build.id, () => { void onOpen(build.id) })}
                  onTogglePin={() => togglePin(build.id)}
                  onSubmit={canSubmitBuild(build.id) ? () => setSubmitBuild(build) : undefined}
                />
              </li>
            })}
          </ul>
        ) : (
          <ul className="activity-list" style={{ margin: 0, padding: 0, listStyle: 'none' }} aria-label="Local VizShow builds">
            {mine.map((build) => {
              const title = buildTitle(build)
              const badge = badgeFor(build)
              const kind = build.intent?.kind ?? eligibleByBuild.get(build.id)?.kind ?? 'unknown'
              const link = linkByBuild.get(build.id)
              const canSync = kind !== 'deck' && kind !== 'unknown' && eligibleByBuild.has(build.id) && onSync !== undefined && (link === undefined || linkHasConflict(link))
              return <li key={build.id} className="activity-row" data-viz-card={build.id}>
                <button
                  type="button"
                  className="activity-row__main"
                  aria-label={`Open ${title}`}
                  title={build.id}
                  onClick={() => openCard(build.id, () => { void onOpen(build.id) })}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return
                    event.preventDefault()
                    openCard(build.id, () => { void onOpen(build.id) })
                  }}
                >
                  <span className="activity-icon activity-icon--complete" aria-hidden="true"><Layers size={15} /></span>
                  <span className="activity-main">
                    <span>
                      <strong>{title}</strong>
                      <span className="activity-status" title="Build kind">{kind}</span>
                      <span className="activity-status" title="Registry sync state">{badge}</span>
                    </span>
                    <small>{build.id}</small>
                    <span>
                      <span>{build.id.length <= 18 ? build.id : `…${build.id.slice(-16)}`}</span>
                      <span><Clock3 size={11} />{formatRelative(build.createdAt) || 'Unknown time'}</span>
                      {link ? <span title={link.ulid}>Registry id {link.ulid.length <= 12 ? link.ulid : `…${link.ulid.slice(-10)}`}</span> : null}
                    </span>
                  </span>
                </button>
                {canSync ? (
                  <button
                    type="button"
                    className="button button--compact button--quiet"
                    disabled={syncPending}
                    aria-label={`Sync ${title} to the registry`}
                    onClick={() => { void onSync?.() }}
                  >
                    <RefreshCw size={12} className={syncPending ? 'spin' : undefined} /> Sync
                  </button>
                ) : null}
                {canSubmitBuild(build.id) ? (
                  <button type="button" className="button button--compact button--quiet" aria-label={`Submit ${title} for review`} onClick={() => setSubmitBuild(build)}>
                    Submit for review
                  </button>
                ) : null}
                {onOpenExternal ? (
                  <IconButton label={`Open ${title} in the system browser`} onClick={() => { void onOpenExternal?.(build.id) }}>
                    <ExternalLink size={14} />
                  </IconButton>
                ) : null}
              </li>
            })}
          </ul>
        )
      ) : tab === 'published' ? (
        links.length === 0 ? (
          <EmptyState icon={<Layers size={24} />} title={authRequired ? 'Sign in to share / sync' : 'Nothing synced yet'}>
            {authRequired
                      ? 'Sign in to share / sync: the registry needs a session before this desktop can upload builds. Sign in, then press Sync or Submit for review.'
                      : 'No builds have been submitted yet. Use Submit for review on any ready local build to send it for curator approval; Sync creates a private draft for builds with a render intent.'}
          </EmptyState>
        ) : view === 'cards' ? (
          <ul className="viz-shelf" aria-label="Registry links">
            {links.map((link) => {
              const local = builds.find((build) => build.id === link.buildId)
              const title = local ? buildTitle(local) : link.buildId
              const kind = local?.intent?.kind ?? eligibleByBuild.get(link.buildId)?.kind ?? 'unknown'
              const badge: SyncBadge = linkHasConflict(link) ? 'conflict' : link.status
              return <li key={link.buildId}>
                <ShelfCard
                  cardKey={`ulid:${link.ulid}`}
                  seed={`${kind}:${link.ulid}`}
                  title={title}
                  subtitle={link.ulid}
                  kind={kind}
                  source="published"
                  badge={badge}
                  pinned={pinned.has(`ulid:${link.ulid}`)}
                  onOpen={() => openCard(`ulid:${link.ulid}`, () => openPublished(link.ulid, title, local?.id))}
                  onTogglePin={() => togglePin(`ulid:${link.ulid}`)}
                />
              </li>
            })}
          </ul>
        ) : (
          <ul className="activity-list" style={{ margin: 0, padding: 0, listStyle: 'none' }} aria-label="Registry links">
            {links.map((link) => {
              const local = builds.find((build) => build.id === link.buildId)
              const title = local ? buildTitle(local) : link.buildId
              return <li key={link.buildId} className="activity-row" data-viz-card={`ulid:${link.ulid}`}>
                <button
                  type="button"
                  className="activity-row__main"
                  aria-label={`Open published build ${title}`}
                  onClick={() => openCard(`ulid:${link.ulid}`, () => openPublished(link.ulid, title, local?.id))}
                >
                  <span className="activity-icon activity-icon--complete" aria-hidden="true"><Layers size={15} /></span>
                  <span className="activity-main">
                    <span>
                      <strong>{title}</strong>
                      <span className="activity-status" title="Registry status">{linkHasConflict(link) ? 'conflict' : link.status}</span>
                    </span>
                    <small>{link.ulid}</small>
                  </span>
                </button>
              </li>
            })}
          </ul>
        )
      ) : (
        sharedAuth === 'signed_out' ? (
          <EmptyState icon={<Layers size={24} />} title="Sign in to see shared VizShows">
            Shares from other members need a registry session. Sign in on the Published tab, then come back — everything shared with your account appears here.
          </EmptyState>
        ) : sharedAuth === 'error' ? (
          <EmptyState icon={<Layers size={24} />} title="Could not load shared VizShows">
            The registry could not be reached. Check the connection and try again — the list returns once the registry answers.
          </EmptyState>
        ) : sharedShows.length === 0 ? (
          <EmptyState icon={<Layers size={24} />} title="Nothing shared with you yet">
            Shares from other members appear here.
          </EmptyState>
        ) : view === 'cards' ? (
          <ul className="viz-shelf" aria-label="VizShows shared with you">
            {sharedShows.map((show) => {
              return <li key={show.id}>
                <ShelfCard
                  cardKey={`shared:${show.id}`}
                  seed={`${show.kind}:${show.id}`}
                  title={show.title}
                  subtitle={show.blurb || show.id}
                  kind={show.kind}
                  source="shared"
                  badge="shared"
                  pinned={pinned.has(`shared:${show.id}`)}
                  onOpen={() => openCard(`shared:${show.id}`, () => openShared(show))}
                  onTogglePin={() => togglePin(`shared:${show.id}`)}
                />
              </li>
            })}
          </ul>
        ) : (
          <ul className="activity-list" style={{ margin: 0, padding: 0, listStyle: 'none' }} aria-label="VizShows shared with you">
            {sharedShows.map((show) => {
              return <li key={show.id} className="activity-row" data-viz-card={`shared:${show.id}`}>
                <button
                  type="button"
                  className="activity-row__main"
                  aria-label={`Open shared VizShow ${show.title}`}
                  onClick={() => openCard(`shared:${show.id}`, () => openShared(show))}
                >
                  <span className="activity-icon activity-icon--complete" aria-hidden="true"><Layers size={15} /></span>
                  <span className="activity-main">
                    <span>
                      <strong>{show.title}</strong>
                      <span className="activity-status" title="Shared by another member">Members-only</span>
                      <span className="activity-status" title="Show kind">{show.kind}</span>
                    </span>
                    <small>{show.blurb || show.id}</small>
                    <span>
                      <span>{show.id.length <= 18 ? show.id : `…${show.id.slice(-16)}`}</span>
                      <span><Clock3 size={11} />{formatRelative(show.updatedAt) || 'Unknown time'}</span>
                      <span title="Granted">Shared {formatRelative(show.grantedAt) || 'recently'}</span>
                    </span>
                  </span>
                </button>
              </li>
            })}
          </ul>
        )
      )}
      </div>
      </>) : mode === 'create' ? (
        <section className="vizshows-section" aria-labelledby="vizshows-create-title">
          <h2 className="vizshows-section__title" id="vizshows-create-title">Create a VizShow</h2>
          <p className="vizshows-section__copy">Start a session, or open the surfaces that build and preview VizShows.</p>
          <div className="vizshows-actions">
            <button
              type="button"
              className="vizshows-action vizshows-action--primary"
              disabled={!onCreate}
              onClick={() => { onCreate?.() }}
            >
              <span className="vizshows-action__icon" aria-hidden="true"><Plus size={15} /></span>
              <span className="vizshows-action__text">
                <strong>New session</strong>
                <small>Start a prompt that produces a VizShow.</small>
              </span>
            </button>
            {onOpenLocalApp ? (
              <button type="button" className="vizshows-action" onClick={() => { onOpenLocalApp() }}>
                <span className="vizshows-action__icon" aria-hidden="true"><Monitor size={15} /></span>
                <span className="vizshows-action__text">
                  <strong>Open local app</strong>
                  <small>Work in this desktop's VizMaster app.</small>
                </span>
              </button>
            ) : null}
            {onOpenWeb ? (
              <button type="button" className="vizshows-action" onClick={() => { onOpenWeb() }}>
                <span className="vizshows-action__icon" aria-hidden="true"><Globe size={15} /></span>
                <span className="vizshows-action__text">
                  <strong>Open web</strong>
                  <small>Open the hosted VizShows entry.</small>
                </span>
              </button>
            ) : null}
          </div>
        </section>
      ) : (
        <section className="vizshows-section" aria-labelledby="vizshows-manage-title">
          <h2 className="vizshows-section__title" id="vizshows-manage-title">Manage registry</h2>
          <p className="vizshows-section__copy">Sync local builds as drafts, submit ready builds for review, and open the hosted surfaces.</p>
          <dl className="vizshows-status">
            <div className="vizshows-status__row">
              <dt>Last sync</dt>
              <dd>{registry?.lastSyncedAt ? formatRelative(registry.lastSyncedAt) || 'Unknown' : 'Never'}</dd>
            </div>
            <div className="vizshows-status__row">
              <dt>Session</dt>
              <dd>{registry?.authRequired ? 'Sign-in required' : registry ? 'Available' : 'No registry snapshot'}</dd>
            </div>
            {registry?.error ? (
              <div className="vizshows-status__row vizshows-status__row--error">
                <dt>Error</dt>
                <dd>{registry.error}</dd>
              </div>
            ) : null}
          </dl>
          <div className="vizshows-actions">
            {onSync ? (
              <button
                type="button"
                className="vizshows-action vizshows-action--primary"
                disabled={syncPending}
                onClick={() => { void onSync() }}
              >
                <span className="vizshows-action__icon" aria-hidden="true"><RefreshCw size={15} className={syncPending ? 'spin' : undefined} /></span>
                <span className="vizshows-action__text">
                  <strong>Sync registry</strong>
                  <small>{syncPending ? 'Syncing…' : 'Upload eligible builds as drafts.'}</small>
                </span>
              </button>
            ) : null}
            {onOpenWeb ? (
              <button type="button" className="vizshows-action" onClick={() => { onOpenWeb() }}>
                <span className="vizshows-action__icon" aria-hidden="true"><Globe size={15} /></span>
                <span className="vizshows-action__text">
                  <strong>Open web</strong>
                  <small>Open the hosted VizShows entry.</small>
                </span>
              </button>
            ) : null}
            {onOpenHosted ? (
              <button type="button" className="vizshows-action" onClick={() => { onOpenHosted() }}>
                <span className="vizshows-action__icon" aria-hidden="true"><Store size={15} /></span>
                <span className="vizshows-action__text">
                  <strong>Open hosted gallery</strong>
                  <small>Browse published shows in the hosted gallery.</small>
                </span>
              </button>
            ) : null}
            {onOpenLocalApp ? (
              <button type="button" className="vizshows-action" onClick={() => { onOpenLocalApp() }}>
                <span className="vizshows-action__icon" aria-hidden="true"><Monitor size={15} /></span>
                <span className="vizshows-action__text">
                  <strong>Open local app</strong>
                  <small>Work in this desktop's VizMaster app.</small>
                </span>
              </button>
            ) : null}
          </div>
        </section>
      )}
      {submitBuild !== null && onSubmitLocal !== undefined ? (
        <VizShowsSubmitModal build={submitBuild} link={linkByBuild.get(submitBuild.id)} onClose={() => setSubmitBuild(null)} onSubmit={onSubmitLocal} />
      ) : null}
    </div>
  </div>
}
