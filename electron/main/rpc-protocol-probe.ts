import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { HarnessRpcAdapter, HarnessStartArgsInput } from './agent-rpc/harness-adapter'
import { redactedStderrTail } from './lib/process-detail'

export type RpcProtocolProbeResult =
  | { ok: true; protocolVersion: number }
  | { ok: false; reason: string }

/** Single line, control characters stripped, at most 200 characters. */
export function sanitizeProbeDetail(text: string): string {
  return redactedStderrTail(text)
}

const PROBE_REQUEST_ID = 'vizmaster-probe'
const DEFAULT_TIMEOUT_MS = 5_000
const MAX_OUTPUT_BYTES = 1024 * 1024
const KILL_GRACE_MS = 300

interface ProbeFrame {
  id?: unknown
  type?: unknown
  command?: unknown
  success?: unknown
  error?: unknown
  data?: unknown
}

/**
 * Bounded protocol negotiation probe: launches the harness CLI the way the
 * runtime would, sends one negotiate_protocol frame, and settles on the
 * response, a timeout, an early exit, an output overflow, or a spawn error.
 * Always kills the child and removes the temporary working directory, even on
 * thrown errors — a probe must never leak a process or a directory.
 */
export async function probeRpcProtocol(
  executable: string,
  options: {
    adapter: Pick<HarnessRpcAdapter, 'agentName' | 'negotiateProtocolVersion' | 'buildStartArgs'>
    startInput: HarnessStartArgsInput
    timeoutMs?: number
  },
): Promise<RpcProtocolProbeResult> {
  const negotiateProtocolVersion = options.adapter.negotiateProtocolVersion
  if (negotiateProtocolVersion === undefined) return { ok: false, reason: 'harness has no versioned protocol' }

  const cwd = await mkdtemp(join(tmpdir(), 'vizmaster-rpc-probe-'))
  let child: ChildProcess | null = null
  let timer: NodeJS.Timeout | undefined
  try {
    const args = options.adapter.buildStartArgs({ ...options.startInput, cwd })
    child = spawn(executable, args, { cwd, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })

    // Promise.withResolvers needs es2024 lib, which this repo's tsconfig does not target.
    let resolve!: (value: RpcProtocolProbeResult) => void
    const promise = new Promise<RpcProtocolProbeResult>((res) => { resolve = res })
    let settled = false
    let stdout = Buffer.alloc(0)
    let stderr = ''

    const settle = (value: RpcProtocolProbeResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }

    timer = setTimeout(() => settle({ ok: false, reason: 'timed out' }), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)

    child.stdout!.on('data', (chunk: Buffer) => {
      if (settled) return
      stdout = Buffer.concat([stdout, chunk])
      if (stdout.length > MAX_OUTPUT_BYTES) {
        settle({ ok: false, reason: 'output overflow' })
        return
      }
      let start = 0
      while (true) {
        const newline = stdout.indexOf(0x0a, start)
        if (newline === -1) break
        const line = stdout.subarray(start, newline).toString('utf8')
        start = newline + 1
        let frame: ProbeFrame
        try {
          frame = JSON.parse(line) as ProbeFrame
        } catch {
          continue
        }
        if (frame.id !== PROBE_REQUEST_ID || frame.type !== 'response' || frame.command !== 'negotiate_protocol') continue
        if (frame.success === true) {
          const data = frame.data as { protocolVersion?: unknown } | null | undefined
          const version = Number.isSafeInteger(data?.protocolVersion) ? (data!.protocolVersion as number) : negotiateProtocolVersion
          settle({ ok: true, protocolVersion: version })
        } else {
          const error = typeof frame.error === 'string' ? sanitizeProbeDetail(frame.error) : ''
          settle({ ok: false, reason: error || 'protocol negotiation refused' })
        }
        return
      }
    })

    child.stderr!.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    child.stdin!.on('error', () => {})
    child.once('error', (error: Error) => {
      settle({ ok: false, reason: sanitizeProbeDetail(error.message) || 'failed to spawn' })
    })
    child.once('close', (code, signal) => {
      const detail = sanitizeProbeDetail(stderr)
      if (code !== 0 && code !== null) {
        settle({ ok: false, reason: detail || `exited early (code ${code})` })
      } else {
        settle({ ok: false, reason: detail || `exited early (${code ?? signal ?? 'unknown'})` })
      }
    })
    child.stdin!.end(`${JSON.stringify({ id: PROBE_REQUEST_ID, type: 'negotiate_protocol', protocolVersion: negotiateProtocolVersion })}\n`)

    return await promise
  } catch (error) {
    return { ok: false, reason: sanitizeProbeDetail(error instanceof Error ? error.message : String(error)) || 'probe failed' }
  } finally {
    clearTimeout(timer)
    await killChild(child)
    await rm(cwd, { recursive: true, force: true }).catch(() => {})
  }
}

async function killChild(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  // es2024 lib is not targeted; resolve manually.
  let resolveExited!: () => void
  const exited = new Promise<void>((res) => { resolveExited = res })
  child.once('close', () => resolveExited())
  child.kill('SIGTERM')
  await Promise.race([exited, delay(KILL_GRACE_MS)])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  await Promise.race([exited, delay(KILL_GRACE_MS)])
}
