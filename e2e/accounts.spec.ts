import { test, expect } from '@playwright/test'
import { mockTauri } from './fixtures/tauri-mock'
import {
  assertLoopbackTarget,
  E2E_TEST_BRIDGE_TOKEN,
  resolveDataServerUrl,
  resolveE2eOrigin,
} from '../scripts/e2e-setup.mjs'

const CHECKING_ID = 'e2e-accounts-group-checking'
const CARD_ID = 'e2e-accounts-group-card'
const CHECKING_NAME = 'QA Everyday Checking'
const CARD_NAME = 'QA Travel Card'

async function executeAccountFixture(sql: string, params: unknown[]) {
  const server = assertLoopbackTarget(resolveDataServerUrl())
  const origin = resolveE2eOrigin()
  assertLoopbackTarget(origin)
  const response = await fetch(new URL('/api/db/execute', server), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      'X-Shikin-Bridge': process.env.SHIKIN_DATA_SERVER_BRIDGE_TOKEN || E2E_TEST_BRIDGE_TOKEN,
    },
    body: JSON.stringify({ sql, params }),
  })
  if (!response.ok) {
    throw new Error(`Accounts E2E fixture failed (${response.status}): ${await response.text()}`)
  }
}

async function cleanAccountFixture() {
  await executeAccountFixture('DELETE FROM account_balance_history WHERE account_id IN (?, ?)', [
    CHECKING_ID,
    CARD_ID,
  ])
  await executeAccountFixture('DELETE FROM accounts WHERE id IN (?, ?)', [CHECKING_ID, CARD_ID])
}

function recentDate(daysAgo: number) {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - daysAgo)
  return date.toISOString().slice(0, 10)
}

test.describe('Accounts', () => {
  test.beforeEach(async ({ page }) => {
    await mockTauri(page)
  })

  test('renders page title and add button', async ({ page }) => {
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')

    await expect(page.locator('.native-topbar')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toHaveClass(/sr-only/)
    await expect(page.getByRole('button', { name: /Add Account/i }).first()).toBeVisible()
    await expect(page.locator('.native-subnav')).toHaveCount(0)
  })

  test('shows empty state without data', async ({ page }) => {
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')

    await expect(page.getByText('No accounts yet')).toBeVisible()
    await expect(page.getByText(/Add your first account/)).toBeVisible()
  })

  test('empty state has add account action', async ({ page }) => {
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')

    const emptyStateCard = page.locator('.native-panel').filter({ hasText: 'No accounts yet' })
    await expect(emptyStateCard).toBeVisible()
    await expect(emptyStateCard.getByRole('button', { name: /Add Account/i })).toBeVisible()
  })

  test('page has correct structure', async ({ page }) => {
    await page.goto('/accounts')
    await page.waitForLoadState('networkidle')

    await expect(page.locator('.page-content')).toBeVisible()
    await expect(page.locator('.page-toolbar')).toBeVisible()
  })

  test('filters grouped balances and returns from real recorded account detail', async ({
    page,
  }) => {
    await cleanAccountFixture()
    try {
      await executeAccountFixture(
        `INSERT INTO accounts (id, name, type, currency, balance)
         VALUES (?, ?, 'checking', 'USD', 123456), (?, ?, 'credit_card', 'USD', -2517)`,
        [CHECKING_ID, CHECKING_NAME, CARD_ID, CARD_NAME]
      )
      const previous = recentDate(14)
      const latest = recentDate(7)
      await executeAccountFixture(
        `INSERT INTO account_balance_history (id, account_id, date, balance)
         VALUES (?, ?, ?, -1572), (?, ?, ?, -2517)`,
        [`${CARD_ID}-previous`, CARD_ID, previous, `${CARD_ID}-latest`, CARD_ID, latest]
      )

      await page.goto('/accounts')
      await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
      const bank = page.getByRole('region', { name: 'Cash and bank' })
      const cards = page.getByRole('region', { name: 'Credit cards' })
      const checking = bank.getByRole('link', { name: CHECKING_NAME })
      const card = cards.getByRole('link', { name: CARD_NAME })
      await expect(checking).toHaveAccessibleDescription(/Checking.*\$1,234\.56.*USD/)
      await expect(card).toHaveAccessibleDescription(/Credit Card.*-\$25\.17.*USD/)
      await expect(page.getByRole('img', { name: /^Recorded balance/ })).toHaveCount(0)

      const bankBox = await bank.boundingBox()
      const cardBox = await cards.boundingBox()
      expect(bankBox).not.toBeNull()
      expect(cardBox).not.toBeNull()
      expect(Math.abs(bankBox!.width - cardBox!.width)).toBeLessThan(2)
      if ((page.viewportSize()?.width ?? 0) >= 1280) {
        expect(Math.abs(bankBox!.y - cardBox!.y)).toBeLessThan(2)
        expect(cardBox!.x).toBeGreaterThanOrEqual(bankBox!.x + bankBox!.width)
      } else {
        expect(Math.abs(bankBox!.x - cardBox!.x)).toBeLessThan(2)
        expect(cardBox!.y).toBeGreaterThanOrEqual(bankBox!.y + bankBox!.height)
      }

      const assets = page.getByRole('button', { name: 'Assets', exact: true })
      await assets.click()
      await expect(assets).toHaveAttribute('aria-pressed', 'true')
      await expect(checking).toBeVisible()
      await expect(card).toHaveCount(0)

      const debts = page.getByRole('button', { name: 'Debts', exact: true })
      await debts.click()
      await expect(debts).toHaveAttribute('aria-pressed', 'true')
      await expect(checking).toHaveCount(0)
      await card.press('Enter')
      await expect(page).toHaveURL(`/accounts?account=${CARD_ID}`)
      const detail = page.getByRole('article', { name: CARD_NAME })
      await expect(detail).toBeFocused()
      await expect(detail.getByRole('img', { name: `Recorded balance ${CARD_NAME}` })).toBeVisible()
      await detail.getByRole('button', { name: `More actions — ${CARD_NAME}` }).click()
      await detail.getByRole('button', { name: 'View exact data' }).click()
      const records = detail.getByRole('table', { name: /Exact recorded balances/ })
      const row = records.getByRole('row').filter({ hasText: previous })
      await expect(row).toContainText('-$15.72 USD')

      await page.getByRole('button', { name: 'Back to accounts' }).click()
      await expect(card).toBeFocused()
      await expect(debts).toHaveAttribute('aria-pressed', 'true')
      await expect(checking).toHaveCount(0)
    } finally {
      await cleanAccountFixture()
    }
  })
})
