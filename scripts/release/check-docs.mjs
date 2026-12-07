#!/usr/bin/env node
// Validates documentation hygiene without third-party dependencies:
//   (a) local relative links in root *.md and docs/**/*.md resolve;
//   (b) repo-path tokens and `npm run` scripts in AGENTS.md exist.
// Exits 0 when clean, 1 when violations exist. Prints sorted `path:line: message`.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// Deliberate exceptions: one file + one token each, never blanket skips.
const ALLOWLIST = [
  {
    file: 'AGENTS.md',
    token: 'release/',
    reason: 'Packaging output directory; git-ignored and absent from a fresh checkout.',
  },
  {
    file: 'docs/BUILD_WIN.md',
    token: '../../docs/lanes/2026-11-21-windows-publishing.md',
    reason: 'Cross-repo link to the estate checkout (docs/lanes/2026-11-21-windows-publishing.md exists there); a standalone VizApp clone cannot resolve it.',
  },
  {
    file: 'docs/vizapp_right_inspector_people_arc_roster_blueprint.md',
    token: '../../docs/UI_STYLE_GUIDE.md',
    reason: 'Cross-repo link to the estate checkout (docs/UI_STYLE_GUIDE.md exists there); a standalone VizApp clone cannot resolve it.',
  },
  {
    file: 'docs/vizapp_ui_integration_guide_omp_arc_trust_boundary.md',
    token: '../../docs/UI_STYLE_GUIDE.md',
    reason: 'Cross-repo link to the estate checkout (docs/UI_STYLE_GUIDE.md exists there); a standalone VizApp clone cannot resolve it.',
  },
];

const EXCLUDED_SEGMENTS = new Set(['node_modules', 'build', 'release', 'test-results']);

function isOutOfScope(file) {
  if (!file.endsWith('.md')) return true;
  const isRootDoc = !file.includes('/');
  const isDocs = file.startsWith('docs/');
  if (!isRootDoc && !isDocs) return true;
  return file.split('/').some((segment) => EXCLUDED_SEGMENTS.has(segment));
}

function listMarkdownFiles() {
  const raw = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  return raw
    .split('\0')
    .filter(Boolean)
    .filter((file) => !isOutOfScope(file))
    .sort();
}

function readLine(file) {
  return readFileSync(resolve(ROOT, file), 'utf8');
}

// Yields [lineNumber, text] for lines outside fenced code blocks.
function* proseLines(source) {
  let fence = null;
  const lines = source.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (fence === null) {
        fence = marker;
      } else if (marker === fence) {
        fence = null;
      }
      continue;
    }
    if (fence === null) yield [index + 1, line];
  }
}

const isPlaceholder = (value) => /[<>]|\$\{/.test(value);

const LINK_PATTERN = /!?\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;

function stripInlineCode(line) {
  return line.replace(/(`+)([^`]|\n)*?\1/g, '');
}

