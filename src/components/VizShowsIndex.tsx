import { Clock3, ExternalLink, Layers, Search } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { VizshowBuild } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { EmptyState, IconButton } from './ui'

export type VizShowsTab = 'mine' | 'published' | 'public'

export interface VizShowsIndexProps {
  /** Ready local builds, newest change first. */
  builds: VizshowBuild[]
  /** Opens a build in the in-app Browser inspector. */
  onOpen(buildId: string): void
  /** Optional: opens a build outside the app (the caller resolves the loopback URL). */
  onOpenExternal?(buildId: string): void
}

const TAB_OPTIONS: Array<{ value: VizShowsTab; label: string }> = [
  { value: 'mine', label: 'Mine' },
  { value: 'published', label: 'Published' },
  { value: 'public', label: 'Public' },
]

/**
 * The local VizShows index: the builds this desktop has produced. It is deliberately honest
 * about the hosted catalog — Published/Public have no local source yet, so they say so instead
 * of showing invented rows. Every row navigates through the caller's resolver; this component
 * never composes a loopback URL itself.
 */
export function VizShowsIndex({ builds, onOpen, onOpenExternal }: VizShowsIndexProps) {
  const [tab, setTab] = useState<VizShowsTab>('mine')
  const [query, setQuery] = useState('')
  const normalized = query.trim().toLowerCase()
  const mine = useMemo(
    () => builds.filter((build) => !normalized || `${build.prompt ?? ''} ${build.id}`.toLowerCase().includes(normalized)),
    [builds, normalized],
  )

  return <div className="page scroll-area">
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1>VizShows</h1>
          <p>Interactive builds made on this desktop. Open one in the Browser pane.</p>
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
                      <span className="activity-status">{build.status}</span>
                    </span>
                    <small>{build.id}</small>
                    <span>
                      <span>{build.id.length <= 18 ? build.id : `…${build.id.slice(-16)}`}</span>
                      <span><Clock3 size={11} />{formatRelative(build.createdAt) || 'Unknown time'}</span>
                    </span>
                  </span>
                </button>
                {onOpenExternal ? (
                  <IconButton label={`Open ${title} in the system browser`} onClick={() => { void onOpenExternal?.(build.id) }}>
                    <ExternalLink size={14} />
                  </IconButton>
                ) : null}
              </li>
            })}
          </ul>
        )
      ) : (
        <EmptyState icon={<Layers size={24} />} title={tab === 'published' ? 'Nothing published yet' : 'No public catalog yet'}>
          Hosted catalog connects in the sync sprint
        </EmptyState>
      )}
      </div>
    </div>
  </div>
}
