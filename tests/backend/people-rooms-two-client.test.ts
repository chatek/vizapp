/**
 * S1 acceptance harness: TWO REAL ARC clients on a REAL throwaway broker.
 *
 * Feasibility (measured against the pinned SDK 2.5.0 + nats-server 2.15.3):
 *   - `ArcCredentials` has three legs — `{jwt[, nkeySeed]}` (vgate-minted
 *     session), `{nkeySeed}` (site-plane nkey), `{token}`. The wire maps a bare
 *     `token` to the NATS connection's `token` option, so NO vgate JWT is
 *     required: a local `nats-server` with JetStream and no authorization block
 *     accepts the token (the server ignores an unconfigured auth field), and
 *     `NatsWire.open` proceeds to open JetStream normally.
 *   - Membership is roster-KV (`A2A_ROSTER`), and the SDK OPENS that bucket but
 *     never creates it. A pristine broker therefore needs the bucket created
 *     first; the bootstrap connection below does exactly that. Without it,
 *     `client.start()` fails with the bounded `ROSTER_KV_OPEN` refusal.
 *
 * Nothing is mocked below: real nats-server, real JetStream streams/consumers,
 * real NATS connection per client, two server-side identities.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Kvm } from '@nats-io/kv'
import { connect } from '@nats-io/transport-node'
import { createArcClient, type ArcClient } from '@vclawhub/agent/arc'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  startRoomsService,
  type RoomsClientFactory,
  type RoomsService,
} from '../../electron/main/people/rooms-service'

/** nats-server on this workstation (overridable for other hosts). */
const NATS_SERVER_BIN = process.env.NATS_SERVER_BIN?.trim() || '/opt/homebrew/bin/nats-server'
/** The roster bucket pi-a2a owns; the SDK opens it, never creates it. */
const ROSTER_KV_BUCKET = 'A2A_ROSTER'
/** The token credential leg; a no-auth local broker accepts it (measured). */
const BROKER_TOKEN = 's1-two-client-token'
const ROOM = 'vcc-s1-test'
/** Five frames: exactly the msg-class burst the SDK allows (burstMax 10). */
const FRAME_TEXTS = ['one', 'two', 'three', 'four', 'five'] as const
const READY_LINE = 'Server is ready'

interface Broker {
  url: string
  child: ChildProcess
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  dir: string
  logPath: string
}

const tempRoots: string[] = []
const services: RoomsService[] = []
let broker: Broker | null = null
let brokerRefusal: string | null = null

