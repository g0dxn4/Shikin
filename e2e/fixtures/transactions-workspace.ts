/**
 * Test-owned synthetic data for the Transactions workspace: 125 records (more than two pages of
 * 50), a transfer, a split, a second currency, pending rows and five weekly repeating rules.
 * Every identifier and description starts with an owned prefix so cleanup never touches
 * anything else. Not a product fixture.
 */
import { expect, type Locator, type Page } from '@playwright/test'
import { executeE2eSql } from './e2e-db'

export const WS = 'QA TXW'
const ID = 'qa-txw'

export const WS_ACCOUNT = {
  checking: { id: `${ID}-checking`, name: `${WS} Checking` },
  savings: { id: `${ID}-savings`, name: `${WS} Savings` },
  euro: { id: `${ID}-euro`, name: `${WS} Euro` },
} as const

const CATEGORY = {
  expense: { id: `${ID}-category-expense`, name: `${WS} Expense` },
  income: { id: `${ID}-category-income`, name: `${WS} Income` },
} as const

interface WorkspaceRow {
  id: string
  accountId: string
  categoryId: string | null
  transferToAccountId: string | null
  type: 'expense' | 'income' | 'transfer'
  amount: number
  currency: 'USD' | 'EUR'
  description: string
  notes: string | null
  status: 'posted' | 'pending'
  date: string
}

/** 120 USD checking rows on 120 consecutive days from 2025-01-01, then five newer special rows. */
function buildRows(): WorkspaceRow[] {
  const rows: WorkspaceRow[] = []
  for (let index = 0; index < 120; index += 1) {
    const income = index % 4 === 0
    const label = String(index).padStart(3, '0')
    rows.push({
      id: `${ID}-row-${label}`,
      accountId: WS_ACCOUNT.checking.id,
      categoryId: income ? CATEGORY.income.id : CATEGORY.expense.id,
      transferToAccountId: null,
      type: income ? 'income' : 'expense',
      amount: 1000 + index * 7,
      currency: 'USD',
      description: `${WS} Row ${label}`,
      notes: null,
      status: index % 10 === 3 ? 'pending' : 'posted',
      date: new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10),
    })
  }
  const base = {
    categoryId: null,
    transferToAccountId: null,
    notes: null,
    status: 'posted',
  } as const
  rows.push(
    {
      ...base,
      id: `${ID}-transfer`,
      accountId: WS_ACCOUNT.checking.id,
      transferToAccountId: WS_ACCOUNT.savings.id,
      type: 'transfer',
      amount: 5555,
      currency: 'USD',
      description: `${WS} Transfer`,
      date: '2025-05-01',
    },
    {
      ...base,
      id: `${ID}-split`,
      accountId: WS_ACCOUNT.checking.id,
      type: 'expense',
      amount: 7777,
      currency: 'USD',
      description: `${WS} Split`,
      notes: `${WS} split note`,
      date: '2025-05-02',
    },
    {
      ...base,
      id: `${ID}-euro-a`,
      accountId: WS_ACCOUNT.euro.id,
      categoryId: CATEGORY.expense.id,
      type: 'expense',
      amount: 1999,
      currency: 'EUR',
      description: `${WS} Euro A`,
      date: '2025-05-03',
    },
    {
      ...base,
      id: `${ID}-euro-b`,
      accountId: WS_ACCOUNT.euro.id,
      categoryId: CATEGORY.expense.id,
      type: 'expense',
      amount: 2500,
      currency: 'EUR',
      description: `${WS} Euro B`,
      date: '2025-05-04',
    },
    {
      ...base,
      id: `${ID}-euro-c`,
      accountId: WS_ACCOUNT.euro.id,
      categoryId: CATEGORY.income.id,
      type: 'income',
      amount: 4000,
      currency: 'EUR',
      description: `${WS} Euro C`,
      date: '2025-05-05',
    }
  )
  return rows
}

const WORKSPACE_ROWS: readonly WorkspaceRow[] = buildRows()
export const WORKSPACE_SPLIT = { id: `${ID}-split`, parts: [3000, 4777] as const }
export const WS_CATEGORY = CATEGORY

