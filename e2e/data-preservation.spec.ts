import { expect } from '@playwright/test'
import { executeE2eSql as execute, queryE2eSql as query } from './fixtures/e2e-db'
import { test } from './fixtures/route-read-settlement'
import {
  filterControl,
  showFilters,
  totalsCount,
  totalsTab,
  transactionDetail,
  visibleRowIds,
} from './fixtures/transactions-workspace'

const PREFIX = 'PRESERVE-P2B'
const IDS = {
  checking: `${PREFIX}-account-checking`,
  savings: `${PREFIX}-account-savings`,
  euro: `${PREFIX}-account-euro`,
  expenseCategory: `${PREFIX}-category-expense`,
  budget: `${PREFIX}-budget`,
  incomeCategory: `${PREFIX}-category-income`,
  splitTransaction: `${PREFIX}-transaction-split`,
  recurring: `${PREFIX}-recurring-future`,
  rate: `${PREFIX}-rate`,
}
const PROTECTED_TABLES = [
  'accounts',
  'categories',
  'subcategories',
  'transactions',
  'transaction_splits',
  'recurring_rules',
  'subscriptions',
  'budgets',
  'budget_revisions',
  'budget_periods',
  'exchange_rates',
  'manual_exchange_rates',
  'transaction_fx_evidence',
  'goals',
  'investments',
  'receivables',
  'category_rules',
  'category_suggestions',
  'cashflow_buckets',
  'cashflow_bucket_allocations',
  'credit_card_statements',
  'account_reconciliations',
] as const

async function cleanup() {
  await execute('DELETE FROM transaction_splits WHERE id LIKE ?', [`${PREFIX}%`])
  await execute('DELETE FROM transactions WHERE id LIKE ? OR description LIKE ?', [
    `${PREFIX}%`,
    `${PREFIX}%`,
  ])
  await execute('DELETE FROM recurring_rules WHERE id LIKE ?', [`${PREFIX}%`])
  await execute('DELETE FROM budgets WHERE id = ?', [IDS.budget])
  await execute('DELETE FROM account_balance_history WHERE account_id LIKE ?', [`${PREFIX}%`])
  await execute('DELETE FROM accounts WHERE id LIKE ? OR name LIKE ?', [`${PREFIX}%`, `${PREFIX}%`])
  await execute('DELETE FROM categories WHERE id LIKE ? OR name LIKE ?', [
    `${PREFIX}%`,
    `${PREFIX}%`,
  ])
  await execute('DELETE FROM exchange_rates WHERE id LIKE ?', [`${PREFIX}%`])
}