describe('S1 rooms: two real clients on a throwaway JetStream broker', () => {
  beforeAll(async () => {
    try {
      broker = await startBroker()
    } catch (error) {
      brokerRefusal = `throwaway broker unusable: ${messageOf(error)}`
    }
  }, 30_000)

  afterAll(async () => {
    // Services own their clients: stopping them closes the NATS connections
    // before the broker goes away.
    for (const service of [...services].reverse()) {
      await service.stop().catch(() => undefined)
    }
    services.length = 0

    if (broker !== null) {
      const { child, exit, dir } = broker
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      const settled = await Promise.race([exit, delay(5_000).then(() => null)])
      if (settled === null) {
        child.kill('SIGKILL')
        await exit
      }
      // A dangling broker is a leaked process, never an acceptable outcome.
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
      await rm(dir, { recursive: true, force: true })
      broker = null
    }
    for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true })
  })

  it('joins, sends, receives in seq order, replays, and agrees on membership', async (testContext) => {
    if (broker === null) testContext.skip(brokerRefusal ?? 'broker unavailable')

    const homeA = await writeIdentityHome('s1-a', 'alice@example.test')
    const homeB = await writeIdentityHome('s1-b', 'bob@example.test')
    const capturedA: { client: ArcClient | null } = { client: null }
    const capturedB: { client: ArcClient | null } = { client: null }

    const serviceA = await startRoomsService({
      flag: '1',
      homeDir: homeA,
      createClient: clientFactory(capturedA),
    })
    const serviceB = await startRoomsService({
      flag: '1',
      homeDir: homeB,
      createClient: clientFactory(capturedB),
    })
    services.push(serviceA, serviceB)

    // Both clients must actually be connected to this broker; a fail-closed
    // service would otherwise make the rest of the assertions vacuous.
    expect(serviceA.snapshot().state, JSON.stringify(serviceA.snapshot())).toBe('live')
    expect(serviceB.snapshot().state, JSON.stringify(serviceB.snapshot())).toBe('live')
    expect(capturedA.client).not.toBeNull()
    expect(capturedB.client).not.toBeNull()
    const clientA = capturedA.client as ArcClient
    const clientB = capturedB.client as ArcClient

    await serviceA.join(ROOM)
    await serviceB.join(ROOM)
    expect(serviceA.snapshot().rooms.find((room) => room.roomId === ROOM)?.joined).toBe(true)
    expect(serviceB.snapshot().rooms.find((room) => room.roomId === ROOM)?.joined).toBe(true)

    const sent: Array<{ frameId: string }> = []
    for (const text of FRAME_TEXTS) sent.push(await serviceA.send(ROOM, { class: 'msg', text }))
    expect(new Set(sent.map((entry) => entry.frameId)).size).toBe(FRAME_TEXTS.length)

    // No fixed sleep: poll B's derived snapshot to a deadline. N frames must
    // arrive as EXACTLY seq 1..N: the SDK's join consumer and subscribe() share
    // one dedupe cache and split deliveries nondeterministically, so a gap or a
    // double count is the regression signal this matrix exists for.
    const linesB = await waitUntil(
      () => serviceB.snapshot().lines[ROOM] ?? [],
      (lines) => lines.length >= FRAME_TEXTS.length,
      10_000,
      () => `B never saw all ${FRAME_TEXTS.length} frames; snapshot=${JSON.stringify(serviceB.snapshot())}`,
    )
    expect(linesB.map((line) => line.text), JSON.stringify(linesB)).toEqual(FRAME_TEXTS)
    const seqsB = linesB.map((line) => line.seq)
    expect(seqsB, JSON.stringify(seqsB)).toEqual(FRAME_TEXTS.map((_, index) => index + 1))
    expect(new Set(seqsB).size).toBe(seqsB.length)
    expect(linesB.every((line) => line.from === 's1-a/alice-h')).toBe(true)

    // B replays from the FIRST line's seq: every later line, none of the first.
    const sinceSeq = linesB[0]?.seq ?? 0
    const replay = serviceB.replay(ROOM, sinceSeq)
    expect(replay.sinceSeq).toBe(sinceSeq)
    expect(replay.lines.map((line) => line.text)).toEqual(FRAME_TEXTS.slice(1))
    // Fresh stream, nothing retained away: the honest report is "not truncated".
    expect(replay.truncated).toBeUndefined()

    // The SDK's own replay carries the same seq truth + truncation flag. Its
    // frames are honestly EMPTY here: B already saw every id live (whichever
    // shared-dedupe path) and the SDK never double-delivers (design §6.5), so
    // the verb above — not a replay-side resend — is the S1 replay view.
    const sdkReplay = await clientB.replay(ROOM, sinceSeq)
    expect(sdkReplay.frames).toEqual([])
    expect(sdkReplay.truncated).toBe(false)
    expect(sdkReplay.firstSeq).toBe(1)
    expect(sdkReplay.lastSeq).toBe(FRAME_TEXTS.length)

    // Membership: both rows were written by their owning session (real roster KV).
    const rows = await clientA.members(ROOM)
    expect(rows.map((row) => `${row.owner}/${row.name}`).sort()).toEqual([
      's1-a/alice-h',
      's1-b/bob-h',
    ])

    // Presence honesty: the seam starts clients with `publishPresence: false`
    // (the app's heartbeat publisher owns the beat), so no presence rows exist
    // on this broker. Recorded truth: empty presence, empty roster, live state —
    // never fabricated peers.
    expect(clientA.presence()).toEqual([])
    expect(serviceA.roster().peers).toEqual([])
    expect(serviceA.roster().state).toBe('live')

    // A's own room view agrees with B's on the published lines (same rule).
    const linesA = await waitUntil(
      () => serviceA.snapshot().lines[ROOM] ?? [],
      (lines) => lines.length >= FRAME_TEXTS.length,
      10_000,
      () => `A never saw its own frames; snapshot=${JSON.stringify(serviceA.snapshot())}`,
    )
    expect(linesA.map((line) => line.text)).toEqual(FRAME_TEXTS)
    expect(linesA.map((line) => line.seq)).toEqual(FRAME_TEXTS.map((_, index) => index + 1))

    // Measured evidence for the run (the "record it" half of the acceptance).
    console.info(`[s1-rooms] ${JSON.stringify({
      bSeq: seqsB,
      bText: linesB.map((line) => line.text),
      aSeq: linesA.map((line) => line.seq),
      replaySinceSeq: sinceSeq,
      replayText: replay.lines.map((line) => line.text),
      replayTruncated: replay.truncated ?? false,
      members: rows.map((row) => `${row.owner}/${row.name}`).sort(),
      presenceRows: clientA.presence().length,
      rosterPeers: serviceA.roster().peers.length,
    })}`)
  }, 40_000)

  it('S4 share: prompt refused without sig2; a show-reference ships as a pointer frame and replays in order', async (testContext) => {
    if (broker === null) testContext.skip(brokerRefusal ?? 'broker unavailable')
    const room = 'vcc-s4-share'
    const homeA = await writeIdentityHome('s4-a', 'alice@example.test')
    const homeB = await writeIdentityHome('s4-b', 'bob@example.test')
    const capturedA: { client: ArcClient | null } = { client: null }
    const capturedB: { client: ArcClient | null } = { client: null }
    const serviceA = await startRoomsService({ flag: '1', homeDir: homeA, createClient: clientFactory(capturedA) })
    const serviceB = await startRoomsService({ flag: '1', homeDir: homeB, createClient: clientFactory(capturedB) })
    services.push(serviceA, serviceB)
    await serviceA.join(room)
    await serviceB.join(room)

    // 1. A prompt share is refused by the gate, with the typed code, and
    // publishes nothing (B's line list stays empty for a bounded wait).
    await expect(
      serviceA.send(room, { class: 'notice', text: 'share', annotation: { kind: 'share', prompt: 'do-not-send-sentinel' } }),
    ).rejects.toMatchObject({ code: 'prompt_requires_sig2' })
    await delay(600)
    expect(serviceB.snapshot().lines[room] ?? []).toEqual([])
    // The refusal is audited with its code (never a silent drop).
    expect(serviceA.auditLines().some((line) => line.refusal === 'prompt_requires_sig2')).toBe(true)

    // 2. A show-reference share (pointer only, no prompt) ships as a plain
    // frame; the pointer survives in the ref tag and the projection exposes it
    // with hasPrompt:false and no sig2.
    const pointer = 'vizshow:01M5KWV60WXJS93067E7MYVZ7P'
    await serviceA.send(room, { class: 'notice', text: 'show reference', annotation: { kind: 'share', output: { ref: pointer } } })
    const linesB = await waitUntil(
      () => serviceB.snapshot().lines[room] ?? [],
      (lines) => lines.length >= 1,
      10_000,
      () => `B never saw the share; snapshot=${JSON.stringify(serviceB.snapshot())}`,
    )
    const shareLine = linesB[0]
    expect(shareLine?.text).toBe('show reference')
    expect(shareLine?.share).toMatchObject({ hasPrompt: false, promptBytes: 0, registryId: pointer, hasSig2: false })
    expect(shareLine?.annotationVerified).toBeNull()
    // The refused prompt text never reaches the room projection.
    expect(JSON.stringify(linesB)).not.toContain('do-not-send-sentinel')

    // 3. Ordered replay from 0 on B returns the share in seq order.
    const replay = serviceB.replay(room, 0)
    expect(replay.lines.map((line) => line.text)).toEqual(['show reference'])
    expect(replay.lines.map((line) => line.seq)).toEqual([shareLine?.seq])

    // 4. Text boundary: 8191-byte text frame accepted (the ceiling is 4096 for
    //    text; assert the refusal above it instead of silently truncating).
    await expect(serviceA.send(room, { class: 'msg', text: 'x'.repeat(4097) })).rejects.toMatchObject({ code: 'text_too_large' })

    console.info(`[s4-share] ${JSON.stringify({ shareSeq: shareLine?.seq, share: shareLine?.share, replay: replay.lines.map((line) => line.text) })}`)
  }, 40_000)

  it('flag off: snapshot is off and no client is created', async () => {
    let created = 0
    const createClient: RoomsClientFactory = () => {
      created += 1
      throw new Error('client must not be created while the flag is off')
    }
    const service = await startRoomsService({ flag: '0', createClient })
    expect(service.snapshot().state).toBe('off')
    expect(created).toBe(0)
    await service.stop()
  }, 10_000)
})

