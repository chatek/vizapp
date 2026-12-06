#!/usr/bin/env node
/**
 * a2ui-replay-acceptance.mjs — reproducible replay acceptance against a REAL
 * NATS broker with JetStream (not the fake wire).
 *
 * What it does, end to end:
 *   1. Launches an ephemeral `nats-server -js` on a random free port with a
 *      temp store (skipped when `--url` / `A2A_REPLAY_NATS_URL` points at an
 *      already-running broker).
 *   2. Provisions the `A2A_ROSTER` KV bucket the SDK's membership adapter
 *      opens (client call, create-or-open).
 *   3. Generates an NKey seed with the vendored SDK's nkeys dependency
 *      (`@nats-io/nkeys`) and writes a temporary human-store fixture under a
 *      temp HOME that passes `humanIdentityFromStore`. The seed is NEVER
 *      printed or committed.
 *   4. Starts a sender and a reader `ArcClient` from `@vclawhub/agent/arc` on
 *      an isolated room. The sender publishes ONE read-only PersonCard A2UI
 *      batch (`class:'a2ui'`, payload in `text`, pinned catalog,
 *      `sendDataModel:false`, no actions). The reader is configured with NO
 *      rooms — see the join-consumer dedupe trap in the lane doc — and calls
 *      `replay(room, 0)`.
 *   5. Asserts exactly one replayed `class:'a2ui'` frame whose parsed `text`
 *      deep-equals the sent batch, with a present `sig` that verifies against
 *      the generated public key.
 *   6. Cleans up clients, server process, and temp files; prints ONE JSON
 *      evidence object to stdout.
 *
 * Usage:
 *   node scripts/release/a2ui-replay-acceptance.mjs            # own broker
 *   node scripts/release/a2ui-replay-acceptance.mjs --url nats://127.0.0.1:4222
 *
 * Requires `nats-server` on PATH when no `--url` is given.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { Kvm } from '@nats-io/kv'
import { createUser } from '@nats-io/nkeys'
import { connect } from '@nats-io/transport-node'
import {
  createArcClient,
  publicKeyFromSeed,
  verifyFrameSignature,
} from '@vclawhub/agent/arc'

/** The bucket pi-a2a 0.6.0+ owns — mirror of arc/membership-kv.ts's constant. */
const ROSTER_KV_BUCKET = 'A2A_ROSTER'
/** Same tag the main-process A2UI service pins on the frame. */
const A2UI_SURFACE_TAG = '+arc.tikoly.com/a2ui'
/** The pinned VizMaster A2UI catalog id (electron/main/a2ui.ts). */
const A2UI_CATALOG_ID = 'https://vizmaster.app/a2ui/catalog/v1'

// ---------------------------------------------------------------------------
// A2UI batch builder — mirrors electron/main/people/a2ui-card.ts's flat
// vocabulary (the .ts module is not importable from plain node).
// ---------------------------------------------------------------------------

/**
 * Build the read-only PersonCard batch: exactly two A2UI v1.0 wire messages,
 * `createSurface` (pinned catalog, `sendDataModel:false`) then
 * `updateComponents`. No message carries an `action`.
 */
/**
 * @param {string} roomId
 * @param {string} handle
 * @param {string} surfaceId
 * @returns {{ surfaceId: string, messages: Array<Record<string, unknown>> }}
 */
export function buildAcceptanceBatch(roomId, handle, surfaceId) {
  const createSurface = {
    version: '1.0',
    surfaceId,
    catalogId: A2UI_CATALOG_ID,
    sendDataModel: false,
    createSurface: {
      surfaceId,
      catalogId: A2UI_CATALOG_ID,
      sendDataModel: false,
    },
  }
  const updateComponents = {
    version: '1.0',
    surfaceId,
    updateComponents: [
      { id: 'root', component: 'Column', children: ['person', 'callout'] },
      {
        id: 'person',
        component: 'PersonCard',
        name: 'Replay Acceptance',
        handle,
      },
      {
        id: 'callout',
        component: 'Callout',
        title: 'Read-only card',
        body: 'Replay acceptance card. It carries no actions — nothing here can mutate state.',
        tone: 'info',
      },
    ],
  }
  return { surfaceId, messages: [createSurface, updateComponents] }
}

