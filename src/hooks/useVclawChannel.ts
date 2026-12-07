import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { loadVclawChannelEntries, normalizeVclawCommand, parseVclawChannelEvent, saveVclawChannelEntries } from '@/lib/vclaw-channel'
import type { VclawChannelEntry, VclawChannelPayload } from '@/lib/vclaw-channel'
import type { PrimeWorkApi } from '@/types/api'

const MAX_ENTRIES = 100
const BUSY_TIMEOUT_MS = 30_000
const MAX_ERROR_TEXT = 240
const DISABLED_REASON = 'Open a project to use the VClaw channel.'

interface VclawChannelRuntime {
  cwd: string
  runtimeId: string
}

export interface VclawChannelState {
  entries: VclawChannelEntry[]
  busy: boolean
  disabledReason?: string
  isChannelRuntime(runtimeId: string): boolean
  run(command: string): void
}

function boundError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const text = raw.trim()
  if (!text) return 'VClaw command failed.'
  return text.length > MAX_ERROR_TEXT ? `${text.slice(0, MAX_ERROR_TEXT)}…` : text
}

/**
 * The VClaw inspector tab's own OMP runtime. Kept separate from the main
 * workspace runtime so `/vclaw` traffic lands only in the VClaw channel and
 * never in the main transcript.
 */
export function useVclawChannel({ bridge, cwd }: { bridge: PrimeWorkApi | null; cwd?: string }): VclawChannelState {
  const [entries, setEntriesState] = useState<VclawChannelEntry[]>([])
  const [busy, setBusyState] = useState(false)
  const entriesRef = useRef<VclawChannelEntry[]>([])
  const busyRef = useRef(false)
  const busyTokenRef = useRef(0)
  const cwdRef = useRef<string | undefined>(undefined)
  const seqRef = useRef(0)
  const runtimeRef = useRef<VclawChannelRuntime | null>(null)
  const startRef = useRef<{ cwd: string; generation: number; promise: Promise<string> } | null>(null)
  const generationRef = useRef(0)
  const timerRef = useRef<number | null>(null)

  const clearBusy = useCallback(() => {
    busyTokenRef.current += 1
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (!busyRef.current) return
    busyRef.current = false
    setBusyState(false)
  }, [])

  const commitEntries = useCallback((next: VclawChannelEntry[], persist: boolean) => {
    entriesRef.current = next
    setEntriesState(next)
    const currentCwd = cwdRef.current
    if (persist && currentCwd) saveVclawChannelEntries(currentCwd, next)
  }, [])

  const append = useCallback((payload: VclawChannelPayload) => {
    const ts = Date.now()
    const entry: VclawChannelEntry = { ...payload, id: `${payload.kind}-${ts}-${seqRef.current++}`, ts }
    commitEntries([...entriesRef.current, entry].slice(-MAX_ENTRIES), true)
  }, [commitEntries])

  // Workspace switch (or unmount) tears the channel runtime down; a runtime
  // that finishes starting for a stale workspace stops itself in ensureRuntime.
  useEffect(() => {
    cwdRef.current = cwd
    generationRef.current += 1
    commitEntries([], false)
    commitEntries(cwd ? loadVclawChannelEntries(cwd) : [], false)
    return () => {
      generationRef.current += 1
      startRef.current = null
      const runtime = runtimeRef.current
      runtimeRef.current = null
      clearBusy()
      if (bridge && runtime) void bridge.agent.stop(runtime.runtimeId).catch(() => false)
    }
  }, [bridge, cwd, commitEntries, clearBusy])

  // One subscription for the price of one bridge; foreign runtime ids are not
  // this hook's traffic.
  useEffect(() => {
    if (!bridge) return
    return bridge.agent.onEvent(({ runtimeId, event }) => {
      const runtime = runtimeRef.current
      if (!runtime || runtime.runtimeId !== runtimeId) return
      const type = typeof event.type === 'string' ? event.type : ''
      if (type === 'runtime_exit') {
        runtimeRef.current = null
        startRef.current = null
        clearBusy()
      } else if (type === 'agent_end') {
        clearBusy()
      }
      const payload = parseVclawChannelEvent(event)
      if (payload) {
        append(payload)
        if (payload.kind === 'output') clearBusy()
      }
    })
  }, [bridge, append, clearBusy])

  const ensureRuntime = useCallback(async (targetCwd: string): Promise<string> => {
    if (!bridge) throw new Error(DISABLED_REASON)
    const existing = runtimeRef.current
    if (existing?.cwd === targetCwd) return existing.runtimeId
    const starting = startRef.current
    if (starting?.cwd === targetCwd) return starting.promise
    const generation = generationRef.current
    const promise = bridge.agent.start({ cwd: targetCwd, harness: 'omp' }).then((runtime) => {
      if (generationRef.current !== generation || cwdRef.current !== targetCwd) {
        void bridge.agent.stop(runtime.runtimeId).catch(() => false)
        throw new Error('VClaw channel moved to another project.')
      }
      runtimeRef.current = { cwd: targetCwd, runtimeId: runtime.runtimeId }
      return runtime.runtimeId
    })
    startRef.current = { cwd: targetCwd, generation, promise }
    try {
      return await promise
    } finally {
      if (startRef.current?.promise === promise) startRef.current = null
    }
  }, [bridge])

  const run = useCallback((command: string) => {
    const message = normalizeVclawCommand(command)
    if (!message) return
    const activeBridge = bridge
    const targetCwd = cwdRef.current
    if (!activeBridge || !targetCwd || busyRef.current) return

    const token = busyTokenRef.current + 1
    busyTokenRef.current = token
    busyRef.current = true
    setBusyState(true)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      if (busyTokenRef.current === token) clearBusy()
    }, BUSY_TIMEOUT_MS)

    void (async () => {
      try {
        const runtimeId = await ensureRuntime(targetCwd)
        if (cwdRef.current !== targetCwd) {
          if (busyTokenRef.current === token) clearBusy()
          return
        }
        append({ kind: 'command', text: message })
        await activeBridge.agent.command(runtimeId, { type: 'prompt', message })
      } catch (error) {
        if (cwdRef.current === targetCwd) append({ kind: 'notice', tone: 'error', text: boundError(error) })
        if (busyTokenRef.current === token) clearBusy()
      }
    })()
  }, [append, bridge, clearBusy, ensureRuntime])

  const isChannelRuntime = useCallback((runtimeId: string) => runtimeRef.current?.runtimeId === runtimeId, [])

  const disabledReason = !bridge || !cwd ? DISABLED_REASON : undefined
  return useMemo(
    () => ({ entries, busy, disabledReason, isChannelRuntime, run }),
    [entries, busy, disabledReason, isChannelRuntime, run],
  )
}