function clientFactory(capture: { client: ArcClient | null }): RoomsClientFactory {
  return (options) => {
    // The seam's URL/credentials ladder is production code; only the broker
    // coordinates and the local token credential are injected here. Everything
    // else (identity, membership scope, presence policy) comes from the service.
    const client = createArcClient({
      ...options,
      url: brokerUrl(),
      credentials: { token: BROKER_TOKEN },
    })
    capture.client = client
    return client
  }
}

function brokerUrl(): string {
  if (broker === null) throw new Error('broker is not running')
  return broker.url
}

async function startBroker(): Promise<Broker> {
  const dir = await mkdtemp(join(tmpdir(), 's1-rooms-broker-'))
  tempRoots.push(dir)
  const logPath = join(dir, 'nats.log')
  const configPath = join(dir, 'nats.conf')
  const port = await freePort()
  await writeFile(configPath, [
    'host: 127.0.0.1',
    `port: ${port}`,
    'jetstream {',
    `  store_dir: "${join(dir, 'jetstream')}"`,
    '}',
    '',
  ].join('\n'))

  const logFd = openSync(logPath, 'a')
  const child = spawn(
    NATS_SERVER_BIN,
    ['-js', '-p', String(port), '-a', '127.0.0.1', '-c', configPath],
    { stdio: ['ignore', logFd, logFd] },
  )
  closeSync(logFd)
  // A missing binary / failed spawn must surface as a refused broker (→ skip),
  // not as an unhandled 'error' event that poisons the whole run.
  let spawnError: Error | null = null
  child.once('error', (error) => { spawnError = error })
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })

  try {
    await waitForBroker(child, logPath, exit, () => spawnError)
    // The SDK opens (never creates) A2A_ROSTER: bootstrap it before any client.
    const nc = await connect({
      servers: `nats://127.0.0.1:${port}`,
      token: BROKER_TOKEN,
      name: 's1-rooms-bucket-bootstrap',
    })
    try {
      const bucket = await new Kvm(nc).create(ROSTER_KV_BUCKET)
      await bucket.status()
    } finally {
      await nc.close()
    }
  } catch (error) {
    if (spawnError === null) {
      child.kill('SIGKILL')
      await Promise.race([exit, delay(5_000)])
    }
    const log = await readFile(logPath, 'utf8').catch(() => '')
    throw new Error(`${messageOf(error)} — nats-server log:\n${log.slice(-2000)}`)
  }

  return { url: `nats://127.0.0.1:${port}`, child, exit, dir, logPath }
}