// ---------------------------------------------------------------------------
// Human-store fixture — the temp HOME file that passes
// `humanIdentityFromStore` (electron/main/roster-presence-publisher.ts):
// version 1, device {nkeyPublic, seed}, session {humanUuid, email, idToken,
// idTokenExpiresAt, non-empty natsJwt, segment}.
// ---------------------------------------------------------------------------

/**
 * Build a human-store fixture object. `nkeyPublic`/`seed` come from the
 * generated NKey pair; `natsJwt` is a placeholder that is NEVER handed to a
 * client (credentials here are `{ nkeySeed }` only, and jwt precedence is
 * never exercised).
 */
export function buildHumanStoreFixture({ nkeyPublic, seed }) {
  return {
    version: 1,
    device: { nkeyPublic, seed },
    session: {
      humanUuid: randomUUID(),
      email: 'acceptance@vizmaster.test',
      idToken: 'acceptance-id-token',
      idTokenExpiresAt: Date.now() + 60 * 60 * 1000,
      natsJwt: 'acceptance-placeholder-jwt.never-used-as-credentials',
      segment: 'personal',
    },
  }
}

/** Write the fixture under `<home>/.vizmaster/config/human.json`. */
export async function writeHumanStoreFixture(home, fixture) {
  const configDir = path.join(home, '.vizmaster', 'config')
  await fs.mkdir(configDir, { recursive: true })
  const storePath = path.join(configDir, 'human.json')
  await fs.writeFile(storePath, JSON.stringify(fixture, null, 2), { mode: 0o600 })
  return storePath
}

// ---------------------------------------------------------------------------
// NKey seed generation — via the vendored SDK's nkeys dependency.
// ---------------------------------------------------------------------------

/** Generate a fresh NKey seed string. NEVER log the return value. */
export function generateNkeySeed() {
  return Buffer.from(createUser().getSeed()).toString('utf8')
}

// ---------------------------------------------------------------------------
// Broker lifecycle
// ---------------------------------------------------------------------------

function isDirectRun() {
  const entry = process.argv[1]
  return entry !== undefined && path.resolve(entry) === path.resolve(import.meta.filename)
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = /** @type {import('node:net').AddressInfo} */ (server.address())
      const { port } = address
      server.close(() => resolve(port))
    })
  })
}

function failBlocker(message) {
  // Clear, actionable blocker — never a stack trace, never credential text.
  console.error(JSON.stringify({ blocked: true, reason: message }))
  process.exit(2)
}

async function natsServerVersion(executable) {
  return new Promise((resolve) => {
    const child = spawn(executable, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.on('error', () => resolve('unknown'))
    child.on('close', () => {
      const match = /v?\d+\.\d+\.\d+/.exec(out)
      resolve(match ? match[0].replace(/^v/, '') : out.trim() || 'unknown')
    })
  })
}

/** Launch an ephemeral `nats-server -js`; resolves once the port answers. */
async function startEphemeralBroker({ storeDir, homeDir }) {
  const executable = process.platform === 'win32' ? 'nats-server.exe' : 'nats-server'
  const onPath = await new Promise((resolve) => {
    const probe = spawn(executable, ['--version'], { stdio: 'ignore' })
    probe.on('error', () => resolve(false))
    probe.on('close', () => resolve(true))
  })
  if (!onPath) {
    failBlocker(
      'nats-server was not found on PATH. Install it (e.g. `brew install nats-server`) '
      + 'or start a JetStream broker yourself and pass --url nats://host:port.',
    )
  }
  const version = await natsServerVersion(executable)
  const port = await freePort()
  const child = spawn(executable, [
    '-js',
    '-addr', '127.0.0.1',
    '-p', String(port),
    '-store_dir', storeDir,
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: homeDir },
  })
  child.stderr.on('data', () => { /* broker chatter stays out of stdout */ })
  const url = `nats://127.0.0.1:${port}`
  await new Promise((/** @type {(value: void) => void} */ resolve, reject) => {
    const deadline = Date.now() + 10_000
    const probe = () => {
      const socket = net.connect(port, '127.0.0.1')
      socket.once('connect', () => { socket.destroy(); resolve() })
      socket.once('error', () => {
        socket.destroy()
        if (Date.now() > deadline) reject(new Error(`nats-server did not open ${url} within 10s`))
        else setTimeout(probe, 100)
      })
    }
    child.once('exit', (code) => reject(new Error(`nats-server exited early (code ${code})`)))
    probe()
  })
  return { url, version, stop: () => stopProcess(child) }
}

