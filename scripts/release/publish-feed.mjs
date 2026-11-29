#!/usr/bin/env node
/**
 * Publish the electron-updater feeds for a released version.
 *
 * WHY A SEPARATE STEP (measured 2026-11-30): the app bakes `build.publish.url` into
 * `app-update.yml` and polls `<url>/latest.yml` (win) / `latest-mac.yml` (mac). Those URLs
 * answered 404 on the legacy host, so no install had ever been offered an update; and the
 * per-arch build output is a single-arch `latest-mac.yml`, so publishing the build directory
 * would strand one architecture. This script copies the referenced artefacts to the feed
 * prefix, computes sha512 (base64) + size by streaming the PUBLIC url (what users download),
 * and writes both feeds with scripts/release/feed.mjs.
 *
 * Usage (workstation; R2 creds from .env.d/cf_r2.env):
 *   node scripts/release/publish-feed.mjs --version 1.1.21 \
 *        --public-base https://assets.vizmaster.app --bucket <bucket> --endpoint <host-only> \
 *        --mac-zip VizMaster-1.1.21-vizmaster-arm64.zip --mac-zip VizMaster-1.1.21-vizmaster-x64.zip \
 *        --win-exe VizMaster-1.1.21-vizmaster-win-x64.exe [--release-prefix releases] [--feed-prefix vclaw-desktop]
 *
 * The artefacts are expected under `<bucket>/<release-prefix>/<name>`; they are copied with
 * copy-object (no re-upload) into `<feed-prefix>/<name>` before the feeds go out.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFeed, FEED_NAMES } from './feed.mjs';

function args() {
  const out = { mac: [], releasePrefix: 'releases', feedPrefix: 'vizmaster-desktop' };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--version') out.version = next();
    else if (a === '--public-base') out.publicBase = next().replace(/\/+$/, '');
    else if (a === '--bucket') out.bucket = next();
    else if (a === '--endpoint') out.endpoint = next().replace(/^https?:\/\//, '');
    else if (a === '--mac-zip') out.mac.push(next());
    else if (a === '--win-exe') out.winExe = next();
    else if (a === '--release-prefix') out.releasePrefix = next();
    else if (a === '--feed-prefix') out.feedPrefix = next();
    else throw new Error(`unknown argument: ${a}`);
  }
  for (const k of ['version', 'publicBase', 'bucket', 'endpoint']) if (!out[k]) throw new Error(`--${k} is required`);
  if (out.mac.length === 0) throw new Error('at least one --mac-zip is required');
  return out;
}

async function digestOf(url) {
  const hash = createHash('sha512');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  let size = 0;
  for await (const chunk of res.body) {
    hash.update(chunk);
    size += chunk.byteLength;
  }
  return { sha512: hash.digest('base64'), size };
}

function aws(o, argv) {
  const r = spawnSync('aws', [...argv, '--endpoint-url', `https://${o.endpoint}`], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`aws ${argv[0]} failed: ${(r.stderr || '').trim().slice(0, 400)}`);
}

async function main() {
  const o = args();
  const feedBase = `${o.publicBase}/${o.feedPrefix}`;
  const macFiles = [];
  for (const name of o.mac) {
    aws(o, ['s3api', 'copy-object', '--bucket', o.bucket, '--copy-source', `${o.bucket}/${o.releasePrefix}/${name}`, '--key', `${o.feedPrefix}/${name}`, '--metadata-directive', 'COPY']);
    const { sha512, size } = await digestOf(`${feedBase}/${name}`);
    macFiles.push({ url: name, sha512, size });
    console.log('mac  ', name, size, sha512.slice(0, 12));
  }
  aws(o, ['s3api', 'copy-object', '--bucket', o.bucket, '--copy-source', `${o.bucket}/${o.releasePrefix}/${o.winExe}`, '--key', `${o.feedPrefix}/${o.winExe}`, '--metadata-directive', 'COPY']);
  const win = await digestOf(`${feedBase}/${o.winExe}`);
  console.log('win  ', o.winExe, win.size, win.sha512.slice(0, 12));

  const tmp = mkdtempSync(join(tmpdir(), 'feeds.'));
  try {
    const feeds = [
      { name: FEED_NAMES.mac, body: buildFeed({ version: o.version, platform: 'mac', files: macFiles }) },
      { name: FEED_NAMES.win, body: buildFeed({ version: o.version, platform: 'win', files: [{ url: o.winExe, ...win }] }) },
    ];
    for (const f of feeds) {
      const path = join(tmp, f.name);
      writeFileSync(path, f.body);
      aws(o, ['s3api', 'put-object', '--bucket', o.bucket, '--key', `${o.feedPrefix}/${f.name}`, '--body', path, '--content-type', 'text/yaml', '--cache-control', 'no-cache']);
      console.log('feed ', f.name, 'uploaded');
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  // Prove the public surface, cache-busted exactly like electron-updater requests it.
  for (const name of Object.values(FEED_NAMES)) {
    const url = `${feedBase}/${name}?noCache=${Date.now()}`;
    const res = await fetch(url);
    const text = await res.text();
    if (!res.ok || !text.includes(`version: ${o.version}`)) throw new Error(`feed ${name} not served correctly (${res.status})`);
    console.log('served', name, res.status);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
