/**
 * electron-builder updater feeds (latest-mac.yml / latest.yml), built by US from verified
 * release artefacts instead of copied from a per-arch build directory.
 *
 * WHY THIS EXISTS: electron-builder writes `latest-mac.yml` per architecture, and the second
 * mac build silently OVERWRITES the first one's feed — an arm64 install then reads a feed whose
 * files[] carries only the x64 zip. Publishing that as-is strands half the users. The feed is a
 * pointer document we own; compose it from the same digests that the release index lists.
 *
 * electron-updater requires sha512 (base64) + size per file and reads `files[]` first; the
 * top-level `path`/`sha512` pair is the legacy single-file pointer and must name a file that is
 * present in files[]. Feed documents are reused across releases, so they are served no-cache.
 */

/** @typedef {{ url: string, sha512: string, size: number }} FeedFile */

/** Prefer the arm64 zip for mac (universal point), the NSIS exe for Windows. */
export function pickPrimary(files, platform) {
  if (files.length === 0) throw new Error('feed needs at least one file')
  const pattern = platform === 'win' ? /\.exe$/ : /-arm64\.zip$/
  return (files.find((f) => pattern.test(f.url)) ?? files[0]).url
}

/**
 * Build the YAML document for one feed.
 * @param {{ version: string, platform: 'mac'|'win', files: FeedFile[], releaseDate?: string }} input
 */
export function buildFeed({ version, platform, files, releaseDate }) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+/.test(version)) throw new Error(`bad version: ${String(version)}`)
  if (files.length === 0) throw new Error('feed needs at least one file')
  for (const f of files) {
    if (typeof f.url !== 'string' || f.url.length === 0) throw new Error('feed file needs a url')
    if (typeof f.sha512 !== 'string' || f.sha512.length === 0) throw new Error(`feed file ${f.url} needs sha512`)
    if (!Number.isInteger(f.size) || f.size <= 0) throw new Error(`feed file ${f.url} needs a positive integer size`)
  }
  const primary = files.find((f) => f.url === pickPrimary(files, platform))
  const stamp = releaseDate ?? new Date().toISOString()
  // The emitter below is the exact shape electron-builder writes and electron-updater reads.
  const lines = [`version: ${version}`, 'files:']
  for (const f of files) {
    lines.push(`  - url: ${f.url}`, `    sha512: ${f.sha512}`, `    size: ${f.size}`)
  }
  lines.push(`path: ${primary.url}`, `sha512: ${primary.sha512}`, `releaseDate: '${stamp}'`, '')
  return lines.join('\n')
}

/** The filenames electron-updater polls per platform. */
export const FEED_NAMES = { mac: 'latest-mac.yml', win: 'latest.yml' }