interface WorkspaceFilter {
  from?: string
  to?: string
  type?: WorkspaceRow['type']
  accountId?: string
  categoryId?: string
  status?: WorkspaceRow['status']
  currency?: WorkspaceRow['currency']
}

/** The owned rows a scope matches, in visible order: date descending, then id ascending. */
export function workspaceRowsFor(filter: WorkspaceFilter = {}): WorkspaceRow[] {
  return WORKSPACE_ROWS.filter(
    (row) =>
      (!filter.from || row.date >= filter.from) &&
      (!filter.to || row.date <= filter.to) &&
      (!filter.type || row.type === filter.type) &&
      (!filter.accountId ||
        row.accountId === filter.accountId ||
        row.transferToAccountId === filter.accountId) &&
      // A split parent belongs to every category one of its parts uses.
      (!filter.categoryId ||
        row.categoryId === filter.categoryId ||
        (row.id === WORKSPACE_SPLIT.id && filter.categoryId === CATEGORY.expense.id)) &&
      (!filter.status || row.status === filter.status) &&
      (!filter.currency || row.currency === filter.currency)
  ).sort((a, b) => b.date.localeCompare(a.date) || (a.id < b.id ? -1 : 1))
}

interface WorkspaceFigures {
  count: number
  /** Posted income/expense rows with no consumption classification. */
  unclassified: number
  income: Record<string, number>
  spending: Record<string, number>
}

/** What the totals and the classification pointer must show for the owned rows in a scope. */
export function workspaceFigures(filter: WorkspaceFilter = {}): WorkspaceFigures {
  const scoped = workspaceRowsFor(filter)
  const figures: WorkspaceFigures = {
    count: scoped.length,
    unclassified: 0,
    income: {},
    spending: {},
  }
  for (const row of scoped) {
    if (row.type === 'transfer' || row.status !== 'posted') continue
    figures.unclassified += 1
    const into = row.type === 'income' ? figures.income : figures.spending
    into[row.currency] = (into[row.currency] ?? 0) + row.amount
  }
  return figures
}

/** English figure as the list renders it: the sign is added by the caller. */
function figureText(centavos: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(centavos / 100)
}

