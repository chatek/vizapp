// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScheduledPage } from '@/pages/ScheduledPage'
import type {
  AutomationScheduleRecord,
  PrimeModelDescriptor,
  ProjectRecord,
  SchedulePreview,
} from '@/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const DEVICE_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

const model: PrimeModelDescriptor = {
  key: 'claude-sonnet-4', provider: 'Anthropic', id: 'claude-sonnet-4', name: 'Claude Sonnet 4',
  reasoning: true, input: ['text'], contextWindow: 200_000, maxTokens: 8_192,
  availableThinkingLevels: ['low', 'medium', 'high'], fastModeSupported: true, available: true,
}

const project: ProjectRecord = {
  id: 'project-1', harness: 'prime', name: 'VizMaster', path: '/repo/vizmaster', folders: ['/repo/vizmaster'],
  primaryFolder: '/repo/vizmaster', pinned: false, createdAt: '2026-11-01T00:00:00.000Z',
  lastOpenedAt: '2026-11-01T00:00:00.000Z', sessionCount: 1,
}

function schedule(overrides: Partial<AutomationScheduleRecord>): AutomationScheduleRecord {
  return {
    schemaVersion: 1,
    id: 'sched-active',
    harness: 'prime',
    revision: 1,
    title: 'Morning triage',
    prompt: 'Review new high-priority issues and propose owners.',
    target: { kind: 'project', projectId: project.id },
    timing: { kind: 'rrule', dtstartLocal: '2026-12-01T09:30:00', timeZone: 'UTC', rrule: 'FREQ=DAILY;INTERVAL=1' },
    execution: { model: 'auto', thinking: 'auto', speed: 'normal' },
    status: 'active',
    createdBy: 'user',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    nextRunAt: '2026-12-01T09:30:00.000Z',
    runs: [],
    ...overrides,
  }
}

const activeSchedule = schedule({})
const pausedSchedule = schedule({ id: 'sched-paused', title: 'Weekly digest', status: 'paused' })
const blockedSchedule = schedule({
  id: 'sched-blocked', title: 'Failing sync', status: 'blocked', blockedReason: 'Credentials expired.',
  runs: [{
    id: 'run-1', taskId: 'sched-blocked', taskRevision: 1, trigger: 'scheduled',
    scheduledFor: '2026-11-29T09:30:00.000Z', queuedAt: '2026-11-29T09:30:00.000Z', status: 'failed',
    execution: { model: 'auto', thinking: 'auto', speed: 'normal' },
  }],
})

const preview: SchedulePreview = {
  timing: { kind: 'rrule', dtstartLocal: '2026-12-01T09:30:00', timeZone: 'UTC', rrule: 'FREQ=DAILY;INTERVAL=1' },
  occurrences: [],
}

type PageProps = Parameters<typeof ScheduledPage>[0]

function pageProps(overrides: Partial<PageProps> = {}): PageProps {
  return {
    harness: 'prime',
    schedules: [activeSchedule, pausedSchedule, blockedSchedule],
    nativeHeartbeats: [],
    projects: [project],
    sessions: [],
    models: [model],
    lastSelectedModel: model.key,
    onCreate: vi.fn(),
    onUpdate: vi.fn(),
    onPause: vi.fn(),
    onResume: vi.fn(),
    onDelete: vi.fn(),
    onRunNow: vi.fn(),
    onPreview: vi.fn(() => Promise.resolve(preview)),
    onOpenSession: vi.fn(),
    onManageHeartbeat: vi.fn(),
    ...overrides,
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  // Only the debounced preview timer is faked so it never fires mid-test; everything else runs real.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function mount(props: PageProps): void {
  act(() => root.render(<ScheduledPage {...props} />))
}

function row(title: string): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>(`[aria-label="Open ${title}"]`)
}

function rowState(title: string): string {
  return row(title)?.querySelector('.schedule-state')?.textContent ?? ''
}

function headerState(): string {
  return container.querySelector('.schedule-detail__header .schedule-state')?.textContent ?? ''
}

function clickText(text: string, scope: ParentNode = container): void {
  const button = [...scope.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === text)
  if (!button) throw new Error(`missing button: ${text}`)
  act(() => button.click())
}

function actionButton(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('.schedule-detail__actions button')]
    .find((button) => button.textContent?.trim() === text)
}

function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const setter = element instanceof HTMLTextAreaElement
    ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

function fillCreateForm(): void {
  act(() => {
    setValue(document.querySelector<HTMLInputElement>('input[placeholder="Morning issue triage"]')!, 'Nightly report')
    setValue(document.querySelector<HTMLTextAreaElement>('textarea[placeholder*="identify blockers"]')!, 'Summarize today’s activity and open issues.')
    setValue(document.querySelector<HTMLInputElement>('input[type="date"]')!, '2026-12-01')
    setValue(document.querySelector<HTMLInputElement>('input[type="time"]')!, '09:30')
  })
}

