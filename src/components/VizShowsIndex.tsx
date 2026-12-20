import { Bookmark, Check, Clock3, Copy, ExternalLink, Globe, Grid2x2, Layers, List, Lock, Monitor, Plus, RefreshCw, RotateCcw, Search, Share2, Store, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, UIEvent } from 'react'
import type { MemberOption, MemberSearchResult, RegistryEligibleBuild, RegistryLink, RegistryState, ShareGrantViewEntry, ShareLinkView, ShareListResult, SharedVizShow, VizshowBuild } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { writeClipboardText } from '@/lib/clipboard'
import { errorMessage } from '@/lib/errors'
import { EmptyState, IconButton, Modal } from './ui'

export type VizShowsTab = 'mine' | 'published' | 'shared'

/**
 * The registry share bridge. A private share names registered members; widening
 * access to Member-only or Public is server-gated to a super admin. All of it is
 * unlisted: no call here lists anything in the public feed.
 */
export interface VizShowShareActions {
  searchMembers(query: string): Promise<MemberSearchResult>
  share(showId: string, granteeSubHmac: string): Promise<ShareGrantViewEntry>
  unshare(showId: string, granteeSubHmac: string): Promise<void>
  shares(showId: string): Promise<ShareListResult>
  setShareAccess(showId: string, access: 'member' | 'public'): Promise<ShareLinkView>
  clearShareAccess(showId: string): Promise<void>
}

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
  /** Registry share bridge (`window.prime.registry`); absent on a preload without sharing. */
  shareActions?: VizShowShareActions | null
  /** Snapshot permission fact: only a super admin may widen access beyond named people. */
  canManageAccess?: boolean
  /** Optional: opens a build outside the app (the caller resolves the loopback URL). */
  onOpenExternal?(buildId: string): void
  /** Uploads eligible local builds as registry drafts, then refreshes the snapshot. */
  onSync?(): void | Promise<unknown>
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
  /** Soft-deleted LOCAL builds (a `.trash/<id>.json` marker exists), newest delete first. */
  trash?: VizshowBuild[]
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
  onShare?(): void
  /** Local builds only: soft-delete the build into the shelf's trash. */
  onTrash?(): void
}

function ShelfCard({ cardKey, seed, title, subtitle, kind, source, badge, pinned, onOpen, onTogglePin, onShare, onTrash }: ShelfCardProps) {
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
      {onShare ? (
        <button type="button" className="viz-card__action" aria-label={`Share ${title}`} onClick={onShare}>
          <Share2 size={12} /> Share
        </button>
      ) : null}
      <button
        type="button"
        className={`viz-card__action${pinned ? ' is-saved' : ''}`}
        aria-pressed={pinned}
        aria-label={`${pinned ? 'Unsave' : 'Save'} ${title}`}
        onClick={onTogglePin}
      >
        <Bookmark size={12} fill={pinned ? 'currentColor' : 'none'} /> {pinned ? 'Saved' : 'Save'}
      </button>
      {onTrash ? (
        <button type="button" className="viz-card__action" aria-label={`Move ${title} to trash`} title="Move to Trash" onClick={onTrash}>
          <Trash2 size={12} /> Trash
        </button>
      ) : null}
    </span>
    {pinned ? <span className="viz-card__pin" aria-hidden="true"><Bookmark size={11} fill="currentColor" /></span> : null}
  </article>
}

/** Hosted origin of the unlisted share route; the local loopback shell cannot grant access. */
const VIZSHARE_ORIGIN = 'https://vizmaster.app'

type ShareDialogStep = 'compose' | 'review' | 'manage'
type ShareAccessChoice = 'specific' | 'member' | 'public'

/** A bridge failure stays honest: a signed-out session reads differently from a rejected grant. */
function shareFailureText(error: unknown): { message: string; authRequired: boolean } {
  const message = errorMessage(error)
  const authRequired = /auth_required|sign in|sign-in|reauth|unauthori[sz]ed|\b401\b|\b403\b/i.test(message)
  return { message, authRequired }
}

/**
 * The public feed is a separate, review-gated path: submit → review → approve →
 * listed. No share grants entry to it, and this panel never creates a grant.
 */
function PublicFeedPanel() {
  return <section className="viz-feed" data-viz-public-feed="separate" aria-label="Submit to public feed">
    <div className="viz-feed__head">
      <h3>Submit to public feed</h3>
      <span className="viz-feed__badge">review-gated · separate path</span>
    </div>
    <p>Review gate: submit → review → approve → listed in the public feed. Nothing is listed automatically; a share grant never enters the public feed.</p>
    <p className="viz-feed__gate">
      <button type="button" className="viz-feed__submit" disabled title="Public-feed submissions are review-gated on vizmaster.app.">Submit for review</button>
      <span>Submit for review → review → approve · does not create a share</span>
    </p>
  </section>
}

