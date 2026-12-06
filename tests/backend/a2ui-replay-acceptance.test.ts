import { describe, expect, it } from 'vitest'

import { humanIdentityFromStore } from '../../electron/main/roster-presence-publisher'
import { A2UI_CATALOG_ID, validateA2uiBatch } from '../../electron/main/a2ui'
import {
  buildAcceptanceBatch,
  buildHumanStoreFixture,
  generateNkeySeed,
  runAcceptance,
} from '../../scripts/release/a2ui-replay-acceptance.mjs'
import { publicKeyFromSeed, verifyFrameSignature } from '@vclawhub/agent/arc'

// Env gate: the full acceptance run needs an externally started JetStream
// broker (it is NOT started here). Supply all three to run it:
//   A2A_REPLAY_NATS_URL=nats://127.0.0.1:4222   (required)
//   A2A_REPLAY_BROKER_VERSION=2.15.3            (optional, recorded in evidence)
// Without the URL the suite skips — the pure-builder tests below still run.
const brokerUrl = process.env.A2A_REPLAY_NATS_URL?.trim() ?? ''

describe('a2ui replay acceptance builders (pure)', () => {
  it('builds an A2UI batch the main-process validator accepts', () => {
    const batch = buildAcceptanceBatch('room-1', 'agent-x', 'a2ui.room-1.0123abcd')
    expect(batch.messages).toHaveLength(2)
    const [createSurface, updateComponents] = batch.messages as [
      { createSurface: { sendDataModel: boolean }; catalogId: string },
      { updateComponents: Array<Record<string, unknown>> },
    ]
    expect(createSurface.createSurface.sendDataModel).toBe(false)
    expect(createSurface.catalogId).toBe(A2UI_CATALOG_ID)
    const result = validateA2uiBatch(batch.messages)
    expect(result.rejected).toEqual([])
    expect(result.surfaces).toHaveLength(1)
    // Read-only: no message/component carries an `action` key.
    expect('action' in createSurface).toBe(false)
    expect(updateComponents.updateComponents.every((c) => !('action' in c))).toBe(true)
  })

  it('builds a human-store fixture that passes humanIdentityFromStore', () => {
    const seed = generateNkeySeed()
    const fixture = buildHumanStoreFixture({ nkeyPublic: publicKeyFromSeed(seed)!, seed })
    const identity = humanIdentityFromStore(fixture)
    expect(identity).not.toBeNull()
    expect(identity?.nkeySeed).toBe(seed)
  })

  it('rejects the fixture when the seed is stripped (parse is seed-sensitive)', () => {
    const seed = generateNkeySeed()
    const fixture = buildHumanStoreFixture({ nkeyPublic: publicKeyFromSeed(seed)!, seed })
    // device.seed missing ⇒ older/invalid parse ⇒ inert.
    const broken = { ...fixture, device: { nkeyPublic: publicKeyFromSeed(seed) } }
    expect(humanIdentityFromStore(broken)).toBeNull()
  })
})

describe.skipIf(brokerUrl === '')('a2ui replay acceptance (external broker)', () => {
  it('replays exactly one signed a2ui frame whose text deep-equals the sent batch', async () => {
    const evidence = await runAcceptance({ url: brokerUrl })
    expect(evidence.frame.class).toBe('a2ui')
    expect(evidence.replay.frames).toBe(1)
    expect(evidence.replay.truncated).toBe(false)
    expect(evidence.signed).toBe(true)
    expect(evidence.signatureVerified).toBe(true)
    expect(evidence.frame.seq).toBeGreaterThanOrEqual(1)
    expect(evidence.frame.textBytes).toBeGreaterThan(0)
    expect(evidence.frame.surfaceIds).toHaveLength(1)
    // No credential material may leak into the evidence object.
    expect(JSON.stringify(evidence)).not.toContain('SUA')
    expect(JSON.stringify(evidence)).not.toMatch(/natsJwt/)
  }, 60_000)
})
