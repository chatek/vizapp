import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'

const scriptPath = resolve(fileURLToPath(new URL('../../scripts/qa/manual-upgrade-preservation.mjs', import.meta.url)))
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function infoPlist(version: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.vclaw.desktop</string>
  <key>CFBundleExecutable</key><string>VizMaster</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict>
</plist>
`
}

function makeApp(root: string, version: string, executableBody: string): string {
  const app = join(root, `VizMaster-${version}.app`)
  const macos = join(app, 'Contents', 'MacOS')
  mkdirSync(macos, { recursive: true })
  writeFileSync(join(app, 'Contents', 'Info.plist'), infoPlist(version))
  const executable = join(macos, 'VizMaster')
  writeFileSync(executable, executableBody, { mode: 0o755 })
  return app
}

const READY_SCRIPT = `#!/bin/sh
marker=""
for arg in "$@"; do
  case "$arg" in
    --packaged-smoke=*) marker="\${arg#--packaged-smoke=}" ;;
  esac
done
if [ -n "$marker" ]; then
  printf '%s' '{"event":"vclaw-packaged-smoke-ready","url":"http://127.0.0.1:47000/","version":"1.1.25"}' > "$marker"
fi
exit 0
`

const TAMPER_SCRIPT = `#!/bin/sh
for file in "$HOME"/.vizmaster/vizshow/*/BUILD.json; do
  printf 'tampered\\n' >> "$file"
done
marker=""
for arg in "$@"; do
  case "$arg" in
    --packaged-smoke=*) marker="\${arg#--packaged-smoke=}" ;;
  esac
done
if [ -n "$marker" ]; then
  printf '%s' '{"event":"vclaw-packaged-smoke-ready","url":"http://127.0.0.1:47000/","version":"1.1.25"}' > "$marker"
fi
exit 0
`

function runHarness(oldApp: string, newApp: string) {
  return spawnSync(
    process.execPath,
    [scriptPath, '--old-app', oldApp, '--new-app', newApp, '--timeout-ms', '20000'],
    { encoding: 'utf8', timeout: 120_000 },
  )
}

describe('manual upgrade preservation harness', () => {
  test('passes when the replacement leaves every seeded user-data file unchanged', () => {
    const root = mkdtempSync(join(tmpdir(), 'manual-upgrade-preservation-test-'))
    roots.push(root)
    const oldApp = makeApp(join(root, 'old'), '1.1.24', READY_SCRIPT)
    const newApp = makeApp(join(root, 'new'), '1.1.25', READY_SCRIPT)

    const result = runHarness(oldApp, newApp)
    const output = `${result.stdout}${result.stderr}`

    expect(result.status, output).toBe(0)
    expect(output).toContain('MANUAL UPGRADE PRESERVATION: PASS')
    expect(output).toContain('version 1.1.24')
    expect(output).toContain('version 1.1.25')
    expect(output).toContain('ready marker')
    expect(output).toMatch(/[0-9a-f]{64}\s+\d+\s+\/.*BUILD\.json\s+UNCHANGED/)
    expect(output).toContain('PRESERVATION: PASS')
  }, 30_000)

  test('fails and names the file when the launched app alters seeded data', () => {
    const root = mkdtempSync(join(tmpdir(), 'manual-upgrade-preservation-test-'))
    roots.push(root)
    const oldApp = makeApp(join(root, 'old'), '1.1.24', READY_SCRIPT)
    const newApp = makeApp(join(root, 'new'), '1.1.25', TAMPER_SCRIPT)

    const result = runHarness(oldApp, newApp)
    const output = `${result.stdout}${result.stderr}`

    expect(result.status, output).toBe(1)
    expect(output).toContain('MANUAL UPGRADE PRESERVATION: FAIL')
    expect(output).toContain('seeded file CHANGED')
    expect(output).toContain('BUILD.json')
    expect(output).toContain('PRESERVATION: FAIL')
  }, 30_000)

  test('refuses a replacement whose version is not newer', () => {
    const root = mkdtempSync(join(tmpdir(), 'manual-upgrade-preservation-test-'))
    roots.push(root)
    const oldApp = makeApp(join(root, 'old'), '1.1.25', READY_SCRIPT)
    const newApp = makeApp(join(root, 'new'), '1.1.25', READY_SCRIPT)

    const result = runHarness(oldApp, newApp)
    const output = `${result.stdout}${result.stderr}`

    expect(result.status, output).toBe(1)
    expect(output).toContain('not newer')
  }, 30_000)
})