/** A civil `YYYY-MM-DD` day relative to today in the machine's local zone. */
export function localDay(offsetDays: number): string {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

/** Five weekly expense rules of $100.00 first due tomorrow through five days from today. */
export const WORKSPACE_RULES = Array.from({ length: 5 }, (_, index) => ({
  id: `${ID}-rule-${index + 1}`,
  name: `${WS} Rule ${index + 1}`,
  firstDueOffset: index + 1,
  amount: 10000,
}))

export async function cleanupWorkspace(): Promise<void> {
  const owned = `${ID}%`
  const description = `${WS}%`
  await executeE2eSql('DELETE FROM transaction_splits WHERE id LIKE ?', [owned])
  await executeE2eSql(
    'DELETE FROM transaction_splits WHERE transaction_id IN (SELECT id FROM transactions WHERE id LIKE ? OR description LIKE ? OR account_id LIKE ?)',
    [owned, description, owned]
  )
  await executeE2eSql(
    'DELETE FROM transactions WHERE id LIKE ? OR description LIKE ? OR account_id LIKE ?',
    [owned, description, owned]
  )
  await executeE2eSql('DELETE FROM recurring_rules WHERE id LIKE ? OR description LIKE ?', [
    owned,
    description,
  ])
  await executeE2eSql('DELETE FROM account_balance_history WHERE account_id LIKE ?', [owned])
  await executeE2eSql('DELETE FROM accounts WHERE id LIKE ?', [owned])
  await executeE2eSql('DELETE FROM categories WHERE id LIKE ?', [owned])
}

export async function seedWorkspace(): Promise<void> {
  const now = '2025-06-01T12:00:00.000Z'
  await executeE2eSql(
    `INSERT INTO accounts (id, name, type, currency, balance, icon, color, is_archived, is_primary, account_mode, created_at, updated_at)
     VALUES (?, ?, 'checking', 'USD', 500000, NULL, '#276fd6', 0, 0, 'transactional', ?, ?),
            (?, ?, 'savings', 'USD', 250000, NULL, '#18783c', 0, 0, 'transactional', ?, ?),
            (?, ?, 'checking', 'EUR', 120000, NULL, '#73777e', 0, 0, 'transactional', ?, ?)`,
    [
      WS_ACCOUNT.checking.id,
      WS_ACCOUNT.checking.name,
      now,
      now,
      WS_ACCOUNT.savings.id,
      WS_ACCOUNT.savings.name,
      now,
      now,
      WS_ACCOUNT.euro.id,
      WS_ACCOUNT.euro.name,
      now,
      now,
    ]
  )
  await executeE2eSql(
    `INSERT INTO categories (id, name, icon, color, type, sort_order, created_at)
     VALUES (?, ?, 'utensils', '#f97316', 'expense', 911, ?),
            (?, ?, 'banknote', '#22c55e', 'income', 912, ?)`,
    [CATEGORY.expense.id, CATEGORY.expense.name, now, CATEGORY.income.id, CATEGORY.income.name, now]
  )
  const chunk = 25
  for (let start = 0; start < WORKSPACE_ROWS.length; start += chunk) {
    const rows = WORKSPACE_ROWS.slice(start, start + chunk)
    await executeE2eSql(
      `INSERT INTO transactions (
         id, account_id, category_id, transfer_to_account_id, type, amount, currency, description,
         notes, status, source, date, tags, is_recurring, is_archived, ledger_treatment,
         reporting_treatment, transaction_kind, created_at, updated_at
       ) VALUES ${rows
         .map(
           () =>
             "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, '[]', 0, 0, 'normal', 'normal', 'standard', ?, ?)"
         )
         .join(', ')}`,
      rows.flatMap((row) => [
        row.id,
        row.accountId,
        row.categoryId,
        row.transferToAccountId,
        row.type,
        row.amount,
        row.currency,
        row.description,
        row.notes,
        row.status,
        row.date,
        now,
        now,
      ])
    )
  }
  await executeE2eSql(
    `INSERT INTO transaction_splits (id, transaction_id, category_id, amount, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)`,
    [
      `${ID}-split-a`,
      WORKSPACE_SPLIT.id,
      CATEGORY.expense.id,
      WORKSPACE_SPLIT.parts[0],
      `${WS} first part`,
      now,
      `${ID}-split-b`,
      WORKSPACE_SPLIT.id,
      CATEGORY.expense.id,
      WORKSPACE_SPLIT.parts[1],
      `${WS} second part`,
      now,
    ]
  )
}

/** A record with more history than the preview limit and enough notes to scroll the dock. */
export async function seedWorkspaceRelatedRecords(): Promise<{ id: string; description: string }> {
  const id = `${ID}-related-selected`
  const description = `${WS} Related`
  const rows = Array.from({ length: 23 }, (_, index) => {
    const day = String(index + 1).padStart(2, '0')
    const last = index === 22
    return [
      last ? id : `${ID}-related-${day}`,
      WS_ACCOUNT.checking.id,
      CATEGORY.expense.id,
      description,
      last ? Array.from({ length: 36 }, (_, line) => `Receipt note ${line + 1}`).join('\n') : null,
      `2025-06-${day}`,
    ]
  })
  await executeE2eSql(
    `INSERT INTO transactions (
       id, account_id, category_id, type, amount, currency, description, notes, status, source, date
     ) VALUES ${rows.map(() => "(?, ?, ?, 'expense', 125, 'USD', ?, ?, 'posted', 'manual', ?)").join(', ')}`,
    rows.flat()
  )
  return { id, description }
}

/** Weekly rules; their first due dates are relative to the day the test runs. */
export async function seedWorkspaceRules(): Promise<void> {
  const now = '2025-06-01T12:00:00.000Z'
  for (const rule of WORKSPACE_RULES) {
    await executeE2eSql(
      `INSERT INTO recurring_rules (
         id, description, amount, currency, type, frequency, next_date, end_date, account_id,
         category_id, tags, notes, active, anchor_kind, anchor_day, created_at, updated_at
       ) VALUES (?, ?, ?, 'USD', 'expense', 'weekly', ?, NULL, ?, ?, '', NULL, 1, NULL, NULL, ?, ?)`,
      [
        rule.id,
        rule.name,
        rule.amount,
        localDay(rule.firstDueOffset),
        WS_ACCOUNT.checking.id,
        CATEGORY.expense.id,
        now,
        now,
      ]
    )
  }
}

/** A filter control by its visible label (the label wraps the control). */
export function filterControl(page: Page, label: string): Locator {
  return page.getByRole('combobox', { name: new RegExp(`^${label}`) })
}

/** The selected record: a right sheet below 1920 CSS px, a docked aside from 1920 up. */
export function transactionDetail(page: Page, name = 'Transaction'): Locator {
  return (page.viewportSize()?.width ?? 0) >= 1920
    ? page.getByRole('complementary', { name, exact: true })
    : page.getByRole('dialog', { name, exact: true })
}

/** Ids of the list rows on screen, in order. Poll it: it is the latest-result assertion. */
export async function visibleRowIds(page: Page): Promise<(string | null)[]> {
  return page
    .locator('[data-transaction-item]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-transaction-item')))
}