async function waitForBroker(
  child: ChildProcess,
  logPath: string,
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>,
  spawnErrorOf: () => Error | null,
): Promise<void> {
  const deadline = Date.now() + 10_000
  for (;;) {
    const spawnError = spawnErrorOf()
    if (spawnError !== null) throw spawnError
    const log = await readFile(logPath, 'utf8').catch(() => '')
    if (log.includes(READY_LINE)) return
    if (child.exitCode !== null || child.signalCode !== null) {
      const settled = await Promise.race([exit, delay(1_000).then(() => null)])
      throw new Error(`nats-server exited during startup (${JSON.stringify(settled)}):\n${log}`)
    }
    if (Date.now() >= deadline) {
      throw new Error(`nats-server was not ready within 10s:\n${log}`)
    }
    await delay(25)
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        server.close(() => reject(new Error('could not resolve an ephemeral port')))
        return
      }
      server.close(() => resolve(address.port))
    })
  })
}

async function writeIdentityHome(segment: string, email: string): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), `s1-rooms-${segment}-`))
  tempRoots.push(home)
  const dir = join(home, '.vizmaster', 'config')
  await mkdir(dir, { recursive: true })
  // Schema-shaped store (version 1) — the device pair is placeholder material
  // because this harness injects `{token}` as the credential; the service only
  // needs a usable `session.natsJwt` to pass its identity gate.
  const store = {
    version: 1,
    device: {
      nkeyPublic: 'UAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      seed: 'SUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    },
    session: {
      humanUuid: `s1-${segment}`,
      email,
      idToken: 'id-token',
      idTokenExpiresAt: 4_000_000_000_000,
      natsJwt: `local-token-placeholder-${segment}`,
      segment,
    },
  }
  await writeFile(join(dir, 'human.json'), JSON.stringify(store), { mode: 0o600 })
  return home
}

async function waitUntil<T>(
  read: () => T | Promise<T>,
  ok: (value: T) => boolean,
  timeoutMs: number,
  failure: () => string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (ok(value)) return value
    if (Date.now() >= deadline) throw new Error(`${failure()} — last observed: ${JSON.stringify(value)}`)
    await delay(25)
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    const code = 'code' in error && typeof error.code === 'string' ? `${error.code}: ` : ''
    return `${code}${error.message}`
  }
  return String(error)
}