function stopProcess(child) {
  return new Promise((/** @type {(value: void) => void} */ resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return }
    child.once('exit', resolve)
    child.kill('SIGTERM')
    setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL') }, 2_000).unref?.()
  })
}

/** Provision the A2A_ROSTER KV bucket via a short-lived client connection. */
async function provisionRosterBucket(url) {
  const nc = await connect({ servers: url, name: 'a2ui-replay-acceptance-provision' })
  try {
    const kvm = new Kvm(nc)
    // Create-or-open; an existing bucket keeps its pinned bounds.
    await kvm.create(ROSTER_KV_BUCKET, { history: 5 })
  } finally {
    await nc.close().catch(() => undefined)
  }
}

/** Best-effort cleanup of the acceptance room's stream (external-broker mode). */
async function deleteRoomStream(url, room) {
  // The SDK does not export roomStreamName; list streams and delete the one
  // whose subject filter mentions the room segment (best-effort hygiene for
  // external-broker mode).
  const nc = await connect({ servers: url, name: 'a2ui-replay-acceptance-cleanup' })
  try {
    const { jetstreamManager } = await import('@nats-io/jetstream')
    const jsm = await jetstreamManager(nc)
    const streams = await jsm.streams.list().next()
    const prefix = room.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
    for (const info of streams) {
      const subject = info?.config?.subjects?.[0]
      if (typeof subject === 'string' && subject.includes(prefix)) {
        await jsm.streams.delete(info.config.name).catch(() => undefined)
      }
    }
  } finally {
    await nc.close().catch(() => undefined)
  }
}

// ---------------------------------------------------------------------------
// The acceptance run
// ---------------------------------------------------------------------------

function assert(condition, message) {
  if (!condition) throw new Error(`acceptance assertion failed: ${message}`)
}

/**
 * Run one full replay-acceptance pass. Returns the evidence object.
 *
 * @param {object} [options]
 * @param {string} [options.url] External broker URL; when absent an ephemeral
 *   `nats-server -js` is launched and torn down.
 * @param {string} [options.brokerVersion] Broker version for external mode.
 * @param {string} [options.senderSeed] Reuse a seed instead of minting one.
 */
