import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { VERSION } from '../../people/src/index'

const PACKAGE_JSON_URL = new URL('../../people/package.json', import.meta.url)
const DENO_JSON_URL = new URL('../../people/deno.json', import.meta.url)

interface PackageManifest {
  name: string
  version: string
  private?: boolean
  omp?: { extensions?: string[] }
}

interface DenoManifest {
  name: string
  version: string
}

describe('People package version', () => {
  it('keeps package.json, deno.json, and the source VERSION in sync', async () => {
    const [pkg, deno] = await Promise.all([
      readFile(PACKAGE_JSON_URL, 'utf8').then(
        (text) => JSON.parse(text) as PackageManifest,
      ),
      readFile(DENO_JSON_URL, 'utf8').then(
        (text) => JSON.parse(text) as DenoManifest,
      ),
    ])

    expect(VERSION).toBe('0.1.2')
    expect(pkg.version).toBe('0.1.2')
    expect(deno.version).toBe('0.1.2')
  })

  it('publishes the bundled omp extension from a non-private package', async () => {
    const pkg = JSON.parse(
      await readFile(PACKAGE_JSON_URL, 'utf8'),
    ) as PackageManifest

    expect(pkg.omp?.extensions).toEqual(['./dist/pi-extension/index.bundled.js'])
    expect(pkg.private).not.toBe(true)
  })
})
