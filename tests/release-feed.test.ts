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

  it('pickPrimary falls back to files[0] when no artefact matches the platform pattern', () => {
    // a mac feed whose files[] only carries the exe, and a win feed with only zips —
    // both must still point at a file that IS present in files[]
    expect(pickPrimary(winFiles, 'mac')).toBe('VizMaster-1.1.21-vizmaster-win-x64.exe')
    expect(pickPrimary(macFiles, 'win')).toBe('VizMaster-1.1.21-vizmaster-arm64.zip')
  })

  it('refuses an empty file list — a feed without files strands every updater', () => {
    expect(() => pickPrimary([], 'mac')).toThrow(/at least one file/)
    expect(() => buildFeed({ version: '1.1.21', platform: 'mac', files: [] })).toThrow(/feed needs at least one file/)
  })

  it('refuses a feed entry without a url', () => {
    expect(() => buildFeed({ version: '1.1.21', platform: 'mac', files: [{ sha512: 'x', size: 1 } as never] })).toThrow(/needs a url/)
    expect(() => buildFeed({ version: '1.1.21', platform: 'mac', files: [{ url: '', sha512: 'x', size: 1 }] })).toThrow(/needs a url/)
  })

  it('stamps releaseDate with the current time when none is given', () => {
    const yml = buildFeed({ version: '1.1.21', platform: 'mac', files: macFiles })
    expect(yml).toMatch(/releaseDate: '\d{4}-\d{2}-\d{2}T/)
  })
})
