// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VizShowsIndex, type VizShowShareActions, type VizShowsIndexProps } from '../../src/components/VizShowsIndex'
import type { RegistryState, ShareGrantViewEntry, SharedVizShow, VizshowBuild } from '../../src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ULID = '01JQZ8ZK4M7X2N5V9R3T6Y8B0C'
const SHARE_CODE = 'a'.repeat(64)

const build: VizshowBuild = {
  id: 'build-orbital-drift',
  status: 'done',
  entry: 'index.html',
  prompt: 'Orbital drift',
  createdAt: '2026-12-01T10:00:00Z',
  intent: { tutorialId: 'tutorial-orbits', kind: 'elucim', params: {} },
}

const sharedShow: SharedVizShow = {
  id: ULID,
  title: 'Shared orbital drift',
  blurb: 'A shared orbital drift scene for members reviewing the drift pattern.',
  tutorialId: 'tutorial-orbits',
  kind: 'elucim',
  params: {},
  lang: 'en',
  tags: ['orbits'],
  subject: 'physics',
  revision: 1,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-02T10:00:00Z',
  grantedAt: '2026-12-03T10:00:00Z',
}

const linkedRegistry: RegistryState = {
  links: [{ buildId: build.id, ulid: ULID, status: 'draft' }],
  eligible: [{ buildId: build.id, kind: 'elucim', prompt: 'Orbital drift' }],
  lastSyncedAt: '2026-12-09T10:00:00Z',
}

let container: HTMLDivElement
let root: Root
let actions: VizShowShareActions
let searchMembers: VizShowShareActions['searchMembers']
let share: VizShowShareActions['share']
let unshare: VizShowShareActions['unshare']
let shares: VizShowShareActions['shares']
let setShareAccess: VizShowShareActions['setShareAccess']
let clearShareAccess: VizShowShareActions['clearShareAccess']

const $ = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)]

const buttonByText = (text: string): HTMLButtonElement => {
  const button = $('button').find((candidate) => candidate.textContent?.includes(text))
  if (!button) throw new Error(`No button containing "${text}"`)
  return button as HTMLButtonElement
}

const click = (element: HTMLElement): void => {
  act(() => { element.click() })
}

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

const typeInto = async (input: HTMLInputElement, value: string): Promise<void> => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await Promise.resolve()
  })
}

const openShare = async (): Promise<void> => {
  const button = $('button').find((candidate) => candidate.getAttribute('aria-label') === 'Share Orbital drift')
  if (!button) throw new Error('Share action did not render for a linked VizShow')
  click(button)
  await flush()
}

const selectMember = async (name: string): Promise<void> => {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Search registered members"]')
  if (!input) throw new Error('Member search input did not render')
  await typeInto(input, name)
  await flush()
  click(buttonByText(name))
}

const baseProps = () => ({
  builds: [build],
  registry: linkedRegistry,
  shareActions: actions,
  onOpen: vi.fn(),
  onSync: vi.fn(),
  onCreate: vi.fn(),
  onOpenWeb: vi.fn(),
  onOpenLocalApp: vi.fn(),
  onOpenHosted: vi.fn(),
})