function resolveLinkTarget(file, rawTarget) {
  let target = rawTarget.trim();
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
  if (!target || target.startsWith('#')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return null;
  if (target.startsWith('//')) return null;
  if (isPlaceholder(target)) return null;
  const cut = target.search(/[?#]/);
  if (cut !== -1) target = target.slice(0, cut);
  if (!target) return null;
  try {
    target = decodeURIComponent(target);
  } catch {
    // Keep the raw value; a malformed escape is a genuine link problem.
  }
  const fromDirectory = dirname(resolve(ROOT, file));
  return target.startsWith('/')
    ? resolve(ROOT, `.${target}`)
    : resolve(fromDirectory, target);
}

function checkLinks(file, violations) {
  for (const [lineNumber, line] of proseLines(readLine(file))) {
    const prose = stripInlineCode(line);
    LINK_PATTERN.lastIndex = 0;
    let match;
    while ((match = LINK_PATTERN.exec(prose)) !== null) {
      const rawTarget = match[1];
      const target = resolveLinkTarget(file, rawTarget);
      if (target === null) continue;
      if (!existsSync(target)) {
        const shown = rawTarget.replace(/^<|>$/g, '');
        if (isAllowlisted(file, shown)) continue;
        violations.push(`${file}:${lineNumber}: broken relative link: ${shown}`);
      }
    }
  }
}

function isAllowlisted(file, token) {
  return ALLOWLIST.some((entry) => entry.file === file && entry.token === token);
}

function loadRootPackage() {
  return JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
}

function workspaceScripts(docSource) {
  // Accept a script from a workspace package only when the doc names that package directory.
  const scripts = new Map();
  let tracked;
  try {
    tracked = execFileSync('git', ['ls-files', '-z', '*/package.json', '*/*/package.json'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean);
  } catch {
    return scripts;
  }
  for (const manifest of tracked) {
    const directory = dirname(manifest);
    if (!directory || directory === '.') continue;
    if (!docSource.includes(`${directory}/`)) continue;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(resolve(ROOT, manifest), 'utf8'));
    } catch {
      continue;
    }
    for (const name of Object.keys(parsed.scripts ?? {})) {
      scripts.set(`${directory}:${name}`, true);
      scripts.set(name, true);
    }
  }
  return scripts;
}

function checkAgentsTokens(file, violations) {
  const source = readLine(file);
  const rootScripts = new Set(Object.keys(loadRootPackage().scripts ?? {}));
  const workspace = workspaceScripts(source);
  const npmRunPattern = /^npm run ([^\s]+)$/;
  const inlineCodePattern = /(`+)([^`\n]+?)\1/g;

  for (const [lineNumber, line] of proseLines(source)) {
    inlineCodePattern.lastIndex = 0;
    let match;
    while ((match = inlineCodePattern.exec(line)) !== null) {
      const token = match[2].trim();
      if (!token || isPlaceholder(token)) continue;

      const npmRun = token.match(npmRunPattern);
      if (npmRun) {
        const script = npmRun[1];
        if (isPlaceholder(script)) continue;
        if (rootScripts.has(script) || workspace.has(script)) continue;
        if (isAllowlisted(file, token)) continue;
        violations.push(`${file}:${lineNumber}: npm script not found in package.json: ${script}`);
        continue;
      }

      if (/^npm\b/.test(token)) continue;
      if (!token.includes('/')) continue;
      if (/\s/.test(token)) continue;
      if (token.startsWith('~') || token.startsWith('-')) continue;
      // Leading slash marks a slash command (e.g. `/setup-pstack`), not a repo path.
      if (token.startsWith('/')) continue;
      if (/^[a-z][a-z0-9+.-]*:/i.test(token)) continue;
      if (token.startsWith('#')) continue;

      const cleaned = token.replace(/^\.\//, '').replace(/[?#].*$/, '');
      if (!cleaned) continue;
      const absolute = resolve(ROOT, cleaned);
      if (existsSync(absolute)) continue;
      if (isAllowlisted(file, token)) continue;
      violations.push(`${file}:${lineNumber}: referenced path does not exist: ${token}`);
    }
  }
}

function main() {
  const files = listMarkdownFiles();
  const violations = [];

  for (const file of files) checkLinks(file, violations);
  if (files.includes('AGENTS.md')) checkAgentsTokens('AGENTS.md', violations);

  violations.sort((left, right) => {
    const [leftFile, leftLine] = left.split(':');
    const [rightFile, rightLine] = right.split(':');
    if (leftFile !== rightFile) return leftFile < rightFile ? -1 : 1;
    return Number(leftLine) - Number(rightLine);
  });

  for (const violation of violations) console.log(violation);

  const linkCountNote = `${files.length} markdown file${files.length === 1 ? '' : 's'} checked`;
  if (violations.length > 0) {
    console.log(
      `check-docs: ${violations.length} violation${violations.length === 1 ? '' : 's'} (${linkCountNote})`,
    );
    return 1;
  }
  console.log(`check-docs: clean (${linkCountNote})`);
  return 0;
}

process.exitCode = main();
