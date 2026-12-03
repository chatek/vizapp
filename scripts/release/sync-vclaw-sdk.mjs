#!/usr/bin/env node
/**
 * Thin VizApp adapter over the shared vclaw SDK sync flow at
 * `scripts/miniapp/sdk.mjs` (three levels up from this file, in the estate checkout).
 *
 * Transitional pinned pair: the shared flow also accepts `--allow-pinned`, which lets
 * the build proceed on the pinned installer+CLI versions while the SDK switchover lands.
 *
 * Modes: `--check` (default), `--stage`, `--apply`; extras: `--allow-pinned`, `--json`.
 * With no arguments this defaults to `--stage --allow-pinned`.
 */
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const shared = resolve(here, '..', '..', '..', 'scripts', 'miniapp', 'sdk.mjs')

if (!existsSync(shared)) {
  console.error(
    `sync-vclaw-sdk: shared flow not found at ${shared} — run from the VizMaster estate checkout (VizApp is a submodule).`,
  )
  process.exit(1)
}

const args = process.argv.slice(2)
const effective = args.length === 0 ? ['--stage', '--allow-pinned'] : args

try {
  const { main } = await import(pathToFileURL(shared).href)
  const code = await main(effective)
  if (typeof code === 'number') process.exitCode = code
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