const render = (overrides: Partial<VizShowsIndexProps> = {}) => {
  const props = { ...baseProps(), ...overrides }
  act(() => { root.render(<VizShowsIndex {...props} />) })
  return props
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  searchMembers = vi.fn(async () => ({ members: [{ subHmac: SHARE_CODE, displayName: 'Priya Rao' }], canManageAccess: false }))
  share = vi.fn(async (_showId: string, granteeSubHmac: string): Promise<ShareGrantViewEntry> => ({
    access: 'recipient',
    granteeSubHmac,
    grantedAt: '2026-12-10T10:00:00Z',
  }))
  unshare = vi.fn(async () => undefined)
  shares = vi.fn(async () => ({ shares: [], access: null, canManageAccess: false }))
  setShareAccess = vi.fn(async (showId: string, access: 'member' | 'public') => ({ showId, access, createdAt: '2026-12-10T10:00:00Z', unlisted: true as const }))
  clearShareAccess = vi.fn(async () => undefined)
  actions = { searchMembers, share, unshare, shares, setShareAccess, clearShareAccess } as unknown as VizShowShareActions
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

describe('VizShows private sharing', () => {
  it('searches registered members for a linked show and lists matches', async () => {
    render()
    await openShare()

    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search registered members"]')
    if (!input) throw new Error('No member search')
    await typeInto(input, 'pri')
    await flush()

    expect(searchMembers).toHaveBeenCalledWith('pri')
    expect(document.body.textContent).toContain('Priya Rao')
    expect(document.body.textContent).toContain('Registered VizMaster members only — presence is not required.')
  })

  it('requires a sync before a share for a build with no registry link', () => {
    window.localStorage.setItem('prime-work.vizshows-view', 'list')
    render({ registry: { links: [], eligible: [{ buildId: build.id, kind: 'elucim' }], lastSyncedAt: null } })

    const shareButton = $('button').find(
      (candidate) => candidate.getAttribute('aria-label') === 'Share Orbital drift'
        || candidate.getAttribute('aria-label') === 'Share Orbital drift after sync',
    ) as HTMLButtonElement | undefined
    if (!shareButton) throw new Error('No share affordance for an unsynced build')
    expect(shareButton.disabled).toBe(true)
    expect(shareButton.textContent).toContain('Share after sync')
    expect(shareButton.title).toContain('Sync this VizShow to the registry first.')
  })

  it('grants a specific recipient only after the preview step', async () => {
    render()
    await openShare()
    await selectMember('Priya')

    expect(share).not.toHaveBeenCalled()
    click(buttonByText('Review'))

    expect(document.body.textContent).toContain('Review share')
    expect(document.body.textContent).toContain('Specific people')
    expect(document.body.textContent).toContain('specific grant')

    await act(async () => {
      buttonByText('Create share grant').click()
      await Promise.resolve()
    })
    await flush()

    expect(share).toHaveBeenCalledWith(ULID, SHARE_CODE)
    expect(document.body.textContent).toContain('Grant created for 1 recipient.')
  })

  it('hides the super-admin access panel from an ordinary member', async () => {
    render()
    await openShare()
    await selectMember('Priya')
    click(buttonByText('Review'))

    expect(document.querySelector('[data-viz-admin-access]')).toBeNull()
    expect(document.body.textContent).not.toContain('SUPER ADMIN ONLY')
    expect(document.body.textContent).toContain('Member-only and Public access are super-admin only.')
  })

  it('shows the locked super-admin panel only when the account may manage access', async () => {
    shares = vi.fn(async () => ({ shares: [], access: null, canManageAccess: true }))
    searchMembers = vi.fn(async () => ({ members: [{ subHmac: SHARE_CODE, displayName: 'Priya Rao' }], canManageAccess: true }))
    actions = { searchMembers, share, unshare, shares, setShareAccess, clearShareAccess } as unknown as VizShowShareActions
    render()
    await openShare()
    await selectMember('Priya')
    click(buttonByText('Review'))

    expect(document.querySelector('[data-viz-admin-access="unlocked"]')).not.toBeNull()
    expect(document.body.textContent).toContain('SUPER ADMIN ONLY')

    const memberOnly = document.querySelector<HTMLInputElement>('input[type="radio"][value="member"]')
    if (!memberOnly) throw new Error('No member-only option')
    click(memberOnly)
    await act(async () => {
      buttonByText('Create share grant').click()
      await Promise.resolve()
    })
    await flush()

    expect(setShareAccess).toHaveBeenCalledWith(ULID, 'member')
  })

  it('keeps the public feed as a separate review-gated action', async () => {
    render()
    await openShare()
    await selectMember('Priya')
    click(buttonByText('Review'))

    const feed = document.querySelector<HTMLElement>('[data-viz-public-feed="separate"]')
    if (!feed) throw new Error('Public feed panel did not render')
    expect(feed.textContent).toContain('Submit to public feed')
    expect(feed.textContent).toContain('review-gated')
    expect(feed.textContent).toContain('does not create a share')
    const submit = feed.querySelector<HTMLButtonElement>('button')
    expect(submit?.disabled).toBe(true)
    expect(share).not.toHaveBeenCalled()
  })

  it('revokes an existing recipient grant from owner management', async () => {
    shares = vi.fn(async () => ({
      shares: [{ access: 'recipient' as const, granteeSubHmac: SHARE_CODE, grantedAt: '2026-12-10T10:00:00Z' }],
      access: null,
      canManageAccess: false,
    }))
    actions = { searchMembers, share, unshare, shares, setShareAccess, clearShareAccess } as unknown as VizShowShareActions
    render()
    await openShare()
    click(buttonByText('Manage existing shares'))
    await flush()

    const revoke = $('button').find((candidate) => candidate.getAttribute('aria-label')?.startsWith('Revoke access for'))
    if (!revoke) throw new Error('No revoke control')
    await act(async () => {
      revoke.click()
      await Promise.resolve()
    })
    await flush()

    expect(unshare).toHaveBeenCalledWith(ULID, SHARE_CODE)
  })

  it('renders signed-out, error, and empty shared-list states honestly', () => {
    render({ sharedAuth: 'signed_out' })
    click(buttonByText('Shared'))
    expect(container.textContent).toContain('Sign in to see shared VizShows')

    render({ sharedAuth: 'error' })
    expect(container.textContent).toContain('Could not load shared VizShows')

    render({ sharedAuth: 'ok', shared: [] })
    expect(container.textContent).toContain('Nothing shared with you yet')
  })

  it('opens a shared show through the shared resolver, never the published one', () => {
    const onOpenShared = vi.fn()
    const onOpenPublished = vi.fn()
    render({ shared: [sharedShow], sharedAuth: 'ok', onOpenShared, onOpenPublished })
    click(buttonByText('Shared'))

    const open = $('button').find((candidate) => candidate.getAttribute('aria-label') === `Open ${sharedShow.title}`)
    if (!open) throw new Error('Shared card did not render')
    click(open)

    expect(onOpenShared).toHaveBeenCalledWith(sharedShow.id, sharedShow.title)
    expect(onOpenPublished).not.toHaveBeenCalled()
  })
})