export async function runAcceptance(options = {}) {
  const externalUrl = options.url?.trim() || process.env.A2A_REPLAY_NATS_URL?.trim() || ''
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'a2ui-replay-acceptance-'))
  const storeDir = path.join(tmpRoot, 'nats-store')
  const homeDir = path.join(tmpRoot, 'home')
  await fs.mkdir(storeDir, { recursive: true })
  await fs.mkdir(homeDir, { recursive: true })

  const senderSeed = options.senderSeed ?? generateNkeySeed()
  const senderPublicKey = publicKeyFromSeed(senderSeed)
  assert(typeof senderPublicKey === 'string', 'generated sender seed produced no public key')

  // The human-store fixture uses the same generated pair (device.seed), but
  // the clients below take credentials { nkeySeed } directly — the fixture's
  // placeholder jwt is never handed to a client.
  const fixture = buildHumanStoreFixture({ nkeyPublic: senderPublicKey, seed: senderSeed })
  const fixturePath = await writeHumanStoreFixture(homeDir, fixture)

  let broker = null
  let sender = null
  let reader = null
  let serverProcess = null
  let room = null

  try {
    let url
    let version
    if (externalUrl.length > 0) {
      url = externalUrl
      version = options.brokerVersion?.trim() || process.env.A2A_REPLAY_BROKER_VERSION?.trim() || null
    } else {
      broker = await startEphemeralBroker({ storeDir, homeDir })
      url = broker.url
      version = broker.version
      serverProcess = broker
    }

    await provisionRosterBucket(url)

    const membership = { ns: 'local', fabric: 'replay-acceptance' }
    room = `replay-acceptance-${randomUUID().replace(/-/g, '').slice(0, 12)}`

    sender = createArcClient({
      identity: { owner: fixture.session.segment, name: 'acceptance-agent' },
      credentials: { nkeySeed: senderSeed },
      url,
      membership,
    })
    sender.configure({ rooms: [room] })
    await sender.start()

    const batch = buildAcceptanceBatch(room, 'acceptance-agent', `a2ui.${room}`)
    const sentText = JSON.stringify(batch.messages)
    const sent = await sender.send(room, {
      class: 'a2ui',
      text: sentText,
      tags: { [A2UI_SURFACE_TAG]: batch.surfaceId },
    })
    assert(typeof sent.id === 'string' && sent.id.length > 0, 'send returned no frame id')

    // THE TRAP: a reader configured WITH the room joins it at start(); its
    // live consumer then feeds the shared frame-id dedupe cache, and the
    // replay pass would suppress the frame as already-seen (0 frames). A
    // replay-only reader must be configured with NO rooms.
    reader = createArcClient({
      identity: { owner: fixture.session.segment, name: 'acceptance-reader' },
      credentials: { nkeySeed: generateNkeySeed() },
      url,
      membership,
    })
    reader.configure({ rooms: [] })
    await reader.start()
    const replay = await reader.replay(room, 0)

    assert(replay.frames.length === 1, `expected exactly 1 replayed frame, got ${replay.frames.length}`)
    const frame = replay.frames[0]
    assert(frame.class === 'a2ui', `frame class was ${String(frame.class)}`)
    const parsed = JSON.parse(frame.text)
    assert(
      JSON.stringify(parsed) === JSON.stringify(JSON.parse(sentText)),
      'replayed batch text did not deep-equal the sent batch',
    )
    assert(typeof frame.sig === 'string' && frame.sig.length > 0, 'frame carried no sig')
    assert(
      verifyFrameSignature(frame, senderPublicKey) === true,
      'frame signature did not verify against the generated public key',
    )
    assert(frame.verified === true, `frame.verified was ${String(frame.verified)}`)
    assert(replay.truncated === false, 'replay reported truncation')

    const surfaceIds = [...new Set(parsed.map((message) => message.surfaceId))]
    const evidence = {
      broker: { type: serverProcess ? 'nats-server' : 'external-nats', version },
      url: url.replace(/:\/\/[^@]*@/, '://'), // strip credentials if any
      room,
      frame: {
        id: frame.id,
        seq: frame.seq,
        class: frame.class,
        textBytes: Buffer.byteLength(frame.text, 'utf8'),
        surfaceIds,
      },
      replay: {
        sinceSeq: replay.sinceSeq,
        firstSeq: replay.firstSeq,
        lastSeq: replay.lastSeq,
        frames: replay.frames.length,
        truncated: replay.truncated,
      },
      signed: true,
      signatureVerified: true,
      senderPublicKey,
      humanStoreFixture: fixturePath,
      ts: new Date().toISOString(),
    }
    return evidence
  } finally {
    await sender?.stop().catch(() => undefined)
    await reader?.stop().catch(() => undefined)
    if (serverProcess) await serverProcess.stop().catch(() => undefined)
    else if (externalUrl.length > 0 && sender) await deleteRoomStream(externalUrl, room).catch(() => undefined)
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
  }
}

if (isDirectRun()) {
  const args = process.argv.slice(2)
  let url
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--url') { url = args[i + 1]; i += 1 }
    else if (args[i]?.startsWith('--url=')) url = args[i].slice('--url='.length)
    else if (args[i] === '--help') {
      console.log('usage: node scripts/release/a2ui-replay-acceptance.mjs [--url nats://host:port]')
      process.exit(0)
    }
  }
  runAcceptance({ url })
    .then((evidence) => {
      console.log(JSON.stringify(evidence, null, 2))
    })
    .catch((error) => {
      console.error(JSON.stringify({ ok: false, error: error.message }))
      process.exit(1)
    })
}
