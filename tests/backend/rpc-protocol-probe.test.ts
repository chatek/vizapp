import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HarnessRpcAdapter, HarnessStartArgsInput } from '../../electron/main/agent-rpc/harness-adapter'
import { probeRpcProtocol, sanitizeProbeDetail, type RpcProtocolProbeResult } from '../../electron/main/rpc-protocol-probe'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Minimal probe adapter: argv stays constant, negotiation version is configurable. */
function fakeAdapter(negotiateProtocolVersion?: number): Pick<HarnessRpcAdapter, 'agentName' | 'negotiateProtocolVersion' | 'buildStartArgs'> {
  return {
    agentName: 'Fake',
    negotiateProtocolVersion,
    buildStartArgs: () => ['--mode', 'rpc'],
  }
}

function startInput(): HarnessStartArgsInput {
  return { cwd: process.cwd(), environment: {} }
}

interface FakeScriptOptions {
  /** JavaScript the fake runs for each stdin line; `command` holds the parsed frame. */
  lineHandler: string
}

function fakeBinary(options: FakeScriptOptions): string {
  const cwd = mkdtempSync(join(tmpdir(), 'vizmaster-rpc-probe-test-'))
  dirs.push(cwd)
  const executable = join(cwd, 'fake-harness.cjs')
  writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  ${options.lineHandler}
})
`)
  chmodSync(executable, 0o755)
  return executable
}

async function probe(executable: string, negotiateProtocolVersion?: number, timeoutMs?: number): Promise<RpcProtocolProbeResult> {
  return probeRpcProtocol(executable, { adapter: fakeAdapter(negotiateProtocolVersion), startInput: startInput(), timeoutMs })
}

describe('probeRpcProtocol', () => {
  it('returns ok true with the negotiated version when the harness accepts v2', async () => {
    const executable = fakeBinary({
      lineHandler: `if (command.type === 'negotiate_protocol') send({ id: command.id, type: 'response', command: 'negotiate_protocol', success: true, data: { protocolVersion: command.protocolVersion } })`,
    })
    await expect(probe(executable, 2)).resolves.toEqual({ ok: true, protocolVersion: 2 })
  })

  it('falls back to the requested version when data omits protocolVersion', async () => {
    const executable = fakeBinary({
      lineHandler: `if (command.type === 'negotiate_protocol') send({ id: command.id, type: 'response', command: 'negotiate_protocol', success: true, data: {} })`,
    })
    await expect(probe(executable, 3)).resolves.toEqual({ ok: true, protocolVersion: 3 })
  })

  it('returns ok false with the harness error text when negotiation is refused', async () => {
    const executable = fakeBinary({
      lineHandler: `if (command.type === 'negotiate_protocol') send({ id: command.id, type: 'response', command: 'negotiate_protocol', success: false, error: 'Unsupported protocol version' })`,
    })
    const result = await probe(executable, 2)
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reason).toContain('Unsupported protocol version')
  })

  it('falls back to a generic refusal reason when success is false without error text', async () => {
    const executable = fakeBinary({
      lineHandler: `if (command.type === 'negotiate_protocol') send({ id: command.id, type: 'response', command: 'negotiate_protocol', success: false })`,
    })
    await expect(probe(executable, 2)).resolves.toEqual({ ok: false, reason: 'protocol negotiation refused' })
  })

  it('reports an early exit for a harness that dies with a non-zero code', async () => {
    const executable = fakeBinary({ lineHandler: `process.exit(7)` })
    const result = await probe(executable, 2)
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reason).toMatch(/exited early|process\.exit/)
  })

  it('reports a sanitized stderr tail when the harness exits with an error', async () => {
    const executable = fakeBinary({ lineHandler: `process.stderr.write('boom: cannot start\\n'); process.exit(1)` })
    const result = await probe(executable, 2)
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reason).toContain('boom: cannot start')
  })

  // Exercises the probe's real timeout against a silent child; the timer is
  // inside probeRpcProtocol, so deterministic clock control would not test it.
  it('times out when the harness never answers', async () => {
    // The probe ends the child's stdin after writing the frame, so a script that
    // merely stays silent exits 0 before the timer fires; keep THIS child alive.
    const executable = fakeBinary({ lineHandler: `setInterval(() => {}, 10_000) // stay alive for the probe timer` })
    await expect(probe(executable, 2, 300)).resolves.toEqual({ ok: false, reason: 'timed out' })
  })

  // Real timers are the subject here: the flood lives in a child process the
  // test cannot drive with fake timers, and the probe's own timeout must run
  // on the platform clock.
  it('reports output overflow when stdout floods past the cap', async () => {
    const executable = fakeBinary({ lineHandler: `setInterval(() => { process.stdout.write('x'.repeat(65536) + '\\n') }, 5)` })
    const result = await probe(executable, 2)
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.reason).toBe('output overflow')
  }, 15_000)

  it('does not spawn when the adapter has no versioned protocol', async () => {
    await expect(probe(join(tmpdir(), 'definitely-not-a-real-binary-xyz'), undefined)).resolves.toEqual({
      ok: false,
      reason: 'harness has no versioned protocol',
    })
  })
})

describe('sanitizeProbeDetail', () => {
  it('strips control characters, collapses to one line, and caps at 200 characters', () => {
    expect(sanitizeProbeDetail('noise\nline2\u001b[31mred\u001b[0m\ttail')).toBe('line2redtail')
    // A token-shaped run is secret-redacted rather than truncated…
    expect(sanitizeProbeDetail('a'.repeat(300))).toBe('[redacted]')
    // …while prose-like input is capped at 200 characters.
    expect(sanitizeProbeDetail('a b '.repeat(75)).length).toBe(200)
  })

  it('redacts long secret-looking tokens', () => {
    expect(sanitizeProbeDetail('token sk-live-abcdef1234567890abcdef')).toContain('[redacted]')
  })
})
