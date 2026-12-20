import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

import type { CustomTool, CustomToolFactory } from '@oh-my-pi/pi-coding-agent';

import { resolveJsRuntime } from './build-vizshow.ts';

/* ------------------------------------------------------------------ *
 * Slidev deck builds
 *
 * `viz_slidev_build` turns a Markdown Slidev deck into a self-contained
 * VizShow artefact under `~/.vizmaster/vizshow/<build-id>/`, mounted by the
 * desktop's loopback static server at `/<build-id>/`. One directory per
 * prompt; a rebuild always creates a NEW directory.
 * ------------------------------------------------------------------ */

const OUTPUT_ENV = 'VIZMASTER_VIZSHOW_DIR';
const TEMPLATE_DIR = join('templates', 'viz-slidev');
const SLIDEV_CLI = join('node_modules', '@slidev', 'cli', 'bin', 'slidev.mjs');
const NPM_CACHE_DIR = join(tmpdir(), 'vizmaster-npm-cache');

function zodParameters(schema: unknown): CustomTool['parameters'] {
  return schema as CustomTool['parameters'];
}

/** Root that holds one directory per prompt-built VizShow. */
function vizshowRoot(): string {
  const override = process.env[OUTPUT_ENV];
  return override !== undefined && override.trim() !== '' ? resolve(override) : join(homedir(), '.vizmaster', 'vizshow');
}

/** `YYYYMMDDTHHmmssZ` — UTC, so builds sort lexically across machines. */
function utcStamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function slugify(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
    .replace(/-+$/g, '');
  return slug.length > 0 ? slug : fallback;
}

/** Build identity: UTC stamp + slug + 4 random hex. */
function makeBuildId(prompt: string, now: Date): string {
  return `${utcStamp(now)}-${slugify(prompt, 'slidev-deck')}-${randomBytes(2).toString('hex')}`;
}

/** Run `npm install` in the template dir; rejects with the tail of the output. */
async function installTemplate(templateDir: string): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const command = 'npm install --no-audit --no-fund';
    const child = spawn('npm', ['install', '--no-audit', '--no-fund'], {
      cwd: templateDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        npm_config_cache: NPM_CACHE_DIR,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once('error', (error) =>
      rejectPromise(
        new Error(
          `could not install the Slidev template in ${templateDir} (\`${command}\` could not start): ${error.message}`,
        ),
      ),
    );
    child.once('close', (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      const tail = output.trim().split('\n').slice(-12).join('\n');
      rejectPromise(
        new Error(
          `could not install the Slidev template in ${templateDir}: \`${command}\` failed (exit ${String(code)}):\n${tail}`,
        ),
      );
    });
  });
}

/** Run the Slidev CLI build; rejects with the tail of the output on failure. */
async function runSlidevBuild(
  cwd: string,
  jsRuntime: string,
  slidevCli: string,
  deckRelative: string,
  outDir: string,
): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(
      jsRuntime,
      [slidevCli, 'build', deckRelative, '--base', './', '--router-mode', 'hash', '--out', outDir],
      {
        cwd,
        env: {
          ...process.env,
          // Harmless for a real node; required when the resolved runtime is Electron.
          ELECTRON_RUN_AS_NODE: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once('error', (error) => rejectPromise(new Error(`slidev build could not start: ${error.message}`)));
    child.once('close', (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }
      const tail = output.trim().split('\n').slice(-12).join('\n');
      rejectPromise(new Error(`slidev build failed (exit ${String(code)}):\n${tail}`));
    });
  });
}

interface SlidevBuildInput {
  prompt: string;
  slidesMarkdown: string;
}

interface BuildRecord {
  id: string;
  prompt: string;
  createdAt: string;
  toolsUsed: string[];
  /** The served page inside the build directory; the desktop mounts `/<id>/` on it. */
  entry: string;
  /** The deck source that was built, project-relative — provenance, NOT a served path. */
  lesson: string;
  status: 'done';
}

