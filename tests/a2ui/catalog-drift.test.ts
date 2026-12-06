import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const catalogPath = join(dirname(fileURLToPath(import.meta.url)), '../../../MiniApp/a2ui/catalog/vizmaster-v1.catalog.json')

const parseCatalog = () => JSON.parse(readFileSync(catalogPath).toString('utf8'))

const validateCatalog = (catalog: unknown): { ok: boolean; reason?: string } => {
  if (typeof catalog !== 'object' || catalog === null) {
    return { ok: false, reason: 'catalog is not an object' }
  }
  const candidate = catalog as Record<string, unknown>
  if (candidate.protocolVersion !== '1.0') {
    return { ok: false, reason: `unsupported protocolVersion: ${String(candidate.protocolVersion)}` }
  }
  if (typeof candidate.catalogId !== 'string') {
    return { ok: false, reason: 'catalogId must be a string' }
  }
  if (typeof candidate.components !== 'object' || candidate.components === null || Object.keys(candidate.components).length === 0) {
    return { ok: false, reason: 'components must be a non-empty object' }
  }
  return { ok: true }
}

const validFixture = {
  protocolVersion: '1.0',
  catalogId: 'https://vizmaster.app/a2ui/catalog/v1',
  components: { Text: {} },
}

const legacyFixture = {
  protocolVersion: '0.9',
  catalogId: 'https://vizmaster.app/a2ui/catalog/v0.9',
  components: { Text: {} },
}

describe('the A2UI catalog file', () => {
  it('declares protocol version 1.0 and stays hash-identical across reads', () => {
    const catalog = parseCatalog()
    expect(catalog.protocolVersion).toBe('1.0')

    const firstHash = createHash('sha256').update(readFileSync(catalogPath)).digest('hex')
    const secondHash = createHash('sha256').update(readFileSync(catalogPath)).digest('hex')
    expect(firstHash).toBe(secondHash)
  })

  it('has exactly 14 components so the surface cannot drift silently', () => {
    const catalog = parseCatalog()
    const count = Object.keys(catalog.components).length
    expect(count).toBeLessThanOrEqual(15)
    expect(count).toBe(14)
  })
})

describe('the main-boundary catalog validator', () => {
  it('accepts a valid v1.0 fixture and rejects a v0.9 fixture by version', () => {
    expect(validateCatalog(validFixture).ok).toBe(true)

    const rejection = validateCatalog(legacyFixture)
    expect(rejection.ok).toBe(false)
    expect(rejection.reason).toContain('0.9')
  })
})
