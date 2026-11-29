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
    expect(sdk.revision).toBe('0378869')
    expect(sdk.anchor).toContain('agent-sdk@0378869')
    expect(sdk.anchor).toMatch(/76ab9abb/) // the lookalike tag that must never be substituted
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
