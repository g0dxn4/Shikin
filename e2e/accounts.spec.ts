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
const EURO_ID = 'e2e-accounts-group-euro'
const CHECKING_NAME = 'QA Everyday Checking'
const CARD_NAME = 'QA Travel Card'
const EURO_NAME = 'QA Euro Bank'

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
  const accountIds = [CHECKING_ID, CARD_ID, EURO_ID]
  await executeAccountFixture('DELETE FROM transactions WHERE account_id IN (?, ?, ?)', accountIds)
  await executeAccountFixture(
    'DELETE FROM account_balance_history WHERE account_id IN (?, ?, ?)',
    accountIds
  )
  await executeAccountFixture('DELETE FROM accounts WHERE id IN (?, ?, ?)', accountIds)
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
      const kpi = page.getByRole('region', { name: 'Account totals by group' })
      await expect(kpi.getByRole('tab', { name: 'Cash and bank' })).toHaveAccessibleDescription(
        /\$1,234\.56/
      )
      await expect(kpi.getByRole('tab', { name: 'Credit cards' })).toHaveAccessibleDescription(
        /\u2212\$25\.17/
      )
      const bank = page.getByRole('region', { name: 'Cash and bank' })
      const cards = page.getByRole('region', { name: 'Credit cards' })
      const checking = bank.getByRole('link', { name: CHECKING_NAME })
      const card = cards.getByRole('link', { name: CARD_NAME })
      await expect(checking).toHaveAccessibleDescription(/Checking.*\$1,234\.56.*USD/)
      await expect(card).toHaveAccessibleDescription(/Credit Card.*\u2212\$25\.17.*USD/)
      await expect(page.getByRole('img', { name: `Recorded balance ${CARD_NAME}` })).toHaveCount(0)

      // One table below the KPI: groups share its columns and stack in reading order.
      const kpiBox = await kpi.boundingBox()
      const bankBox = await bank.boundingBox()
      const cardBox = await cards.boundingBox()
      expect(kpiBox).not.toBeNull()
      expect(bankBox).not.toBeNull()
      expect(cardBox).not.toBeNull()
      expect(bankBox!.y).toBeGreaterThanOrEqual(kpiBox!.y + kpiBox!.height)
      expect(Math.abs(bankBox!.width - cardBox!.width)).toBeLessThan(2)
      expect(Math.abs(bankBox!.x - cardBox!.x)).toBeLessThan(2)
      expect(cardBox!.y).toBeGreaterThanOrEqual(bankBox!.y + bankBox!.height)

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
      await expect(row).toContainText('\u2212$15.72 USD')

      await page
        .getByRole('dialog', { name: 'Account details' })
        .getByRole('button', { name: 'Close' })
        .click()
      await expect(card).toBeFocused()
      await expect(debts).toHaveAttribute('aria-pressed', 'true')
      await expect(checking).toHaveCount(0)
    } finally {
      await cleanAccountFixture()
    }
  })

  test('shows recent account activity with transfer directions and links to the full ledger', async ({
    page,
  }) => {
    const latest = recentDate(2)
    const older = recentDate(7)
    await cleanAccountFixture()
    try {
      await executeAccountFixture(
        `INSERT INTO accounts (id, name, type, currency, balance)
         VALUES (?, ?, 'checking', 'USD', 120000),
                (?, ?, 'credit_card', 'USD', -2500),
                (?, ?, 'checking', 'EUR', 65000)`,
        [CHECKING_ID, CHECKING_NAME, CARD_ID, CARD_NAME, EURO_ID, EURO_NAME]
      )
      const records = [
        [
          `${CHECKING_ID}-c`,
          EURO_ID,
          CHECKING_ID,
          'transfer',
          700,
          'EUR',
          'Legacy FX transfer',
          latest,
          'normal',
        ],
        [
          `${CHECKING_ID}-b`,
          CHECKING_ID,
          CARD_ID,
          'transfer',
          1600,
          'USD',
          'Card payment',
          latest,
          'normal',
        ],
        [
          `${CHECKING_ID}-a`,
          CARD_ID,
          CHECKING_ID,
          'transfer',
          2500,
          'USD',
          'Incoming transfer',
          latest,
          'staged_no_balance_impact',
        ],
        [
          `${EURO_ID}-only`,
          EURO_ID,
          null,
          'income',
          4200,
          'EUR',
          'Other account only',
          latest,
          'normal',
        ],
        ...Array.from({ length: 25 }, (_, index) => [
          `${CHECKING_ID}-older-${String(index).padStart(2, '0')}`,
          CHECKING_ID,
          null,
          'expense',
          199,
          'USD',
          `Older expense ${index}`,
          older,
          'normal',
        ]),
      ]
      await executeAccountFixture(
        `INSERT INTO transactions (
           id, account_id, transfer_to_account_id, type, amount, currency, description, date,
           ledger_treatment
         ) VALUES ${records.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
        records.flat()
      )
      await executeAccountFixture(
        `INSERT INTO transactions (
           id, account_id, type, amount, currency, description, date, is_archived, transaction_kind
         ) VALUES (?, ?, 'income', 999, 'USD', 'Legacy transfer mirror', ?, 0, 'archived_transfer_mirror')`,
        [`${CHECKING_ID}-000-mirror`, CHECKING_ID, latest]
      )

      await page.goto(`/accounts?account=${CHECKING_ID}`)
      const activity = page.getByRole('region', { name: 'Recent activity' })
      const transactions = activity.getByRole('button', { name: /^View transaction:/ })
      // The pane shows the latest ten; paging and filters live in the Transactions ledger.
      await expect(transactions).toHaveCount(10)
      await expect(
        activity.getByRole('button', { name: 'View transaction: Legacy transfer mirror' })
      ).toHaveCount(0)
      const incoming = transactions.nth(0)
      const outgoing = transactions.nth(1)
      const fx = transactions.nth(2)
      await expect(incoming).toHaveAccessibleName('View transaction: Incoming transfer')
      await expect(incoming).toHaveAccessibleDescription(
        /Transfer from QA Travel Card.*Staged.*\+\$25\.00.*USD/
      )
      await expect(outgoing).toHaveAccessibleName('View transaction: Card payment')
      await expect(outgoing).toHaveAccessibleDescription(
        /Transfer to QA Travel Card.*\u2212\$16\.00.*USD/
      )
      await expect(fx).toHaveAccessibleName('View transaction: Legacy FX transfer')
      await expect(fx).toHaveAccessibleDescription(
        /Transfer from QA Euro Bank.*Amount unavailable in USD/
      )
      await expect(fx).not.toContainText(/[$€]/)

      await outgoing.press('Enter')
      const dialog = page.getByRole('dialog', { name: 'Edit Transaction' })
      await expect(dialog.getByLabel('Description')).toHaveValue('Card payment')
      await dialog.getByRole('button', { name: 'Close' }).click()
      await expect(outgoing).toBeFocused()

      await page
        .getByRole('dialog', { name: 'Account details' })
        .getByRole('button', { name: 'Close' })
        .click()
      await page.getByRole('link', { name: EURO_NAME }).click()
      await expect(
        activity.getByRole('button', { name: 'View transaction: Other account only' })
      ).toBeVisible()
      await expect(activity.getByRole('button', { name: /^View transaction:/ })).toHaveCount(2)

      await activity.getByRole('link', { name: 'All transactions' }).click()
      await expect(page).toHaveURL(`/transactions?account=${EURO_ID}`)
    } finally {
      await cleanAccountFixture()
    }
  })
})