function submitEditor(): Promise<void> {
  const form = document.querySelector<HTMLFormElement>('#schedule-editor-form')!
  return act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
}

describe('ScheduledPage', () => {
  it('renders the ledger of existing schedules with their state', () => {
    mount(pageProps())

    // The default filter is "active": only the running schedule is listed.
    expect(row('Morning triage')).not.toBeNull()
    expect(row('Weekly digest')).toBeNull()
    expect(row('Failing sync')).toBeNull()

    clickText('All')
    expect(row('Morning triage')).not.toBeNull()
    expect(rowState('Morning triage')).toBe('active')
    expect(rowState('Weekly digest')).toBe('paused')
    expect(rowState('Failing sync')).toBe('Needs attention')
    expect(container.querySelector('.schedule-tools')?.textContent).toContain('3 schedules')

    const summary = container.querySelector('.schedule-ledger-summary')?.textContent ?? ''
    expect(summary).toContain('1 active')
    expect(summary).toContain('1 paused')
    expect(summary).toContain('1 need attention')
  })

  it('creates a schedule from the typed form payload and renders the new row', async () => {
    const onCreate = vi.fn()
    const props = pageProps({ onCreate })
    mount(props)

    clickText('New schedule')
    expect(document.querySelector('#schedule-editor-form')).not.toBeNull()

    fillCreateForm()
    await submitEditor()

    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(onCreate).toHaveBeenCalledWith({
      title: 'Nightly report',
      prompt: 'Summarize today’s activity and open issues.',
      target: { kind: 'project', projectId: project.id },
      timing: { kind: 'rrule', dtstartLocal: '2026-12-01T09:30:00', timeZone: DEVICE_TIME_ZONE, rrule: 'FREQ=DAILY;INTERVAL=1' },
      execution: { model: model.key, thinking: 'auto', speed: 'normal' },
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // The bridge echoes the created record back through the schedules prop.
    const created = schedule({ id: 'sched-nightly', title: 'Nightly report', prompt: 'Summarize today’s activity and open issues.' })
    mount({ ...props, schedules: [...props.schedules, created] })
    expect(row('Nightly report')).not.toBeNull()
    expect(rowState('Nightly report')).toBe('active')
  })

  it('pauses and resumes a schedule, updating its state label', async () => {
    const props = pageProps({ schedules: [activeSchedule] })
    mount(props)

    clickText('All') // keep the row visible in the list once it is paused
    act(() => row('Morning triage')!.click())
    expect(headerState()).toBe('active')
    expect(actionButton('Resume')).toBeUndefined()

    await act(async () => { actionButton('Pause')?.click() })
    expect(props.onPause).toHaveBeenCalledWith('sched-active')
    expect(props.onResume).not.toHaveBeenCalled()
    expect(container.querySelector('.schedule-action-notice')?.textContent).toContain('Schedule paused.')

    // The bridge reports the schedule as paused.
    mount({ ...props, schedules: [{ ...activeSchedule, status: 'paused' }] })
    expect(headerState()).toBe('paused')
    expect(actionButton('Resume')).toBeTruthy()
    expect(actionButton('Pause')).toBeUndefined()

    act(() => container.querySelector<HTMLButtonElement>('.schedule-back')!.click())
    expect(rowState('Morning triage')).toBe('paused')

    act(() => row('Morning triage')!.click())
    await act(async () => { actionButton('Resume')?.click() })
    expect(props.onResume).toHaveBeenCalledWith('sched-active')

    mount({ ...props, schedules: [activeSchedule] })
    expect(headerState()).toBe('active')
    expect(actionButton('Pause')).toBeTruthy()
  })

  it('shows an inline error for an invalid field instead of creating anything', async () => {
    const onCreate = vi.fn()
    mount(pageProps({ onCreate }))

    clickText('New schedule')
    await submitEditor() // title and prompt are empty

    expect(onCreate).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Give this schedule a title.')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('shows an inline error when creating fails, without closing the editor', async () => {
    const onCreate = vi.fn(() => Promise.reject(new Error('Prime rejected the schedule')))
    mount(pageProps({ onCreate }))

    clickText('New schedule')
    fillCreateForm()
    await submitEditor()

    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Prime rejected the schedule')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(container.querySelector('.schedule-page')).not.toBeNull()
  })

  it('surfaces a catalog error from the bridge while still listing schedules', () => {
    mount(pageProps({ error: 'Prime bridge offline' }))

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Schedule catalog unavailable: Prime bridge offline')
    expect(row('Morning triage')).not.toBeNull()
  })
})