async function seedPreservationFixtures() {
  const now = '2026-03-01T12:00:00.000Z'
  await execute(
    `INSERT INTO accounts (id, name, type, currency, balance, icon, color, is_archived, is_primary, account_mode, created_at, updated_at)
     VALUES (?, ?, 'checking', 'USD', 987654, NULL, '#276fd6', 0, 0, 'transactional', ?, ?),
            (?, ?, 'savings', 'USD', 321000, NULL, '#18783c', 0, 0, 'transactional', ?, ?),
            (?, ?, 'checking', 'EUR', 222000, NULL, '#73777e', 0, 0, 'transactional', ?, ?)`,
    [
      IDS.checking,
      `${PREFIX} Checking`,
      now,
      now,
      IDS.savings,
      `${PREFIX} Savings`,
      now,
      now,
      IDS.euro,
      `${PREFIX} Euro`,
      now,
      now,
    ]
  )
  await execute(
    `INSERT INTO categories (id, name, icon, color, type, sort_order, created_at)
     VALUES (?, ?, 'utensils', '#f97316', 'expense', 901, ?),
            (?, ?, 'banknote', '#22c55e', 'income', 902, ?)`,
    [IDS.expenseCategory, `${PREFIX} Expense`, now, IDS.incomeCategory, `${PREFIX} Income`, now]
  )
  await execute(
    `INSERT INTO budgets (id, name, amount, currency, period, scope_json)
     VALUES (?, ?, 10000, 'USD', 'monthly', ?)`,
    [IDS.budget, `${PREFIX} Plan`, JSON.stringify({ categoryIds: [IDS.expenseCategory] })]
  )
  await execute(
    `INSERT INTO budget_revisions
       (id, budget_id, superseded_on, amount, currency, period, basis, scope_json,
        origin, recorded_at, overridden_at, override_audit_id)
     VALUES (?, ?, '2026-01-02', 9000, 'USD', 'monthly', 'gross_cashflow', '{}', 'recorded',
             ?, NULL, NULL),
            (?, ?, '2026-01-02', 8000, 'USD', 'monthly', 'gross_cashflow', '{}', 'recorded',
             ?, ?, ?)`,
    [
      `${PREFIX}-revision-active`,
      IDS.budget,
      now,
      `${PREFIX}-revision-overridden`,
      IDS.budget,
      now,
      now,
      `${PREFIX}-audit-reference`,
    ]
  )
  for (let index = 0; index < 55; index += 1) {
    const id = `${PREFIX}-transaction-${String(index).padStart(3, '0')}`
    const status = index % 3 === 0 ? 'pending' : index % 3 === 1 ? 'posted' : 'cleared'
    const type = index % 4 === 0 ? 'income' : 'expense'
    await execute(
      `INSERT INTO transactions (
        id, account_id, category_id, type, amount, currency, description, notes, status, source,
        date, tags, is_recurring, is_archived, ledger_treatment, reporting_treatment,
        transaction_kind, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'USD', ?, ?, ?, 'preservation-e2e', ?, '[]', 0, 0, 'normal', 'normal', 'standard', ?, ?)`,
      [
        id,
        IDS.checking,
        type === 'income' ? IDS.incomeCategory : IDS.expenseCategory,
        type,
        1000 + index,
        `${PREFIX} Ledger ${String(index).padStart(3, '0')}`,
        `${PREFIX} note ${index}`,
        status,
        `2026-02-${String((index % 27) + 1).padStart(2, '0')}`,
        now,
        now,
      ]
    )
  }
  await execute(
    `INSERT INTO transactions (
      id, account_id, category_id, transfer_to_account_id, type, amount, currency, description, notes, status, source,
      date, tags, is_recurring, is_archived, ledger_treatment, reporting_treatment,
      transaction_kind, created_at, updated_at
    ) VALUES (?, ?, NULL, NULL, 'expense', 7777, 'USD', ?, ?, 'posted', 'preservation-e2e',
      '2026-02-14', '[]', 0, 0, 'normal', 'normal', 'standard', ?, ?),
      (?, ?, NULL, ?, 'transfer', 5555, 'USD', ?, NULL, 'posted', 'preservation-e2e',
      '2026-02-15', '[]', 0, 0, 'normal', 'exclude_from_cashflow', 'standard', ?, ?),
      (?, ?, ?, NULL, 'expense', 1999, 'EUR', ?, NULL, 'posted', 'preservation-e2e',
      '2026-02-16', '[]', 0, 0, 'normal', 'normal', 'standard', ?, ?)`,
    [
      IDS.splitTransaction,
      IDS.checking,
      `${PREFIX} Split Ledger`,
      `${PREFIX} split note`,
      now,
      now,
      `${PREFIX}-transaction-transfer`,
      IDS.checking,
      IDS.savings,
      `${PREFIX} Transfer Ledger`,
      now,
      now,
      `${PREFIX}-transaction-eur`,
      IDS.euro,
      IDS.expenseCategory,
      `${PREFIX} EUR Ledger`,
      now,
      now,
    ]
  )
  await execute(
    `INSERT INTO transaction_splits (id, transaction_id, category_id, amount, notes, created_at)
     VALUES (?, ?, ?, 3000, ?, ?), (?, ?, ?, 4777, ?, ?)`,
    [
      `${PREFIX}-split-a`,
      IDS.splitTransaction,
      IDS.expenseCategory,
      `${PREFIX} first`,
      now,
      `${PREFIX}-split-b`,
      IDS.splitTransaction,
      IDS.expenseCategory,
      `${PREFIX} second`,
      now,
    ]
  )
  await execute(
    `INSERT INTO recurring_rules (
      id, description, amount, currency, type, frequency, next_date, end_date, account_id,
      category_id, tags, notes, active, anchor_kind, anchor_day, created_at, updated_at
    ) VALUES (?, ?, 2500, 'USD', 'expense', 'monthly', '2099-12-15', NULL, ?, ?, '', ?, 1, 'fixed_day', 15, ?, ?)`,
    [
      IDS.recurring,
      `${PREFIX} Future Rule`,
      IDS.checking,
      IDS.expenseCategory,
      `${PREFIX} future only`,
      now,
      now,
    ]
  )
  await execute(
    `INSERT INTO exchange_rates (id, from_currency, to_currency, rate, date, created_at)
     VALUES (?, 'USD', 'EUR', 0.91, '2099-12-15', ?)`,
    [IDS.rate, now]
  )
}

