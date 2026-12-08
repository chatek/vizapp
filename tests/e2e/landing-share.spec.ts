import { test, expect, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

/**
 * Landing private-share owner loop, exercised through the real Vite dev server:
 * fake an OIDC session, answer the registry API with routes, then grant a share
 * code and revoke it in `/app/shares`.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
// VizApp/tests/e2e -> parent workspace repo (three levels up).
const REPO_ROOT = resolve(HERE, '../../..')
const LANDING_WORKSPACE = resolve(REPO_ROOT, 'cloud/landing')
const HAS_LANDING_WORKSPACE = existsSync(LANDING_WORKSPACE)
const SKIP_REASON =
  `landing-share.spec.ts needs the enclosing VizMaster workspace (${LANDING_WORKSPACE} ` +
  'with its cloud/landing package); run it from a full monorepo checkout, not a standalone VizApp worktree.'
const BASE_URL = 'http://127.0.0.1:5174'

// A standalone VizApp checkout has no cloud/landing workspace to serve. Skip
// with a reason inside the test instead of letting beforeAll fail structurally.
if (!HAS_LANDING_WORKSPACE) console.warn(`E2E SKIP: ${SKIP_REASON}`)

const OIDC_SESSION_KEY = 'oidc.user:https://auth.vclawhub.com/oauth2:vizmaster-vcc'
const OWN_SHARE_CODE = 'c'.repeat(64)
const GRANTEE_SHARE_CODE = 'b'.repeat(64)

const SHOW = {
  id: '01J8Z6Q2M4T9VK3X7B5N0C8DGR',
  title: 'Quarterly Revenue Chart',
  blurb: 'A private-share fixture for the owner share management view.',
  tutorialId: 'quarterly-revenue',
  kind: 'elucim',
  status: 'published',
  subject: 'math',
  lang: 'en',
  revision: 3,
  createdAt: '2026-01-15T10:00:00.000Z',
  updatedAt: '2026-02-01T10:00:00.000Z',
} as const

const FAKE_USER = {
  access_token: 'e2e-access-token',
  token_type: 'Bearer',
  scope: 'openid profile email groups',
  // Far enough out that automatic silent renew never fires during the test.
  expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
  profile: {
    sub: 'e2e-share-owner',
    name: 'Share Owner',
    groups: ['vcc'],
  },
}

let server: ChildProcess | undefined
let serverLog = ''

async function waitForServer(url: string, child: ChildProcess, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`landing dev server exited with code ${child.exitCode}\n${serverLog}`)
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) })
      if (response.ok) return
    } catch {
      // Not listening yet.
    }
    await delay(500)
  }
  throw new Error(`landing dev server did not answer ${url} in ${timeoutMs}ms\n${serverLog}`)
}

function killServer(child: ChildProcess | undefined): void {
  if (child === undefined || child.pid === undefined) return
  // The dev server is spawned detached so the whole npm -> vite process group
  // goes away, not just the npm wrapper.
  try {
    if (process.platform === 'win32') child.kill('SIGTERM')
    else process.kill(-child.pid, 'SIGTERM')
  } catch {
    // Already gone.
  }
}

test.beforeAll(async () => {
  if (!HAS_LANDING_WORKSPACE) return
  const child = spawn('npm', ['run', 'dev', '--workspace', 'cloud/landing', '--', '--port', '5174'], {
    cwd: REPO_ROOT,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server = child
  child.stdout?.on('data', (chunk: Buffer) => {
    serverLog += chunk.toString()
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    serverLog += chunk.toString()
  })
  await waitForServer(`${BASE_URL}/`, child)
})

test.afterAll(() => {
  killServer(server)
  server = undefined
})

async function stubOwnerApi(page: Page): Promise<{ revokes: number }> {
  const state = { revokes: 0 }

  await page.route('**/api/me', (route) =>
    route.fulfill({ json: { subHmac: OWN_SHARE_CODE } }),
  )
  await page.route('**/api/vizshows/mine', (route) =>
    route.fulfill({ json: [SHOW] }),
  )
  await page.route('**/api/vizshows/*/shares', (route) =>
    route.fulfill({ json: { shares: [] } }),
  )
  await page.route('**/api/vizshows/*/shares/*', (route) => {
    const method = route.request().method()
    if (method === 'PUT') {
      return route.fulfill({
        json: {
          share: {
            granteeSubHmac: GRANTEE_SHARE_CODE,
            grantedAt: new Date().toISOString(),
          },
        },
      })
    }
    if (method === 'DELETE') {
      state.revokes += 1
      return route.fulfill({ status: 204 })
    }
    return route.fallback()
  })

  return state
}

test.setTimeout(120_000)

test('owner grants and revokes a private share from the landing page', async ({ page }) => {
  test.skip(!HAS_LANDING_WORKSPACE, SKIP_REASON)
  const calls = await stubOwnerApi(page)

  await page.addInitScript(
    ({ key, user }) => {
      window.sessionStorage.setItem(key, JSON.stringify(user))
    },
    { key: OIDC_SESSION_KEY, user: FAKE_USER },
  )

  await page.goto(`${BASE_URL}/app/shares`)

  // The share-code card renders the owner's own code.
  const shareCodeCard = page.getByRole('region', { name: 'Your share code' })
  await expect(shareCodeCard).toBeVisible({ timeout: 20_000 })
  await expect(shareCodeCard.getByText(OWN_SHARE_CODE)).toBeVisible()

  const showSection = page.getByRole('region', { name: `Shares for ${SHOW.title}` })
  await expect(showSection).toBeVisible()
  await expect(showSection.getByText('No one else can open this Viz yet.')).toBeVisible()

  // An invalid code is rejected locally with the documented error.
  const codeInput = showSection.getByLabel('Share code')
  await codeInput.fill('not-a-share-code')
  await showSection.getByRole('button', { name: 'Share' }).click()
  await expect(showSection.getByRole('alert')).toContainText(
    'A share code is 64 lowercase hex characters.',
  )

  // A valid grant shows success and the new grantee row.
  await codeInput.fill(GRANTEE_SHARE_CODE)
  await showSection.getByRole('button', { name: 'Share' }).click()
  await expect(showSection.getByRole('status')).toHaveText('Access granted.')
  await expect(
    showSection.getByRole('row').filter({ has: page.getByTitle(GRANTEE_SHARE_CODE) }),
  ).toBeVisible()

  // Revoke is two-step: open the confirmation, then confirm.
  await showSection.getByRole('button', { name: 'Revoke…' }).click()
  await showSection.getByRole('button', { name: 'Revoke', exact: true }).click()

  await expect(showSection.getByText('No one else can open this Viz yet.')).toBeVisible()
  expect(calls.revokes).toBe(1)
})
