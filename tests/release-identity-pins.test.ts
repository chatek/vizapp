import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const pins = JSON.parse(readFileSync(resolve(root, 'scripts/release/dependency-pins.json'), 'utf8'))
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

describe('release identity pins', () => {
  it('anchors the agent SDK by revision + digests, never by the version label', () => {
    const sdk = pins.artifacts['vclawhub-agent']
    // 17129e2 is the build commit for 3.1.2 (tag agent-sdk-v3.1.2 + 3 commits;
    // the upstream build now carries the former vizmaster.2 patch set); this
    // test follows the pin.
    expect(sdk.revision).toBe('0151e7d4d6ede477254a7ed2fe837aa4fefde966')
    expect(sdk.anchor).toContain('agent-sdk@0151e7d')
    // The anchor must locate the SDK by revision, never by the self-reported
    // version label (renamed to @vclawhub/agent at 3.0.5 and still 3.1.2).
    expect(sdk.anchor).not.toMatch(/agent-sdk@3\.1\.2/)
    expect(sdk.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(sdk.shipped.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(sdk.shipped.size).toBeGreaterThan(0)
  })

  it('records the harness the extension must load into', () => {
    expect(pins.omp.release).toBe('v18.16.0')
    expect(pins.omp['darwin-arm64'].sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(pins.omp['darwin-x64'].sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('publishes the updater feed under our own prefix, not the VClaw product prefix', () => {
    const url = pkg.build.publish[0].url
    expect(url).toBe('https://assets.vizmaster.app/vizmaster-desktop/')
    expect(url).not.toContain('assets.vclawhub.com')
    expect(url).not.toMatch(/\/vclaw-desktop\/$/)
  })
})