const factory: CustomToolFactory = (pi) => {
  const tool: CustomTool = {
    name: 'viz_slidev_build',
    label: 'Build Slidev Deck',
    description:
      'VizMaster tool: builds a Slidev markdown deck into a standalone VizShow artefact at ' +
      '~/.vizmaster/vizshow/<build-id>/ (standalone index.html + hashed assets + BUILD.json), served by the ' +
      'VClaw desktop at /<build-id>/. Pass `prompt` (the user prompt verbatim) and `slidesMarkdown` (the complete ' +
      'Slidev markdown deck: optional YAML frontmatter with title, slides separated by lines of `---`, plain ' +
      'Markdown content such as headings, bullets, and code fences; default Slidev theme; no custom CSS or Vue ' +
      'components). A rebuild creates a NEW directory; existing builds are never modified. ' +
      'Returns {buildId, path, url}.',
    parameters: zodParameters(
      pi.zod.object({
        prompt: pi.zod
          .string()
          .min(1)
          .max(500)
          .describe('The user prompt this deck answers, verbatim — stored in BUILD.json and used in the build id.'),
        slidesMarkdown: pi.zod
          .string()
          .min(1)
          .describe(
            'The complete Slidev markdown deck: optional YAML frontmatter with title, slides separated by lines of ' +
              '`---`, plain Markdown content (headings, bullets, code fences; default Slidev theme; no custom CSS ' +
              'or Vue components).',
          ),
      }),
    ),

    async execute(_toolCallId, params: SlidevBuildInput, _onUpdate, _ctx, _signal) {
      const cwd = pi.cwd;
      const now = new Date();
      const buildId = makeBuildId(params.prompt, now);

      const relativeDeck = `decks/${buildId}/slides.md`;
      const deckFile = join(cwd, ...relativeDeck.split('/'));
      const templateDir = join(cwd, TEMPLATE_DIR);
      const slidevCli = join(templateDir, SLIDEV_CLI);

      const toolsUsed = ['viz-slidev'];
      const record: BuildRecord = {
        id: buildId,
        prompt: params.prompt,
        createdAt: now.toISOString(),
        toolsUsed,
        entry: 'index.html',
        lesson: relativeDeck,
        status: 'done',
      };

      const root = vizshowRoot();
      const staging = join(root, `.staging-${buildId}`);
      const finalDir = join(root, buildId);

      if (existsSync(finalDir)) {
        throw new Error(`build directory already exists: ${finalDir}`);
      }

      try {
        await mkdir(join(cwd, 'decks', buildId), { recursive: true });
        await writeFile(deckFile, params.slidesMarkdown, 'utf8');

        if (!existsSync(slidevCli)) {
          await installTemplate(templateDir);
          if (!existsSync(slidevCli)) {
            throw new Error(
              `Slidev CLI still missing after \`npm install --no-audit --no-fund\` in ${templateDir}: expected ${slidevCli}`,
            );
          }
        }

        const jsRuntime = resolveJsRuntime();
        await mkdir(staging, { recursive: true });
        await runSlidevBuild(cwd, jsRuntime, slidevCli, relativeDeck, staging);

        if (!existsSync(join(staging, 'index.html'))) {
          throw new Error('slidev build produced no index.html in the staging directory');
        }

        await writeFile(join(staging, 'BUILD.json'), `${JSON.stringify(record, null, 2)}\n`, 'utf8');

        // Atomic publish: the directory appears complete or not at all.
        await rename(staging, finalDir);
      } finally {
        await rm(staging, { recursive: true, force: true }).catch(() => {});
      }

      return {
        content: [
          {
            type: 'text',
            text:
              `${finalDir}\nStandalone VizShow built (${buildId}) — the desktop previews it at vizshow://${buildId} ` +
              `(served under /${buildId}/). BUILD.json records the prompt and tools used.`,
          },
        ],
        details: {
          buildId,
          path: finalDir,
          url: `vizshow://${buildId}`,
          relativePath: `/${buildId}/`,
          prompt: record.prompt,
          entry: record.entry,
          lesson: record.lesson,
          toolsUsed: record.toolsUsed,
          createdAt: record.createdAt,
        },
      };
    },
  };

  return [tool];
};

export default factory;