/** The Matching figure ("125 transactions"); it exists only for the settled current scope. */
export function totalsCount(page: Page): Locator {
  return page.locator('[data-totals-count] [data-kpi-tab="matching"] [data-kpi-figure="figure"]')
}

/** One totals tab (Spending, Income, Matching) by its visible label. */
export function totalsTab(page: Page, label: string): Locator {
  return page.locator('[data-totals-modules]').getByRole('tab', { name: label, exact: true })
}

/**
 * Matching count plus native income and spending figures for the settled current scope. Each
 * currency is its own entry and the figure shows exactly those entries, nothing more: the
 * currency code is omitted because "$" and "€" already identify USD and EUR; income is signed,
 * spending stays plain.
 */
export async function expectWorkspaceTotals(page: Page, figures: WorkspaceFigures): Promise<void> {
  await expect(totalsCount(page)).toHaveText(
    `${figures.count} transaction${figures.count === 1 ? '' : 's'}`
  )
  for (const [label, sums, sign] of [
    ['Income', figures.income, '+'],
    ['Spending', figures.spending, ''],
  ] as const) {
    const tab = totalsTab(page, label)
    const entries = Object.entries(sums)
    if (entries.length === 0) await expect(tab).toContainText('Nothing recorded')
    else {
      const figure = tab.locator('[data-kpi-figure="figure"]')
      const expected = entries.map(
        ([currency, centavos]) => `${sign}${figureText(centavos, currency)}`
      )
      await expect
        .poll(async () => (await figure.innerText()).trim().split(/\s+/).sort(), {
          message: `${label} lists exactly ${expected.join(' ')}`,
        })
        .toEqual(expected.sort())
      if (sign === '') await expect(figure).not.toContainText('\u2212')
    }
  }
}

/** Phones (below 768px) fold every filter but search behind one Filters button. */
export async function showFilters(page: Page, toggleName = 'Filters'): Promise<void> {
  if ((page.viewportSize()?.width ?? 0) >= 768) return
  const toggle = page.getByRole('button', { name: new RegExp(`^${toggleName}`) })
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
}

/** The estimate opens by itself from 1280px up; below that it is closed until chosen. */
export async function openMonthlyEstimate(
  page: Page,
  panel: Locator,
  toggleName = 'Monthly cost estimate'
): Promise<void> {
  const toggle = panel.getByRole('button', { name: toggleName })
  const wide = (page.viewportSize()?.width ?? 0) >= 1280
  await expect(toggle).toHaveAttribute('aria-expanded', wide ? 'true' : 'false')
  if (!wide) await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
}