async function captureProtectedState() {
  const counts = Object.fromEntries(
    await Promise.all(
      PROTECTED_TABLES.map(async (table) => {
        const rows = await query<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`)
        return [table, Number(rows[0]?.count ?? -1)]
      })
    )
  )
  const fixtures = {
    accounts: await query('SELECT * FROM accounts WHERE id LIKE ? ORDER BY id', [`${PREFIX}%`]),
    categories: await query('SELECT * FROM categories WHERE id LIKE ? ORDER BY id', [`${PREFIX}%`]),
    transactions: await query('SELECT * FROM transactions WHERE id LIKE ? ORDER BY id', [
      `${PREFIX}%`,
    ]),
    budgets: await query('SELECT * FROM budgets WHERE id = ?', [IDS.budget]),
    budgetRevisions: await query('SELECT * FROM budget_revisions WHERE budget_id = ? ORDER BY id', [
      IDS.budget,
    ]),
    exchangeRates: await query('SELECT * FROM exchange_rates WHERE id = ?', [IDS.rate]),
    splits: await query('SELECT * FROM transaction_splits WHERE id LIKE ? ORDER BY id', [
      `${PREFIX}%`,
    ]),
    recurring: await query('SELECT * FROM recurring_rules WHERE id LIKE ? ORDER BY id', [
      `${PREFIX}%`,
    ]),
  }
  expect(fixtures.budgets).toHaveLength(1)
  expect(fixtures.exchangeRates).toHaveLength(1)
  return { counts, fixtures }
}

/** The first page of the description-ascending scope, then the second page's eight rows. */
const ledgerIds = (indexes: number[]) =>
  indexes.map((index) => `${PREFIX}-transaction-${String(index).padStart(3, '0')}`)
const FIRST_PAGE = [
  `${PREFIX}-transaction-eur`,
  ...ledgerIds(Array.from({ length: 49 }, (_, index) => index)),
]
const SECOND_PAGE = [
  ...ledgerIds([49, 50, 51, 52, 53, 54]),
  IDS.splitTransaction,
  `${PREFIX}-transaction-transfer`,
]

test.describe('read-only app data preservation', () => {
  test.beforeEach(async () => {
    await cleanup()
    await seedPreservationFixtures()
  })
  test.afterEach(async () => cleanup())

  test('paging, inspecting and filtering transactions preserve seeded rows and table counts', async ({
    page,
    routeReads,
  }) => {
    test.setTimeout(60000)
    const before = await captureProtectedState()
    // An explicit size makes phones read 50 rows as well; their default is 25.
    const scope = `search=${PREFIX}&sort=description&direction=asc&pageSize=50`

    await page.goto(`/transactions?${scope}`)
    await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
    await expect(totalsCount(page)).toHaveText('58 transactions')
    await expect.poll(() => visibleRowIds(page)).toEqual(FIRST_PAGE)
    await expect(page.getByText('1–50 of 58 transactions')).toBeVisible()

    await page
      .getByRole('navigation', { name: 'Transaction pages' })
      .getByRole('button', { name: 'Next page' })
      .click()
    await expect(page).toHaveURL(/page=2/)
    await expect.poll(() => visibleRowIds(page)).toEqual(SECOND_PAGE)
    await expect(page.getByText('51–58 of 58 transactions')).toBeVisible()
    await expect(totalsCount(page)).toHaveText('58 transactions')

    // The split keeps both parts, and the transfer shows its destination.
    const detail = transactionDetail(page)
    await page.locator(`[data-transaction-row="${IDS.splitTransaction}"]`).click()
    await expect(detail.getByRole('heading', { name: `${PREFIX} Split Ledger` })).toBeVisible()
    // Parts are listed largest first.
    await expect(detail.locator('[data-transaction-split-parts] li')).toHaveText([
      `${PREFIX} Expense$47.77`,
      `${PREFIX} Expense$30.00`,
    ])
    await page.keyboard.press('Escape')
    await expect(detail).toHaveCount(0)
    await page.locator(`[data-transaction-row="${PREFIX}-transaction-transfer"]`).click()
    await expect(
      detail.locator(`[data-transaction-detail="${PREFIX}-transaction-transfer"]`)
    ).toBeVisible()
    await expect(detail).toContainText(`${PREFIX} Checking → ${PREFIX} Savings`)
    await page.keyboard.press('Escape')
    await expect(detail).toHaveCount(0)

    // The account filter matches a transfer by its destination, and restarts paging.
    await showFilters(page)
    await filterControl(page, 'Account').selectOption(IDS.savings)
    await expect(page).not.toHaveURL(/page=2/)
    await expect.poll(() => visibleRowIds(page)).toEqual([`${PREFIX}-transaction-transfer`])
    await filterControl(page, 'Account').selectOption('all')
    await expect.poll(() => visibleRowIds(page)).toEqual(FIRST_PAGE)

    await page.getByRole('button', { name: 'More filters' }).click()
    await filterControl(page, 'Currency').selectOption('EUR')
    await expect.poll(() => visibleRowIds(page)).toEqual([`${PREFIX}-transaction-eur`])
    await filterControl(page, 'Currency').selectOption('USD')
    await expect(totalsCount(page)).toHaveText('57 transactions')
    await filterControl(page, 'Status').selectOption('pending')

    // The 19 pending fixtures are indices 0, 3, ..., 54, in the description-ascending sort
    // the address asks for. The previous result stays on screen during reads: require this
    // latest one before a possibly cached document networkidle state.
    const pending = ledgerIds(Array.from({ length: 19 }, (_, index) => index * 3))
    await expect.poll(() => visibleRowIds(page)).toEqual(pending)
    await expect(totalsCount(page)).toHaveText('19 transactions')
    await expect(totalsTab(page, 'Income')).toContainText('Nothing recorded')
    await expect(totalsTab(page, 'Spending')).toContainText('Nothing recorded')

    // Exactly one inspector for the selected record, and none without a selection.
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(0)
    await page.locator(`[data-transaction-row="${pending[0]}"]`).click()
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
    await expect(page.locator(`[data-transaction-detail="${pending[0]}"]`)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(0)

    // The Upcoming tab keeps the scope for the way back.
    await page.getByRole('tab', { name: 'Upcoming', exact: true }).click()
    await expect(page.locator('#transactions-upcoming-panel dl')).toBeVisible()
    await page.getByRole('tab', { name: 'All', exact: true }).click()
    await expect(totalsCount(page)).toHaveText('19 transactions')
    await expect.poll(() => visibleRowIds(page)).toEqual(pending)
    await routeReads.wait()

    const after = await captureProtectedState()
    expect(after.counts).toEqual(before.counts)
    expect(after.fixtures).toEqual(before.fixtures)

    await test.step('negative control: owned budget and rate edits are visible without row count changes', async () => {
      await execute('UPDATE budgets SET amount = 10100 WHERE id = ?', [IDS.budget])
      await execute('UPDATE exchange_rates SET rate = 0.92 WHERE id = ?', [IDS.rate])

      const changed = await captureProtectedState()
      expect(changed.counts).toEqual(after.counts)
      expect(changed.fixtures.budgets).toEqual([{ ...after.fixtures.budgets[0], amount: 10100 }])
      expect(changed.fixtures.exchangeRates).toEqual([
        { ...after.fixtures.exchangeRates[0], rate: 0.92 },
      ])
      expect(changed.fixtures.budgets).not.toEqual(after.fixtures.budgets)
      expect(changed.fixtures.exchangeRates).not.toEqual(after.fixtures.exchangeRates)
    })
  })

  // Check each route family against a fresh baseline, before testing the persistent preference.
  const tours = {
    'ledger, accounts and planning': [
      '/',
      '/transactions',
      '/transactions?tab=upcoming',
      '/settings?section=categories',
      '/categories',
      '/accounts',
      '/investments',
      '/receivables',
      '/budgets',
      '/budgets?tab=goals',
      '/goals',
      '/bills',
      '/bill-calendar',
      '/debt-payoff',
    ],
    'reports and settings': [
      '/forecast',
      '/insights',
      '/reports',
      '/reports?tab=net-worth',
      '/net-worth',
      '/reports?tab=heatmap',
      '/spending-heatmap',
      '/spending-insights',
      '/settings',
      '/extensions',
      '/transactions',
    ],
  }
  for (const [name, paths] of Object.entries(tours)) {
    test(`${name} routes, tabs and old addresses preserve seeded rows and table counts`, async ({
      page,
      routeReads,
    }) => {
      test.setTimeout(60000)
      const before = await captureProtectedState()
      for (const path of paths) {
        await page.goto(path)
        await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
        await routeReads.wait()
      }
      const after = await captureProtectedState()
      expect(after.counts).toEqual(before.counts)
      expect(after.fixtures).toEqual(before.fixtures)
    })
  }

  test('appearance and reload preserve selected details, seeded rows and table counts', async ({
    page,
    routeReads,
  }) => {
    const before = await captureProtectedState()
    await page.goto('/settings')
    const generalSettings = page.locator('#settings-general')
    await generalSettings.waitFor()
    await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
    const appearance = generalSettings.getByRole('radiogroup', {
      name: 'Appearance',
      exact: true,
    })
    const lightAppearance = appearance.getByRole('radio', { name: 'Light', exact: true })
    const darkAppearance = appearance.getByRole('radio', { name: 'Dark', exact: true })
    await expect(
      generalSettings.getByRole('heading', { name: 'General', exact: true })
    ).toBeVisible()
    await expect(appearance).toBeVisible()
    await expect(lightAppearance).toBeVisible()
    await expect(darkAppearance).toBeVisible()
    await expect(appearance.getByRole('radio', { name: 'Saved custom', exact: true })).toBeVisible()
    await routeReads.wait()
    const wasDark = (await page.locator('html').getAttribute('data-appearance')) === 'native-dark'
    await expect(darkAppearance).toHaveAttribute('aria-checked', String(wasDark))
    const appearanceValue = wasDark ? 'native-light' : 'native-dark'
    await (wasDark ? lightAppearance : darkAppearance).click()
    await expect(page.locator('html')).toHaveAttribute('data-appearance', appearanceValue)

    await expect(page.getByRole('button', { name: 'More pages' })).toHaveCount(0)
    await page.goto('/settings?section=categories')
    await expect(page.getByRole('region', { name: 'Categories', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-appearance', appearanceValue)
    await routeReads.wait()

    // A selected record survives a reload, and the chosen appearance outlives both.
    await page.goto(`/transactions?search=${PREFIX}&selected=${IDS.splitTransaction}`)
    await page.locator('#transactions-all-panel [data-transaction-row]').first().waitFor()
    await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
    await expect(page.locator(`[data-transaction-detail="${IDS.splitTransaction}"]`)).toBeVisible()
    // The list's own reads must have finished: a reload would abort any still in flight.
    await expect(totalsCount(page)).toHaveText('58 transactions')
    await routeReads.wait()
    await page.reload()
    await page.locator('#transactions-all-panel [data-transaction-row]').first().waitFor()
    await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
    await expect(page.locator(`[data-transaction-detail="${IDS.splitTransaction}"]`)).toBeVisible()
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
    await expect(page.locator('html')).toHaveAttribute('data-appearance', appearanceValue)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(0)

    await routeReads.wait()
    const after = await captureProtectedState()
    expect(after.counts).toEqual(before.counts)
    expect(after.fixtures).toEqual(before.fixtures)
  })
})