interface VizShareDialogProps {
  target: { ulid: string; title: string }
  actions: VizShowShareActions
  canManageAccess?: boolean
  onClose(): void
}

/**
 * Two-step private share: name registered members, then preview the exact show
 * and recipients before confirming. Recipient grants are specific, unlisted and
 * revocable; only a super admin sees the Member-only / Public panel.
 */
function VizShareDialog({ target, actions, canManageAccess = false, onClose }: VizShareDialogProps) {
  const actionsRef = useRef(actions)
  actionsRef.current = actions
  const [step, setStep] = useState<ShareDialogStep>('compose')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<MemberOption[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [selected, setSelected] = useState<MemberOption[]>([])
  const [canManage, setCanManage] = useState(canManageAccess)
  const [accessChoice, setAccessChoice] = useState<ShareAccessChoice>('specific')
  const [list, setList] = useState<ShareListResult | null>(null)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  const loadShares = useCallback(async () => {
    setListLoading(true)
    setListError(null)
    try {
      const result = await actionsRef.current.shares(target.ulid)
      setList(result)
      setCanManage(result.canManageAccess)
    } catch (cause) {
      const failure = shareFailureText(cause)
      setListError(failure.authRequired ? `Sign in to manage this share. ${failure.message}` : failure.message)
    } finally {
      setListLoading(false)
    }
  }, [target.ulid])

  useEffect(() => { void loadShares() }, [loadShares])

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length === 0) {
      setResults(null)
      setSearching(false)
      setSearchError(null)
      return
    }
    let alive = true
    setSearching(true)
    setSearchError(null)
    void actionsRef.current.searchMembers(trimmed).then((result) => {
      if (!alive) return
      setResults(result.members)
      setCanManage(result.canManageAccess)
    }).catch((cause) => {
      if (!alive) return
      setResults([])
      const failure = shareFailureText(cause)
      setSearchError(failure.authRequired ? 'Sign in to search registered members.' : failure.message)
    }).finally(() => {
      if (alive) setSearching(false)
    })
    return () => { alive = false }
  }, [query])

  const toggleMember = (member: MemberOption): void => {
    setSelected((current) => current.some((entry) => entry.subHmac === member.subHmac)
      ? current.filter((entry) => entry.subHmac !== member.subHmac)
      : [...current, member])
  }

  const confirm = async (): Promise<void> => {
    if (busy) return
    if (accessChoice === 'specific' && selected.length === 0) return
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      if (accessChoice !== 'specific') await actionsRef.current.setShareAccess(target.ulid, accessChoice)
      let granted = 0
      for (const member of selected) {
        await actionsRef.current.share(target.ulid, member.subHmac)
        granted += 1
      }
      const parts: string[] = []
      if (granted > 0) parts.push(`${granted} recipient${granted === 1 ? '' : 's'}`)
      if (accessChoice !== 'specific') parts.push(accessChoice === 'member' ? 'Member-only access' : 'Public access')
      setNotice(`Grant created for ${parts.join(' and ')}.`)
      setSelected([])
      setQuery('')
      setResults(null)
      setStep('manage')
      await loadShares()
    } catch (cause) {
      const failure = shareFailureText(cause)
      setActionError(failure.authRequired ? `Sign in to create this share. ${failure.message}` : failure.message)
    } finally {
      setBusy(false)
    }
  }

  const revoke = async (granteeSubHmac: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      await actionsRef.current.unshare(target.ulid, granteeSubHmac)
      await loadShares()
    } catch (cause) {
      const failure = shareFailureText(cause)
      setActionError(failure.authRequired ? `Sign in to revoke this share. ${failure.message}` : failure.message)
    } finally {
      setBusy(false)
    }
  }

  const updateAccess = async (access: 'member' | 'public' | null): Promise<void> => {
    if (busy) return
    setBusy(true)
    setActionError(null)
    setNotice(null)
    try {
      if (access === null) await actionsRef.current.clearShareAccess(target.ulid)
      else await actionsRef.current.setShareAccess(target.ulid, access)
      await loadShares()
    } catch (cause) {
      const failure = shareFailureText(cause)
      setActionError(failure.authRequired ? `Sign in to change access. ${failure.message}` : failure.message)
    } finally {
      setBusy(false)
    }
  }

  const copyLink = async (): Promise<void> => {
    try {
      await writeClipboardText(`${VIZSHARE_ORIGIN}/share/${encodeURIComponent(target.ulid)}`)
      setCopied(true)
      setNotice('Link copied')
    } catch {
      setCopied(false)
      setNotice('Copy is unavailable — select the link and copy it.')
    }
  }

  const nameFor = (granteeSubHmac: string): string | undefined =>
    selected.find((member) => member.subHmac === granteeSubHmac)?.displayName
    ?? results?.find((member) => member.subHmac === granteeSubHmac)?.displayName
  const accessView = list?.access ?? null

  const title = step === 'compose' ? `Share “${target.title}”` : step === 'review' ? 'Review share' : 'Share settings'
  const footer = step === 'compose' ? <>
    <button type="button" className="button" onClick={onClose}>Cancel</button>
    <button type="button" className="button button--primary" disabled={selected.length === 0 && !canManage} onClick={() => setStep('review')}>Review</button>
  </> : step === 'review' ? <>
    <button type="button" className="button" onClick={() => setStep('compose')}>Back</button>
    <button
      type="button"
      className="button button--primary"
      disabled={busy || (accessChoice === 'specific' && selected.length === 0)}
      onClick={() => { void confirm() }}
    >{busy ? 'Creating…' : 'Create share grant'}</button>
  </> : <button type="button" className="button button--primary" onClick={onClose}>Close</button>

  return <Modal title={title} onClose={onClose} footer={footer}>
    {step === 'compose' ? <>
      <div className="viz-share__source">
        <span className="viz-share__art" aria-hidden="true"><Share2 size={15} /></span>
        <span className="viz-share__source-body"><strong>{target.title}</strong><small>local VizShow · owner view</small></span>
        <span className="viz-share__pill">exact show</span>
      </div>
      <p className="viz-share__note">The local VizShow is the source. Sharing creates a registry grant that opens this exact show for the people you name.</p>
      <div className="viz-share__row">
        <button type="button" className="button button--compact button--quiet" onClick={() => setStep('manage')}>Manage existing shares</button>
      </div>
      <div className="viz-share__search">
        <Search size={13} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search registered members…"
          aria-label="Search registered members"
          autoComplete="off"
          spellCheck={false}
        />
        {selected.length > 0 ? <span className="viz-share__count">{selected.length} selected</span> : null}
      </div>
      <p className="viz-share__note viz-share__note--muted">Registered VizMaster members only — presence is not required.</p>
      {searchError ? <p className="page-inline-error" role="alert">{searchError}</p> : null}
      {searching ? <p className="viz-share__note--muted" role="status">Searching…</p>
        : results === null ? <p className="viz-share__note--muted">Type a name or handle to find a registered member.</p>
          : results.length === 0 ? <p className="viz-share__note--muted">No registered members match. Only registered accounts appear here.</p>
            : <ul className="viz-share__members" aria-label="Registered members">
              {results.map((member) => {
                const isSelected = selected.some((entry) => entry.subHmac === member.subHmac)
                return <li key={member.subHmac}>
                  <button
                    type="button"
                    className={`viz-share__member${isSelected ? ' is-selected' : ''}`}
                    aria-pressed={isSelected}
                    aria-label={`${isSelected ? 'Remove' : 'Add'} ${member.displayName}`}
                    onClick={() => toggleMember(member)}
                  >
                    <span className="viz-share__check" aria-hidden="true">{isSelected ? <Check size={11} /> : null}</span>
                    <span className="viz-share__member-body"><strong>{member.displayName}</strong><small>registered member</small></span>
                    <span className="viz-share__pill">{isSelected ? 'selected' : 'add'}</span>
                  </button>
                </li>
              })}
            </ul>}
      {selected.length > 0 ? <div className="viz-share__selected">
        <p className="viz-share__label">Selected recipients</p>
        <div className="viz-share__chips">
          {selected.map((member) => <span key={member.subHmac} className="viz-share__chip">
            {member.displayName}
            <button type="button" aria-label={`Remove ${member.displayName}`} onClick={() => toggleMember(member)}><X size={10} /></button>
          </span>)}
        </div>
      </div> : null}
    </> : step === 'review' ? <>
      <div className="viz-share__source">
        <span className="viz-share__art" aria-hidden="true"><Share2 size={15} /></span>
        <span className="viz-share__source-body"><strong>{target.title}</strong><small>vizshow:{target.ulid}</small></span>
        <span className="viz-share__pill">exact show</span>
      </div>
      <div className="viz-share__group">
        <div className="viz-share__group-head">
          <p className="viz-share__label">Sharing with</p>
          <span>{selected.length} recipient{selected.length === 1 ? '' : 's'}</span>
        </div>
        {selected.length === 0
          ? <p className="viz-share__note--muted">No named recipients — widening access is a link-level grant.</p>
          : <ul className="viz-share__recipients" aria-label="Selected recipients">
            {selected.map((member) => <li key={member.subHmac}>
              <span><strong>{member.displayName}</strong><small>specific grant</small></span>
            </li>)}
          </ul>}
      </div>
      <div className="viz-share__access" role="radiogroup" aria-label="Access">
        <p className="viz-share__label">Access</p>
        <label className={`viz-share__access-row${accessChoice === 'specific' ? ' is-active' : ''}`}>
          <input type="radio" name={`viz-share-access-${target.ulid}`} value="specific" checked={accessChoice === 'specific'} onChange={() => setAccessChoice('specific')} />
          <span><strong>Specific people</strong><small>only the listed recipients · unlisted · noindex · not public feed</small></span>
        </label>
        {canManage ? <div className="viz-share__admin" data-viz-admin-access="unlocked">
          <div className="viz-share__admin-head">
            <span className="viz-share__locked-badge"><Lock size={9} /> SUPER ADMIN ONLY</span>
            <span className="viz-share__admin-state">server-enforced</span>
          </div>
          <label className={`viz-share__access-row${accessChoice === 'member' ? ' is-active' : ''}`}>
            <input type="radio" name={`viz-share-access-${target.ulid}`} value="member" checked={accessChoice === 'member'} onChange={() => setAccessChoice('member')} />
            <span><strong>Member-only</strong><small>any registered member with an active session · unlisted · noindex · not public feed</small></span>
          </label>
          <label className={`viz-share__access-row${accessChoice === 'public' ? ' is-active' : ''}`}>
            <input type="radio" name={`viz-share-access-${target.ulid}`} value="public" checked={accessChoice === 'public'} onChange={() => setAccessChoice('public')} />
            <span><strong>Public</strong><small>anyone with the unlisted link · unlisted · noindex · not public feed</small></span>
          </label>
          <p className="viz-share__note--muted">Neither option is a public-feed listing.</p>
        </div> : <p className="viz-share__note--muted">Member-only and Public access are super-admin only.</p>}
      </div>
      <PublicFeedPanel />
      {actionError ? <p className="page-inline-error" role="alert">{actionError}</p> : null}
    </> : <>
      {notice ? <p className="viz-share__success" role="status"><Check size={12} /> {notice}</p> : null}
      <div className="viz-share__group">
        <div className="viz-share__group-head">
          <p className="viz-share__label">Recipients</p>
          <span>{list?.shares.length ?? 0}</span>
        </div>
        {listLoading ? <p className="viz-share__note--muted" role="status">Loading shares…</p>
          : listError ? <p className="page-inline-error" role="alert">{listError}</p>
            : list && list.shares.length > 0 ? <ul className="viz-share__recipients" aria-label="Recipient shares">
              {list.shares.map((grant) => {
                const name = nameFor(grant.granteeSubHmac)
                return <li key={grant.granteeSubHmac}>
                  <span>
                    <strong>{name ?? `member ${grant.granteeSubHmac.slice(0, 8)}…`}</strong>
                    <small>specific grant · granted {formatRelative(grant.grantedAt) || 'recently'}</small>
                  </span>
                  <button
                    type="button"
                    className="button button--compact button--quiet"
                    disabled={busy}
                    aria-label={`Revoke access for ${name ?? grant.granteeSubHmac}`}
                    onClick={() => { void revoke(grant.granteeSubHmac) }}
                  >Revoke</button>
                </li>
              })}
            </ul> : <p className="viz-share__note--muted">No recipient grants yet.</p>}
      </div>
      <div className="viz-share__group">
        <div className="viz-share__group-head">
          <p className="viz-share__label">Unlisted link</p>
          <span className="viz-share__pill">unlisted · noindex</span>
        </div>
        <p className="viz-share__link">/share/{encodeURIComponent(target.ulid)}</p>
        <div className="viz-share__row">
          <button type="button" className="button button--compact" onClick={() => { void copyLink() }}>
            <Copy size={12} /> {copied ? 'Copied' : 'Copy link'}
          </button>
        </div>
        <p className="viz-share__note--muted">This link is unlisted and noindex. It is not in the public feed. A recipient opens it after signing in.</p>
      </div>
      <div className="viz-share__group">
        <div className="viz-share__group-head"><p className="viz-share__label">Access</p></div>
        <p className="viz-share__access-summary">
          {accessView === null
            ? 'Specific people only'
            : accessView.access === 'member' ? 'Member-only link · unlisted' : 'Public link · unlisted'}
        </p>
        {canManage ? <div className="viz-share__admin" data-viz-admin-access="unlocked">
          <div className="viz-share__admin-head">
            <span className="viz-share__locked-badge"><Lock size={9} /> SUPER ADMIN ONLY</span>
            <span className="viz-share__admin-state">server-enforced</span>
          </div>
          <div className="viz-share__row">
            <button type="button" className="button button--compact" disabled={busy} onClick={() => { void updateAccess('member') }}>Member-only</button>
            <button type="button" className="button button--compact" disabled={busy} onClick={() => { void updateAccess('public') }}>Public</button>
            {accessView ? <button type="button" className="button button--compact button--quiet" disabled={busy} onClick={() => { void updateAccess(null) }}>Remove link access</button> : null}
          </div>
          <p className="viz-share__note--muted">Widening access keeps the link unlisted; neither option is a public-feed listing.</p>
        </div> : <p className="viz-share__note--muted">Member-only and Public access are super-admin only.</p>}
      </div>
      <PublicFeedPanel />
      {actionError ? <p className="page-inline-error" role="alert">{actionError}</p> : null}
    </>}
  </Modal>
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
  shareActions,
  canManageAccess = false,
  onOpenExternal,
  onSync,
  onCreate,
  onOpenWeb,
  onOpenLocalApp,
  onOpenHosted,
  compact = false,
  trash,
}: VizShowsIndexProps) {
  const [restored] = useState(readSurface)
  const [mode, setMode] = useState<VizShowsMode>(restored.mode)
  const [tab, setTab] = useState<VizShowsTab>(restored.tab)
  const [query, setQuery] = useState(restored.query)
  const [view, setView] = useState<ShelfView>(readShelfView)
  const [pinned, setPinned] = useState<Set<string>>(readPinned)
  const [shareTarget, setShareTarget] = useState<{ ulid: string; title: string } | null>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  const [trashBusy, setTrashBusy] = useState(false)
  const [trashError, setTrashError] = useState<string | null>(null)
  const [focusKey] = useState(readFocusKey)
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

  // Soft-delete surface. Actions go straight through `window.prime.vizshow`; the snapshot
  // (builds/trash) returns via the existing onChanged push, so no local list mutation here.
  const trashed = useMemo(() => trash ?? [], [trash])
  const runTrashAction = useCallback(async (label: string, action: () => Promise<void>): Promise<void> => {
    const api = window.prime?.vizshow
    if (!api || trashBusy) return
    setTrashBusy(true)
    setTrashError(null)
    try {
      await action()
    } catch (cause) {
      setTrashError(`${label} failed: ${errorMessage(cause)}`)
    } finally {
      setTrashBusy(false)
    }
  }, [trashBusy])
  const moveToTrash = useCallback((buildId: string, title: string) => {
    void runTrashAction(`Move “${title}” to trash`, () => window.prime.vizshow.trash(buildId))
  }, [runTrashAction])
  const restoreFromTrash = useCallback((buildId: string, title: string) => {
    void runTrashAction(`Restore “${title}”`, () => window.prime.vizshow.restore(buildId))
  }, [runTrashAction])
  const purgeBuild = useCallback((buildId: string, title: string) => {
    if (!window.confirm(`Delete “${title}” permanently? This removes the build's files and cannot be undone.`)) return
    void runTrashAction(`Delete “${title}” permanently`, () => window.prime.vizshow.purge(buildId))
  }, [runTrashAction])
  const trashControls = { trashBusy, moveToTrash, restoreFromTrash, purgeBuild }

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
          <p>Interactive builds made on this desktop. Open one in the focus canvas; sync shares it as a registry draft.</p>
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
              const link = linkByBuild.get(build.id)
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
                  onShare={shareActions && link ? () => setShareTarget({ ulid: link.ulid, title }) : undefined}
                  onTrash={() => moveToTrash(build.id, title)}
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
                {shareActions && link ? (
                  <button
                    type="button"
                    className="button button--compact button--quiet"
                    aria-label={`Share ${title}`}
                    onClick={() => setShareTarget({ ulid: link.ulid, title })}
                  >
                    <Share2 size={12} /> Share
                  </button>
                ) : null}
                {shareActions && !link && canSync ? (
                  <button
                    type="button"
                    className="button button--compact button--quiet"
                    disabled
                    title="Sync this VizShow to the registry first."
                    aria-label={`Share ${title} after sync`}
                  >
                    <Share2 size={12} /> Share after sync
                  </button>
                ) : null}
                {onOpenExternal ? (
                  <IconButton label={`Open ${title} in the system browser`} onClick={() => { void onOpenExternal?.(build.id) }}>
                    <ExternalLink size={14} />
                  </IconButton>
                ) : null}
                <button
                  type="button"
                  className="button button--compact button--quiet"
                  disabled={trashControls.trashBusy}
                  aria-label={`Move ${title} to trash`}
                  onClick={() => moveToTrash(build.id, title)}
                >
                  <Trash2 size={12} /> Trash
                </button>
              </li>
            })}
          </ul>
        )
      ) : tab === 'published' ? (<>
        <PublicFeedPanel />
        {links.length === 0 ? (
          <EmptyState icon={<Layers size={24} />} title={authRequired ? 'Sign in to share / sync' : 'Nothing synced yet'}>
            {authRequired
              ? 'Sign in to share / sync: the registry needs a session before this desktop can upload builds. Sign in, then press Sync on a build.'
              : 'No builds have been synced yet. Press Sync on a build with a render intent to create its private registry draft — sign in to share / sync when the registry asks for a session.'}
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
                  onShare={shareActions ? () => setShareTarget({ ulid: link.ulid, title }) : undefined}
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
                {shareActions ? (
                  <button
                    type="button"
                    className="button button--compact button--quiet"
                    aria-label={`Share ${title}`}
                    onClick={() => setShareTarget({ ulid: link.ulid, title })}
                  >
                    <Share2 size={12} /> Share
                  </button>
                ) : null}
              </li>
            })}
          </ul>
        )}
      </>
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
      {trashed.length > 0 ? (
        <section className="vizshows-section" aria-labelledby="vizshows-trash-title">
          <button
            type="button"
            className="vizshows-mode-btn"
            aria-expanded={trashOpen}
            aria-controls="vizshows-trash-list"
            onClick={() => setTrashOpen((current) => !current)}
          >
            Trash ({trashed.length})
          </button>
          {trashOpen ? (
            <div id="vizshows-trash-list">
              {trashError ? <p className="page-inline-error" role="alert">{trashError}</p> : null}
              <ul className="activity-list" style={{ margin: 0, padding: 0, listStyle: 'none' }} aria-label="Trashed VizShow builds">
                {trashed.map((build) => {
                  const title = buildTitle(build)
                  return <li key={build.id} className="activity-row">
                    <span className="activity-row__main">
                      <span className="activity-icon activity-icon--complete" aria-hidden="true"><Trash2 size={15} /></span>
                      <span className="activity-main">
                        <span>
                          <strong>{title}</strong>
                          <span className="activity-status" title="Soft-deleted">trashed</span>
                        </span>
                        <small>{build.id}</small>
                        <span>
                          <span>{build.id.length <= 18 ? build.id : `…${build.id.slice(-16)}`}</span>
                          {build.deletedAt ? <span title="Moved to trash"><Clock3 size={11} />{formatRelative(build.deletedAt) || 'Unknown time'}</span> : null}
                        </span>
                      </span>
                    </span>
                    <button
                      type="button"
                      className="button button--compact button--quiet"
                      disabled={trashControls.trashBusy}
                      aria-label={`Restore ${title}`}
                      onClick={() => restoreFromTrash(build.id, title)}
                    >
                      <RotateCcw size={12} /> Restore
                    </button>
                    <button
                      type="button"
                      className="button button--compact button--quiet"
                      disabled={trashControls.trashBusy}
                      aria-label={`Delete ${title} permanently`}
                      onClick={() => purgeBuild(build.id, title)}
                    >
                      <Trash2 size={12} /> Delete Permanently
                    </button>
                  </li>
                })}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}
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
          <p className="vizshows-section__copy">Sync local builds as registry drafts and open the hosted surfaces.</p>
          <PublicFeedPanel />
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
    </div>
    {shareTarget && shareActions ? (
      <VizShareDialog
        target={shareTarget}
        actions={shareActions}
        canManageAccess={canManageAccess}
        onClose={() => setShareTarget(null)}
      />
    ) : null}
  </div>
}
