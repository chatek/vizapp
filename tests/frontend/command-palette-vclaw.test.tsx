// @vitest-environment jsdom
/// <reference types="vite/client" />

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommandPalette } from '../../src/components/CommandPalette'
import type { WorkspaceView } from '../../src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const VCLAW_VERBS = ['follow', 'approve', 'revoke', 'share'] as const
const VCLAW_LABELS = VCLAW_VERBS.map((verb) => `VClaw: ${verb}`)
const BASE_LABELS = [
  'New session',
  'Open Projects',
  'Open Activity',
  'Open Scheduled',
  'Open Capabilities',
  'Toggle browser',
  'Toggle terminal',
  'Toggle sidebar',
  'Open Settings',
]

// The host owns the `open` flag the way a real parent does: the palette's
// onClose flips it, so a closed palette actually leaves document.body.
function PaletteHost({ onClose, onVclawCommand }: { onClose(): void; onVclawCommand?(command: string): void }) {
  const [open, setOpen] = useState(true)
  return (
    <CommandPalette
      open={open}
      onClose={() => { setOpen(false); onClose() }}
      onNavigate={(_view: WorkspaceView) => {}}
      onNewSession={() => {}}
      onToggleSidebar={() => {}}
      onToggleTerminal={() => {}}
      onOpenBrowser={() => {}}
      onVclawCommand={onVclawCommand}
    />
  )
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class { observe() {} unobserve() {} disconnect() {} },
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0),
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: (id: number) => window.clearTimeout(id),
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

function paletteDialog(): HTMLElement {
  return document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Command palette"]')!
}

function commandOptions(dialog: HTMLElement): HTMLButtonElement[] {
  return [...dialog.querySelectorAll<HTMLButtonElement>('#command-results [role="option"]')]
}

function optionLabels(dialog: HTMLElement): Array<string | undefined> {
  return commandOptions(dialog).map((option) => option.querySelector('strong')?.textContent)
}

describe('command palette VClaw commands', () => {
  it('dispatches each VClaw verb exactly once with its exact /vclaw command and closes the palette', async () => {
    for (const verb of VCLAW_VERBS) {
      const onVclawCommand = vi.fn()
      const onClose = vi.fn()
      // A fresh key remounts the host so every verb starts from an open palette.
      await act(async () => { root.render(<PaletteHost key={verb} onClose={onClose} onVclawCommand={onVclawCommand} />) })

      const dialog = paletteDialog()
      expect(dialog, `palette rendered for verb "${verb}"`).toBeTruthy()
      const entry = commandOptions(dialog).find((option) => option.querySelector('strong')?.textContent === `VClaw: ${verb}`)
      expect(entry, `entry labeled "VClaw: ${verb}" exists`).toBeTruthy()

      await act(async () => { entry!.click() })

      expect(onVclawCommand, `dispatch for verb "${verb}"`).toHaveBeenCalledTimes(1)
      expect(onVclawCommand, `dispatch payload for verb "${verb}"`).toHaveBeenCalledWith(`/vclaw ${verb}`)
      expect(onClose, `palette closes after "${verb}"`).toHaveBeenCalledTimes(1)
      expect(document.body.querySelector('[role="dialog"][aria-label="Command palette"]')).toBeNull()
    }
  })

  it('offers exactly the four consent verbs — no VClaw steer or pause rows', async () => {
    const onVclawCommand = vi.fn()
    const onClose = vi.fn()
    await act(async () => { root.render(<PaletteHost onClose={onClose} onVclawCommand={onVclawCommand} />) })

    const dialog = paletteDialog()
    const vclawLabels = optionLabels(dialog).filter((label) => label?.startsWith('VClaw:'))
    expect(vclawLabels).toEqual(VCLAW_LABELS)
    expect(optionLabels(dialog)).toEqual([...BASE_LABELS, ...VCLAW_LABELS])
    expect(dialog.textContent).not.toContain('VClaw: steer')
    expect(dialog.textContent).not.toContain('VClaw: pause')
  })

  it('renders no VClaw rows when onVclawCommand is not provided', async () => {
    const onClose = vi.fn()
    await act(async () => { root.render(<PaletteHost onClose={onClose} />) })

    const dialog = paletteDialog()
    expect(optionLabels(dialog)).toEqual(BASE_LABELS)
    expect(optionLabels(dialog).some((label) => label?.startsWith('VClaw:'))).toBe(false)
    expect(dialog.textContent).not.toContain('/vclaw')
  })
})
