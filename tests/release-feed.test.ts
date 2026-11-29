import { describe, expect, it } from 'vitest'
import { buildFeed, FEED_NAMES, pickPrimary } from '../scripts/release/feed.mjs'

const macFiles = [
  { url: 'VizMaster-1.1.21-vizmaster-arm64.zip', sha512: 'arm64digest', size: 249163157 },
  { url: 'VizMaster-1.1.21-vizmaster-x64.zip', sha512: 'x64digest', size: 259333987 },
]
const winFiles = [{ url: 'VizMaster-1.1.21-vizmaster-win-x64.exe', sha512: 'exedigest', size: 232141022 }]

describe('updater feed', () => {
  it('carries BOTH mac architectures — the regression that stranded arm64 installs', () => {
    const yml = buildFeed({ version: '1.1.21', platform: 'mac', files: macFiles, releaseDate: '2026-11-30T00:00:00.000Z' })
    expect(yml).toContain('url: VizMaster-1.1.21-vizmaster-arm64.zip')
    expect(yml).toContain('url: VizMaster-1.1.21-vizmaster-x64.zip')
    expect(yml).toContain("releaseDate: '2026-11-30T00:00:00.000Z'")
    // the legacy pointer names a file that is present, and it is the arm64 zip
    expect(yml).toContain('path: VizMaster-1.1.21-vizmaster-arm64.zip')
    expect(yml).toMatch(/^version: 1\.1\.21$/m)
    expect(FEED_NAMES.mac).toBe('latest-mac.yml')
  })

  it('prefers the exe as the Windows pointer and keeps sha512 + size per file', () => {
    const yml = buildFeed({ version: '1.1.21', platform: 'win', files: winFiles })
    expect(yml).toContain('path: VizMaster-1.1.21-vizmaster-win-x64.exe')
    expect(yml).toContain('sha512: exedigest')
    expect(yml).toContain('size: 232141022')
    expect(FEED_NAMES.win).toBe('latest.yml')
  })

  it('refuses a feed entry without sha512 or size, and a malformed version', () => {
    expect(() => buildFeed({ version: '1.1.21', platform: 'mac', files: [{ url: 'a.zip', size: 1 } as never] })).toThrow(/sha512/)
    expect(() => buildFeed({ version: '1.1.21', platform: 'mac', files: [{ url: 'a.zip', sha512: 'x', size: 0 }] })).toThrow(/size/)
    expect(() => buildFeed({ version: 'nightly', platform: 'mac', files: macFiles })).toThrow(/version/)
  })

  it('pickPrimary is deterministic for both platforms', () => {
    expect(pickPrimary(macFiles, 'mac')).toBe('VizMaster-1.1.21-vizmaster-arm64.zip')
    expect(pickPrimary(winFiles, 'win')).toBe('VizMaster-1.1.21-vizmaster-win-x64.exe')
  })
})
