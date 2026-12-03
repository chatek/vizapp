import { Clock3, ExternalLink, Layers, RefreshCw, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { RegistryEligibleBuild, RegistryLink, RegistryState, VizshowBuild } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { EmptyState, IconButton } from './ui'

export type VizShowsTab = 'mine' | 'published' | 'public'

export interface VizShowsIndexProps {
  /** Ready local builds, newest change first. */
  builds: VizshowBuild[]
  /** Local registry snapshot, when the main process exposes one. */
  registry?: RegistryState | null
  /** A sync is in flight; disables the per-row Sync buttons. */
  syncPending?: boolean
  /** Opens a build in the in-app Browser inspector. */
  onOpen(buildId: string): void
  /** Optional: opens a build outside the app (the caller resolves the loopback URL). */
  onOpenExternal?(buildId: string): void
  /** Uploads eligible local builds as registry drafts, then refreshes the snapshot. */
  onSync?(): void | Promise<unknown>
}

const TAB_OPTIONS: Array<{ value: VizShowsTab; label: string }> = [
  { value: 'mine', label: 'Mine' },
  { value: 'published', label: 'Published' },
  { value: 'public', label: 'Public' },
]

type SyncBadge = 'local' | 'draft' | 'submitted' | 'published' | 'auth_required' | 'conflict'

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
  onOpenExternal,
  onSync,
}: VizShowsIndexProps) {
  const [tab, setTab] = useState<VizShowsTab>('mine')
  const [query, setQuery] = useState('')
  const normalized = query.trim().toLowerCase()
  const mine = useMemo(
    () => builds.filter((build) => !normalized || `${build.prompt ?? ''} ${build.id}`.toLowerCase().includes(normalized)),
    [builds, normalized],
  )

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

  const badgeFor = (build: VizshowBuild): SyncBadge => {
    const link = linkByBuild.get(build.id)
    if (link !== undefined) {
      if (linkHasConflict(link)) return 'conflict'
      return link.status
    }
    if (eligibleByBuild.has(build.id) && authRequired) return 'auth_required'
    return 'local'
  }
  return <div className="page scroll-area">
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>VizShows</h1>
          <p>Interactive builds made on this desktop. Open one in the Browser pane; sync shares it as a registry draft.</p>
        </div>
      </header>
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
        ) : <span>Catalog</span>}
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
        ) : (
          <ul className="activity-list" style={{ margin: 0, padding: 0, listStyle: 'none' }} aria-label="Local VizShow builds">
            {mine.map((build) => {
              const title = build.prompt?.trim() || build.id
              const badge = badgeFor(build)
              const kind = build.intent?.kind ?? eligibleByBuild.get(build.id)?.kind ?? 'unknown'
              const link = linkByBuild.get(build.id)
              const canSync = kind !== 'deck' && kind !== 'unknown' && eligibleByBuild.has(build.id) && onSync !== undefined && (link === undefined || linkHasConflict(link))
              return <li key={build.id} className="activity-row">
                <button
                  type="button"
                  className="activity-row__main"
                  aria-label={`Open ${title}`}
                  title={build.id}
                  onClick={() => { void onOpen(build.id) }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return
                    event.preventDefault()
                    void onOpen(build.id)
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
              ? 'Sign in to share / sync: the registry needs a session before this desktop can upload builds. Sign in, then press Sync on a build.'
              : 'No builds have been synced yet. Press Sync on a build with a render intent to create its private registry draft — sign in to share / sync when the registry asks for a session.'}
          </EmptyState>
        ) : (
          <ul className="activity-list" style={{ margin: 0, padding: 0, listStyle: 'none' }} aria-label="Registry links">
            {links.map((link) => {
              const local = builds.some((build) => build.id === link.buildId)
              return <li key={link.buildId} className="activity-row">
                {local ? (
                  <button
                    type="button"
                    className="activity-row__main"
                    aria-label={`Open synced build ${link.buildId}`}
                    onClick={() => { void onOpen(link.buildId) }}
                  >
                    <span className="activity-icon activity-icon--complete" aria-hidden="true"><Layers size={15} /></span>
                    <span className="activity-main">
                      <span>
                        <strong>{link.buildId}</strong>
                        <span className="activity-status" title="Registry status">{linkHasConflict(link) ? 'conflict' : link.status}</span>
                      </span>
                      <small>{link.ulid}</small>
                    </span>
                  </button>
                ) : (
                  <span className="activity-row__main">
                    <span className="activity-icon activity-icon--complete" aria-hidden="true"><Layers size={15} /></span>
                    <span className="activity-main">
                      <span>
                        <strong>{link.buildId}</strong>
                        <span className="activity-status" title="Registry status">{linkHasConflict(link) ? 'conflict' : link.status}</span>
                      </span>
                      <small>{link.ulid}</small>
                    </span>
                  </span>
                )}
              </li>
            })}
          </ul>
        )
      ) : (
        <EmptyState icon={<Layers size={24} />} title="No public catalog yet">
          Hosted catalog connects in the sync sprint
        </EmptyState>
      )}
      </div>
    </div>
  </div>
}
