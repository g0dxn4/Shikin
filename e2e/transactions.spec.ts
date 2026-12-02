import { test, expect, type Locator, type Page } from '@playwright/test'
import { executeE2eSql, queryE2eSql } from './fixtures/e2e-db'
import { mockTauri } from './fixtures/tauri-mock'
import { test as readTest } from './fixtures/route-read-settlement'
import {
  WORKSPACE_RULES,
  WORKSPACE_SPLIT,
  WS,
  WS_ACCOUNT,
  WS_CATEGORY,
  cleanupWorkspace,
  expectWorkspaceTotals,
  filterControl,
  openMonthlyEstimate,
  showFilters,
  localDay,
  seedWorkspace,
  seedWorkspaceRelatedRecords,
  seedWorkspaceRules,
  transactionDetail,
  totalsCount,
  totalsTab,
  visibleRowIds,
  workspaceFigures,
  workspaceRowsFor,
} from './fixtures/transactions-workspace'

const TEST_PREFIX = 'QA E2E'
const MINUS = '\u2212'

async function clearTransactionTestData() {
  const accountSelector = `SELECT id FROM accounts WHERE name LIKE ?`
  const transactionSelector = `
    SELECT id
    FROM transactions
    WHERE description LIKE ? OR account_id IN (${accountSelector})
  `
  const params = [`${TEST_PREFIX}%`, `${TEST_PREFIX}%`]

  await executeE2eSql(
    `DELETE FROM transaction_splits WHERE transaction_id IN (${transactionSelector})`,
    params
  )
  await executeE2eSql(
    `UPDATE transactions SET reconciliation_id = NULL WHERE account_id IN (${accountSelector})`,
    [`${TEST_PREFIX}%`]
  )
  await executeE2eSql(
    `DELETE FROM account_reconciliations WHERE account_id IN (${accountSelector})`,
    [`${TEST_PREFIX}%`]
  )
  await executeE2eSql(
    `DELETE FROM transactions WHERE description LIKE ? OR account_id IN (${accountSelector})`,
    params
  )
  await executeE2eSql(
    `DELETE FROM account_balance_history WHERE account_id IN (${accountSelector})`,
    [`${TEST_PREFIX}%`]
  )
  await executeE2eSql('DELETE FROM accounts WHERE name LIKE ?', [`${TEST_PREFIX}%`])
}

function qaName(value: string) {
  return `${TEST_PREFIX} ${value}`
}

// Narrow screens read 25 rows by default; an explicit size makes every viewport read 50.
function searchFor(value: string) {
  return `/transactions?search=${encodeURIComponent(value)}&pageSize=50`
}

/** Opens the workspace and waits for the settled result of the current scope. */
async function openTransactions(page: Page, address = '/transactions') {
  await page.goto(address)
  await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
  // Published only once the current scope has settled: retained rows cannot satisfy it.
  await expect(page.locator('[data-totals-count]')).toBeVisible()
}

async function openTransactionEditor(detail: Locator, id: string) {
  const record = detail.locator(`[data-transaction-detail="${id}"]`)
  // The previous record can still be rendered after the row click changes the URL.
  await expect(record).toBeVisible()
  await record.getByRole('button', { name: 'Edit Transaction', exact: true }).click()
  return record.getByRole('region', { name: 'Edit Transaction', exact: true })
}

function param(page: Page, name: string) {
  return () => new URL(page.url()).searchParams.get(name)
}

async function openBankFileImport(page: Page) {
  const more = page.getByRole('button', { name: 'More actions', exact: true })
  await more.click()
  // The disclosure panel is a sibling of its trigger; the empty state has its own import button.
  await more.locator('..').getByRole('button', { name: 'Import a bank file', exact: true }).click()
  return page.getByRole('dialog', { name: 'Import Bank Statement', exact: true })
}

async function chooseImportAccount(page: Page, dialog: Locator, name: string) {
  await dialog.getByLabel('Import to Account', { exact: true }).click()
  await page.getByRole('option', { name, exact: true }).click()
}

test.describe('Transactions', () => {
  test.beforeEach(async ({ page }) => {
    await mockTauri(page)
    await clearTransactionTestData()
    await cleanupWorkspace()
  })

  test.afterEach(async () => {
    await clearTransactionTestData()
    await cleanupWorkspace()
  })

  test('shows one title, the All and Upcoming tabs, and New', async ({ page }) => {
    await openTransactions(page)

    await expect(page.locator('h1')).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible()
    const tabs = page.getByRole('tablist', { name: 'Transactions workspace' })
    await expect(tabs.getByRole('tab')).toHaveText(['All', 'Upcoming'])
    await expect(tabs.getByRole('tab', { name: 'All', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await expect(tabs.getByRole('tab', { name: 'Upcoming', exact: true })).toHaveAttribute(
      'aria-selected',
      'false'
    )
    const add = page.getByRole('button', { name: 'New transaction', exact: true })
    await expect(add).toBeVisible()
    await expect(add).toHaveText('New')
    await expect(page.getByRole('button', { name: 'More actions', exact: true })).toBeVisible()
    // The retired three-mode switch is gone.
    await expect(page.getByRole('tab', { name: 'Timeline' })).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Ledger' })).toHaveCount(0)
  })

  test('shows the true empty state with New and the bank-file import', async ({ page }) => {
    await openTransactions(page)

    await expectWorkspaceTotals(page, { count: 0, unclassified: 0, income: {}, spending: {} })
    const list = page.getByRole('region', { name: 'Transactions', exact: true })
    await expect(list.getByText('No transactions yet')).toBeVisible()
    await expect(
      list.getByText('Add your first transaction to start tracking your spending.')
    ).toBeVisible()
    await expect(list.getByRole('button', { name: 'Add Transaction' })).toBeVisible()
    await expect(list.getByRole('button', { name: 'Import a bank file' })).toBeVisible()
    await expect(page.locator('[data-transaction-item]')).toHaveCount(0)
    await expect(page.getByRole('navigation', { name: 'Transaction pages' })).toHaveCount(0)
    await expect(page.getByTestId('classification-pointer')).toHaveCount(0)
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(0)
  })

  test.describe('with the 125-record workspace', () => {
    test.beforeEach(async () => {
      await seedWorkspace()
    })

    test('More actions reaches the bank-file import, repeating rules and categories', async ({
      page,
    }) => {
      await openTransactions(page, searchFor(WS))
      const more = page.getByRole('button', { name: 'More actions', exact: true })
      await more.click()
      const menu = more.locator('..')
      for (const name of ['Import a bank file', 'Repeating rules', 'Categories']) {
        await expect(menu.getByRole('button', { name, exact: true })).toBeVisible()
      }

      await menu.getByRole('button', { name: 'Repeating rules', exact: true }).click()
      await expect(page).toHaveURL('/transactions?tab=upcoming#repeating')
      await expect(page.getByRole('tab', { name: 'Upcoming', exact: true })).toHaveAttribute(
        'aria-selected',
        'true'
      )
      await expect(page.getByRole('heading', { level: 2, name: 'Repeating' })).toBeFocused()

      await page.getByRole('tab', { name: 'All', exact: true }).click()
      await expect(page.locator('[data-totals-count]')).toBeVisible()
      await more.click()
      await menu.getByRole('button', { name: 'Categories', exact: true }).click()
      await expect(page).toHaveURL('/settings?section=categories')
      // Categories lives in Settings; the link lands on its section, focused for keyboard users.
      const categories = page.getByRole('region', { name: 'Categories', exact: true })
      await expect(categories).toBeFocused()
      await expect(categories.getByRole('list', { name: 'Expense', exact: true })).toBeVisible()
    })

    test('pages through 125 records with whole-scope totals and a changeable size and sort', async ({
      page,
    }) => {
      const ids = workspaceRowsFor().map((row) => row.id)
      await openTransactions(page, searchFor(WS))
      const whole = workspaceFigures()
      await expectWorkspaceTotals(page, whole)
      await expect.poll(() => visibleRowIds(page)).toEqual(ids.slice(0, 50))
      await expect(page.getByText('1–50 of 125 transactions')).toBeVisible()

      // Phones hide the numbered buttons and page from the list header; wider screens
      // have both.
      const narrow = (page.viewportSize()?.width ?? 0) < 640
      const pager = page.getByRole('navigation', {
        name: narrow ? 'Previous and next page' : 'Transaction pages',
      })
      if (!narrow) {
        await expect(pager.getByRole('button', { name: 'Page 1' })).toHaveAttribute(
          'aria-current',
          'page'
        )
      }
      await expect(pager.getByRole('button', { name: 'Previous page' })).toBeDisabled()

      await pager.getByRole('button', { name: 'Next page' }).click()
      await expect.poll(param(page, 'page')).toBe('2')
      await expect.poll(() => visibleRowIds(page)).toEqual(ids.slice(50, 100))
      await expect(page.getByText('51–100 of 125 transactions')).toBeVisible()
      // The totals describe the whole matching scope, never the page.
      await expectWorkspaceTotals(page, whole)

      if (narrow) await pager.getByRole('button', { name: 'Next page' }).click()
      else await pager.getByRole('button', { name: 'Page 3' }).click()
      await expect.poll(param(page, 'page')).toBe('3')
      await expect.poll(() => visibleRowIds(page)).toEqual(ids.slice(100))
      await expect(page.getByText('101–125 of 125 transactions')).toBeVisible()
      await expect(pager.getByRole('button', { name: 'Next page' })).toBeDisabled()

      await filterControl(page, 'Sort').selectOption('date:asc')
      await expect.poll(param(page, 'direction')).toBe('asc')
      await expect.poll(param(page, 'page')).toBeNull()
      await expect.poll(() => visibleRowIds(page)).toEqual([...ids].reverse().slice(0, 50))

      await filterControl(page, 'Rows').selectOption('100')
      await expect.poll(param(page, 'pageSize')).toBe('100')
      await expect.poll(() => visibleRowIds(page)).toEqual([...ids].reverse().slice(0, 100))
      await expect(page.getByText('1–100 of 125 transactions')).toBeVisible()
      await expectWorkspaceTotals(page, whole)
    })

    test('type, category, account, status and currency filters narrow rows and totals', async ({
      page,
    }) => {
      await openTransactions(page, searchFor(WS))
      await showFilters(page)
      await expect(page.getByRole('searchbox', { name: /^Search/ })).toHaveValue(WS)

      await filterControl(page, 'Type').selectOption('income')
      await expect.poll(param(page, 'type')).toBe('income')
      await expectWorkspaceTotals(page, workspaceFigures({ type: 'income' }))
      await expect
        .poll(() => visibleRowIds(page))
        .toEqual(
          workspaceRowsFor({ type: 'income' })
            .slice(0, 50)
            .map((row) => row.id)
        )

      await filterControl(page, 'Type').selectOption('all')
      await filterControl(page, 'Category').selectOption(WS_CATEGORY.expense.id)
      await expect.poll(param(page, 'category')).toBe(WS_CATEGORY.expense.id)
      // The split parent belongs to the category its parts use.
      await expectWorkspaceTotals(page, workspaceFigures({ categoryId: WS_CATEGORY.expense.id }))
      await expect(page.locator(`[data-transaction-item="${WORKSPACE_SPLIT.id}"]`)).toBeVisible()
      await filterControl(page, 'Category').selectOption('all')

      // A transfer matches both of its accounts.
      await filterControl(page, 'Account').selectOption(WS_ACCOUNT.savings.id)
      await expectWorkspaceTotals(page, workspaceFigures({ accountId: WS_ACCOUNT.savings.id }))
      await expect.poll(() => visibleRowIds(page)).toEqual(['qa-txw-transfer'])
      await filterControl(page, 'Account').selectOption(WS_ACCOUNT.euro.id)
      await expectWorkspaceTotals(page, workspaceFigures({ accountId: WS_ACCOUNT.euro.id }))
      await filterControl(page, 'Account').selectOption('all')

      await page.getByRole('button', { name: 'More filters' }).click()
      await filterControl(page, 'Status').selectOption('pending')
      await expect.poll(param(page, 'status')).toBe('pending')
      // Pending rows are listed but are not money yet.
      const pending = workspaceFigures({ status: 'pending' })
      await expectWorkspaceTotals(page, pending)
      await expect(totalsTab(page, 'Spending')).toContainText('Nothing recorded')
      await filterControl(page, 'Status').selectOption('all')

      await filterControl(page, 'Currency').selectOption('EUR')
      await expect.poll(param(page, 'currency')).toBe('EUR')
      await expectWorkspaceTotals(page, workspaceFigures({ currency: 'EUR' }))
      await expect.poll(() => visibleRowIds(page)).toHaveLength(3)

      // Collapsed, the hidden filter stays visible and removable as a chip.
      await page.getByRole('button', { name: 'More filters' }).click()
      await page.getByRole('button', { name: /^Remove filter: Currency/ }).click()
      await expect.poll(param(page, 'currency')).toBeNull()
      await expectWorkspaceTotals(page, workspaceFigures())

      await filterControl(page, 'Type').selectOption('expense')
      await page.getByRole('button', { name: 'Clear filters' }).click()
      await expect(page.getByRole('searchbox', { name: /^Search/ })).toHaveValue('')
      await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0)
      expect(
        [...new URL(page.url()).searchParams.keys()].filter((key) => key !== 'pageSize')
      ).toEqual([])
    })

    test('a filter with no match is distinct from the true empty state', async ({ page }) => {
      await openTransactions(page, searchFor(`${WS} nothing matches this`))

      await expectWorkspaceTotals(page, { count: 0, unclassified: 0, income: {}, spending: {} })
      await expect(page.getByText('No matching transactions')).toBeVisible()
      await expect(page.getByText('No transactions yet')).toHaveCount(0)
      await page.getByRole('button', { name: 'Clear filters' }).first().click()
      await expect(page.getByText('No matching transactions')).toHaveCount(0)
    })

    test('a classification pointer counts only posted money rows and filters to them', async ({
      page,
    }) => {
      await openTransactions(page, searchFor(WS))
      const { unclassified } = workspaceFigures()
      const pointer = page.getByTestId('classification-pointer')
      const narrow = (page.viewportSize()?.width ?? 0) < 640
      // One short line on phones, the full sentence from 640px; both are in the document.
      await expect(
        pointer.getByText(
          narrow
            ? `${unclassified} need classifying`
            : `${unclassified} transactions need classifying — ask the assistant.`,
          { exact: true }
        )
      ).toBeVisible()

      await pointer.getByRole('button', { name: 'Show them' }).click()
      await expect.poll(param(page, 'reviewReason')).toBe('unclassified')
      await expect(totalsCount(page)).toHaveText(`${unclassified} transactions`)

      await page.getByRole('button', { name: 'Show all' }).click()
      await expect.poll(param(page, 'reviewReason')).toBeNull()
      await expectWorkspaceTotals(page, workspaceFigures())
    })

    test('the period menu and typed date bounds commit only real, ordered dates', async ({
      page,
    }) => {
      await openTransactions(page, searchFor(WS))
      await showFilters(page)
      const period = filterControl(page, 'Period')
      for (const [value, label] of [
        ['all', 'All time'],
        ['this-month', 'This month'],
        ['three-months', '3 months'],
        ['six-months', '6 months'],
        ['this-year', 'This year'],
        ['custom', 'Custom range'],
      ]) {
        await expect(period.locator(`option[value="${value}"]`)).toHaveText(label)
      }

      await period.selectOption('three-months')
      const start = await page.evaluate(() => {
        const now = new Date()
        const date = new Date(now.getFullYear(), now.getMonth() - 2, 1)
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`
      })
      await expect.poll(param(page, 'dateFrom')).toBe(start)
      await expect.poll(param(page, 'datePreset')).toBe('three-months')
      // The owned rows are from 2025: nothing is that recent.
      await expect(page.getByText('No matching transactions')).toBeVisible()
      await period.selectOption('all')
      await expect.poll(param(page, 'dateFrom')).toBeNull()
      await expectWorkspaceTotals(page, workspaceFigures())

      await period.selectOption('custom')
      const from = page.getByLabel('From', { exact: true })
      const to = page.getByLabel('To', { exact: true })

      await from.fill('2025-02-30')
      await expect(page.getByText('Enter a real date as YYYY-MM-DD.')).toBeVisible()
      expect(param(page, 'dateFrom')()).toBeNull()

      await from.fill('2025-02-01')
      await expect.poll(param(page, 'dateFrom')).toBe('2025-02-01')
      await expect(page.getByText('Enter a real date as YYYY-MM-DD.')).toHaveCount(0)
      // An open end is allowed.
      await expectWorkspaceTotals(page, workspaceFigures({ from: '2025-02-01' }))

      await to.fill('2025-01-15')
      await expect(page.getByText('The end date is before the start date.')).toBeVisible()
      expect(param(page, 'dateTo')()).toBeNull()

      await to.fill('2025-02-10')
      await expect.poll(param(page, 'dateTo')).toBe('2025-02-10')
      await expect(page.getByText('The end date is before the start date.')).toHaveCount(0)
      const bounded = workspaceFigures({ from: '2025-02-01', to: '2025-02-10' })
      expect(bounded.count).toBe(10)
      await expectWorkspaceTotals(page, bounded)
      await expect
        .poll(() => visibleRowIds(page))
        .toEqual(workspaceRowsFor({ from: '2025-02-01', to: '2025-02-10' }).map((row) => row.id))
    })

    test('the tabs keep the scope, follow Back and Forward, and move with arrow keys', async ({
      page,
    }) => {
      await openTransactions(page, `${searchFor(WS)}&type=expense`)
      const all = page.getByRole('tab', { name: 'All', exact: true })
      const upcoming = page.getByRole('tab', { name: 'Upcoming', exact: true })

      await upcoming.click()
      await expect.poll(param(page, 'tab')).toBe('upcoming')
      await expect(upcoming).toHaveAttribute('aria-selected', 'true')
      await expect(page.locator('#transactions-upcoming-panel')).toBeVisible()
      await expect(page.locator('#transactions-all-panel')).toHaveCount(0)
      expect(param(page, 'search')()).toBe(WS)

      await all.click()
      await expect.poll(param(page, 'tab')).toBeNull()
      await expect(page.getByRole('searchbox', { name: /^Search/ })).toHaveValue(WS)
      await expectWorkspaceTotals(page, workspaceFigures({ type: 'expense' }))

      await page.goBack()
      await expect(upcoming).toHaveAttribute('aria-selected', 'true')
      await page.goForward()
      await expect(all).toHaveAttribute('aria-selected', 'true')
      await expectWorkspaceTotals(page, workspaceFigures({ type: 'expense' }))

      await all.focus()
      await all.press('ArrowRight')
      await expect(upcoming).toBeFocused()
      await expect(upcoming).toHaveAttribute('aria-selected', 'true')
      await upcoming.press('ArrowLeft')
      await expect(all).toBeFocused()
      await expect(all).toHaveAttribute('aria-selected', 'true')
    })

    test('a selected record is addressable, shows its parts and destination, and returns focus', async ({
      page,
    }) => {
      await openTransactions(page, searchFor(WS))
      const splitRow = page.locator(`[data-transaction-row="${WORKSPACE_SPLIT.id}"]`)
      await splitRow.click()
      await expect.poll(param(page, 'selected')).toBe(WORKSPACE_SPLIT.id)

      const detail = transactionDetail(page)
      await expect(detail.getByRole('heading', { name: `${WS} Split` })).toBeVisible()
      await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
      // Parts are listed largest first.
      await expect(detail.locator('[data-transaction-split-parts] li')).toHaveText([
        `${WS} Expense$47.77`,
        `${WS} Expense$30.00`,
      ])
      await expect(detail.getByText(WORKSPACE_SPLIT.id, { exact: true })).toBeVisible()
      await expect(detail).toContainText(
        'This split transaction must be reviewed through its dedicated split path.'
      )
      await expect(detail.getByRole('region', { name: 'Quick corrections' })).toHaveCount(0)

      await page.keyboard.press('Escape')
      await expect(detail).toHaveCount(0)
      await expect.poll(param(page, 'selected')).toBeNull()
      await expect(splitRow).toBeFocused()

      await page.locator('[data-transaction-row="qa-txw-transfer"]').click()
      await expect.poll(param(page, 'selected')).toBe('qa-txw-transfer')
      await expect(detail.locator('[data-transaction-detail="qa-txw-transfer"]')).toBeVisible()
      await expect(detail).toContainText(`${WS_ACCOUNT.checking.name} → ${WS_ACCOUNT.savings.name}`)
      await expect(detail).toContainText('Transfers require their dedicated edit workflow.')
      await expect(detail.getByRole('region', { name: 'Quick corrections' })).toHaveCount(0)

      await page.reload()
      await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
      await expect(page.locator('[data-transaction-detail="qa-txw-transfer"]')).toBeVisible()
      await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
    })
  })

  readTest('creates, edits and deletes with exact balances', async ({ page, routeReads }) => {
    const accountId = 'qa-e2e-crud-account'
    await executeE2eSql(
      'INSERT INTO accounts (id, name, type, currency, balance) VALUES (?, ?, ?, ?, ?)',
      [accountId, qaName('Checking'), 'checking', 'USD', 10000]
    )
    const balance = async () =>
      (
        await queryE2eSql<{ balance: number }>('SELECT balance FROM accounts WHERE id = ?', [
          accountId,
        ])
      )[0]?.balance
    const stored = (description: string) =>
      queryE2eSql<{ id: string; amount: number; currency: string; account_id: string }>(
        'SELECT id, amount, currency, account_id FROM transactions WHERE description = ?',
        [description]
      )

    await openTransactions(page)
    await page.getByRole('button', { name: 'New transaction', exact: true }).click()
    const addDialog = page.getByRole('dialog', { name: 'Add Transaction', exact: true })
    await addDialog.getByLabel('Amount', { exact: true }).fill('12.34')
    await addDialog.getByLabel('Description', { exact: true }).fill(qaName('Lunch'))
    await addDialog.getByLabel('Account', { exact: true }).click()
    await page.getByRole('option', { name: qaName('Checking'), exact: true }).click()
    await addDialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(addDialog).toHaveCount(0)

    const created = await stored(qaName('Lunch'))
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ amount: 1234, currency: 'USD', account_id: accountId })
    const id = created[0]!.id
    const row = page.locator(`[data-transaction-item="${id}"]`)
    await expect(row).toContainText(`${MINUS}$12.34`)
    await expect.poll(balance).toBe(8766)

    await page.locator(`[data-transaction-row="${id}"]`).click()
    const detail = transactionDetail(page)
    await expect(detail.getByRole('heading', { name: qaName('Lunch') })).toBeVisible()
    await expect(detail).toContainText(`${MINUS}$12.34`)
    await expect(detail.getByText(id, { exact: true })).toBeVisible()

    const editor = await openTransactionEditor(detail, id)
    await expect(editor.getByLabel('Description', { exact: true })).toHaveValue(qaName('Lunch'))
    await editor.getByLabel('Description', { exact: true }).fill(qaName('Lunch Edited'))
    await editor.getByLabel('Amount', { exact: true }).fill('45.67')
    await editor.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editor).toHaveCount(0)

    await expect(detail.getByRole('heading', { name: qaName('Lunch Edited') })).toBeVisible()
    await expect(detail).toContainText(`${MINUS}$45.67`)
    expect(await stored(qaName('Lunch Edited'))).toEqual([
      { id, amount: 4567, currency: 'USD', account_id: accountId },
    ])
    await expect.poll(balance).toBe(5433)
    await expect(row).toContainText(`${MINUS}$45.67`)
    await expect(
      detail.getByText('No other transactions with this description in this account.', {
        exact: true,
      })
    ).toBeVisible()
    await routeReads.wait()

    await page.reload()
    await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
    await expect.poll(param(page, 'selected')).toBe(id)
    await expect(detail.getByRole('heading', { name: qaName('Lunch Edited') })).toBeVisible()
    await expect(page.locator(`[data-transaction-item="${id}"]`)).toContainText(`${MINUS}$45.67`)

    const record = detail.locator(`[data-transaction-detail="${id}"]`)
    await expect(record).toBeVisible()
    await record.getByRole('button', { name: 'Delete Transaction', exact: true }).click()
    const confirm = page.getByRole('dialog', { name: 'Delete Transaction', exact: true })
    await expect(confirm).toContainText(
      'Delete this transaction? Its recorded balance effect will be reversed. You can undo the deletion with the assistant.'
    )
    await confirm.getByRole('button', { name: 'Delete Transaction', exact: true }).click()
    await expect(confirm).toHaveCount(0)

    await expect(page.getByText('No transactions yet')).toBeVisible()
    await expect(page.locator('[data-transaction-item]')).toHaveCount(0)
    await expect.poll(param(page, 'selected')).toBeNull()
    expect(await stored(qaName('Lunch Edited'))).toEqual([])
    await expect.poll(balance).toBe(10000)
    await routeReads.wait()
  })

  readTest.describe('in-place transaction detail', () => {
    readTest.beforeEach(async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await seedWorkspace()
    })

    const euroScope = `${searchFor(WS)}&account=${WS_ACCOUNT.euro.id}`
    const euroAccount = { accountId: WS_ACCOUNT.euro.id }
    const [income, expense] = workspaceRowsFor(euroAccount)
    const row = (page: Page, id: string) => page.locator(`[data-transaction-row="${id}"]`)

    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 3440, height: 1440 },
    ]) {
      readTest(
        `the dock fills the page and pins actions at ${viewport.width}×${viewport.height}`,
        async ({ page, routeReads }) => {
          await page.setViewportSize(viewport)
          const { id, description } = await seedWorkspaceRelatedRecords()
          await openTransactions(page, `${searchFor(description)}&selected=${id}`)
          await expect(totalsCount(page)).toHaveText('23 transactions')

          const dock = transactionDetail(page)
          const heading = dock.getByRole('heading', { name: description, exact: true })
          const body = dock.locator('[data-detail-body]')
          const actions = dock.locator('[data-detail-actions]')
          const related = body.getByRole('region', { name: 'Same description in this account' })
          const shown = related.getByText('20 shown', { exact: true })
          await expect(heading).toBeVisible()
          await expect(related.getByRole('listitem')).toHaveCount(20)
          await expect(shown).toBeVisible()
          await expect(related.locator('[data-related-total="USD"]')).toHaveText(
            `${MINUS}$25.00 USD`
          )

          const filters = page.getByRole('search', { name: 'Transaction filters' })
          const list = page.getByRole('region', { name: 'Transactions', exact: true })
          const [dockBox, filterBox, listBox, footerBox, headingBox, padding] = await Promise.all([
            dock.boundingBox(),
            filters.boundingBox(),
            list.boundingBox(),
            actions.boundingBox(),
            heading.boundingBox(),
            page
              .locator('.page-content')
              .locator('..')
              .evaluate((shell) => Number.parseFloat(getComputedStyle(shell).paddingBottom)),
          ])
          const listBottom = listBox!.y + listBox!.height
          const dockBottom = dockBox!.y + dockBox!.height
          // The pane starts level with the filters and runs to the window's right and bottom
          // edges; the list ends at the shell's bottom padding.
          expect(Math.abs(dockBox!.y - filterBox!.y)).toBeLessThanOrEqual(1)
          expect(Math.abs(dockBottom - viewport.height)).toBeLessThanOrEqual(1)
          expect(Math.abs(dockBox!.x + dockBox!.width - viewport.width)).toBeLessThanOrEqual(1)
          expect(viewport.height - listBottom).toBeGreaterThanOrEqual(0)
          expect(viewport.height - listBottom).toBeLessThanOrEqual(padding + 1)
          expect(Math.abs(dockBottom - (footerBox!.y + footerBox!.height))).toBeLessThanOrEqual(1)
          await expect(actions).toBeInViewport({ ratio: 1 })
          await expect(shown).not.toBeInViewport()

          await body.hover()
          await page.mouse.wheel(0, 1600)
          await expect.poll(() => body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0)
          await expect(shown).toBeInViewport({ ratio: 1 })
          await expect(actions).toBeInViewport({ ratio: 1 })
          expect(Math.abs((await actions.boundingBox())!.y - footerBox!.y)).toBeLessThanOrEqual(1)
          expect(Math.abs((await heading.boundingBox())!.y - headingBox!.y)).toBeLessThanOrEqual(1)
          await routeReads.wait()
        }
      )
    }

    readTest(
      'dock Save updates the list and Cancel keeps saved values',
      async ({ page, routeReads }) => {
        await page.setViewportSize({ width: 1920, height: 1080 })
        await openTransactions(page, euroScope)
        await expectWorkspaceTotals(page, workspaceFigures(euroAccount))
        await row(page, expense.id).click()
        const dock = transactionDetail(page)
        const editor = await openTransactionEditor(dock, expense.id)
        const description = editor.getByLabel('Description', { exact: true })
        const amount = editor.getByLabel('Amount', { exact: true })
        const savedDescription = `${expense.description} edited`
        const expenseItem = page.locator(`[data-transaction-item="${expense.id}"]`)
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await expect(description).toHaveValue(expense.description)
        await description.fill(savedDescription)
        await amount.fill('31.25')
        const save = editor.getByRole('button', { name: 'Save', exact: true })
        await expect(save).toBeInViewport({ ratio: 1 })
        await save.click()
        await expect(editor).toHaveCount(0)
        await expect(
          dock.getByRole('heading', { name: savedDescription, exact: true })
        ).toBeVisible()
        await expect(row(page, expense.id)).toHaveText(savedDescription)
        await expect(expenseItem).toContainText(`${MINUS}€31.25`)
        const updatedTotals = {
          count: 3,
          unclassified: 3,
          income: { EUR: 4000 },
          spending: { EUR: 5124 },
        }
        await expectWorkspaceTotals(page, updatedTotals)

        await openTransactionEditor(dock, expense.id)
        await description.fill(`${WS} Cancelled draft`)
        await amount.fill('99.99')
        await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
        await expect(editor).toHaveCount(0)
        await expect(
          dock.getByRole('heading', { name: savedDescription, exact: true })
        ).toBeVisible()
        await expect(row(page, expense.id)).toHaveText(savedDescription)
        await expect(expenseItem).toContainText(`${MINUS}€31.25`)
        await expectWorkspaceTotals(page, updatedTotals)
        await routeReads.wait()
        expect(
          await queryE2eSql('SELECT description, amount FROM transactions WHERE id = ?', [
            expense.id,
          ])
        ).toEqual([{ description: savedDescription, amount: 3125 }])
      }
    )

    readTest('switching rows honors both discard answers', async ({ page, routeReads }) => {
      await page.setViewportSize({ width: 1920, height: 1080 })
      await openTransactions(page, euroScope)
      await row(page, expense.id).click()
      const dock = transactionDetail(page)
      const editor = await openTransactionEditor(dock, expense.id)
      const description = editor.getByLabel('Description', { exact: true })
      const draft = `${WS} Unsaved draft`
      await description.fill(draft)

      const confirm = page.getByRole('dialog', { name: 'Discard changes?', exact: true })
      await row(page, income.id).click()
      await expect(confirm).toBeVisible()
      await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(confirm).toHaveCount(0)
      await expect(description).toHaveValue(draft)
      expect(param(page, 'selected')()).toBe(expense.id)

      await row(page, income.id).click()
      await expect(confirm).toBeVisible()
      await confirm.getByRole('button', { name: 'Discard', exact: true }).click()
      await expect(
        dock.getByRole('heading', { name: income.description, exact: true })
      ).toBeVisible()
      await expect(editor).toHaveCount(0)
      expect(param(page, 'selected')()).toBe(income.id)

      await row(page, expense.id).click()
      const reopened = await openTransactionEditor(dock, expense.id)
      await expect(reopened.getByLabel('Description', { exact: true })).toHaveValue(
        expense.description
      )
      await expect(row(page, expense.id)).toHaveText(expense.description)
      await expectWorkspaceTotals(page, workspaceFigures(euroAccount))
      await routeReads.wait()
    })

    readTest('Back preserves or discards a dirty dock edit', async ({ page, routeReads }) => {
      await page.setViewportSize({ width: 1920, height: 1080 })
      await openTransactions(page, `${euroScope}&selected=${income.id}`)
      const dock = transactionDetail(page)
      const priorHeading = dock.getByRole('heading', { name: income.description, exact: true })
      await expect(priorHeading).toBeVisible()
      const priorUrl = page.url()

      await row(page, expense.id).click()
      const editor = await openTransactionEditor(dock, expense.id)
      const description = editor.getByLabel('Description', { exact: true })
      const amount = editor.getByLabel('Amount', { exact: true })
      await expect(description).toHaveValue(expense.description)
      const editUrl = page.url()
      const draft = `${WS} Back draft`
      await description.fill(draft)
      await amount.fill('99.99')

      const confirm = page.getByRole('dialog', { name: 'Discard changes?', exact: true })
      await page.goBack()
      await expect(confirm).toBeVisible()
      await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(confirm).toHaveCount(0)
      await expect(page).toHaveURL(editUrl)
      await expect(description).toHaveValue(draft)
      await expect(amount).toHaveValue('99.99')

      await page.goBack()
      await expect(confirm).toBeVisible()
      await confirm.getByRole('button', { name: 'Discard', exact: true }).click()
      await expect(page).toHaveURL(priorUrl)
      await expect(priorHeading).toBeVisible()
      await expect(editor).toHaveCount(0)
      await expect(row(page, expense.id)).toHaveText(expense.description)
      await expectWorkspaceTotals(page, workspaceFigures(euroAccount))
      await routeReads.wait()
      expect(
        await queryE2eSql('SELECT description, amount FROM transactions WHERE id = ?', [expense.id])
      ).toEqual([{ description: expense.description, amount: expense.amount }])
    })

    readTest('a sidebar link asks before discarding a dirty edit', async ({ page, routeReads }) => {
      await page.setViewportSize({ width: 1920, height: 1080 })
      await openTransactions(page, euroScope)
      await row(page, expense.id).click()
      const editor = await openTransactionEditor(transactionDetail(page), expense.id)
      const description = editor.getByLabel('Description', { exact: true })
      await expect(description).toHaveValue(expense.description)
      const editUrl = page.url()
      const draft = `${WS} Sidebar draft`
      await description.fill(draft)

      const accounts = page
        .getByRole('complementary', { name: 'Primary navigation', exact: true })
        .getByRole('link', { name: 'Accounts', exact: true })
      const confirm = page.getByRole('dialog', { name: 'Discard changes?', exact: true })
      await accounts.click()
      await expect(confirm).toBeVisible()
      await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(confirm).toHaveCount(0)
      await expect(page).toHaveURL(editUrl)
      await expect(description).toHaveValue(draft)

      await accounts.click()
      await expect(confirm).toBeVisible()
      await confirm.getByRole('button', { name: 'Discard', exact: true }).click()
      await expect(page).toHaveURL('/accounts')
      await expect(
        page.getByRole('main').getByRole('link', { name: WS_ACCOUNT.checking.name, exact: true })
      ).toBeVisible()
      await routeReads.wait()
    })

    for (const viewport of [
      { width: 1366, height: 800 },
      { width: 320, height: 700 },
    ]) {
      readTest(
        `the Sheet keeps Save reachable at ${viewport.width}×${viewport.height}`,
        async ({ page, routeReads }) => {
          await page.setViewportSize(viewport)
          await openTransactions(page, euroScope)
          await row(page, expense.id).click()
          const sheet = transactionDetail(page)
          const editor = await openTransactionEditor(sheet, expense.id)
          const save = editor.getByRole('button', { name: 'Save', exact: true })
          const description = editor.getByLabel('Description', { exact: true })
          const savedDescription = `${expense.description} edited`
          await expect(page.getByRole('dialog')).toHaveCount(1)
          await expect(description).toHaveValue(expense.description)
          await expect(save).toBeInViewport({ ratio: 1 })
          await description.fill(savedDescription)
          await expect(save).toBeInViewport({ ratio: 1 })
          await save.click()
          await expect(editor).toHaveCount(0)
          await expect(
            sheet.getByRole('heading', { name: savedDescription, exact: true })
          ).toBeVisible()

          await sheet.getByRole('button', { name: 'Close', exact: true }).click()
          await expect(sheet).toHaveCount(0)
          await expect(row(page, expense.id)).toHaveText(savedDescription)
          await expectWorkspaceTotals(page, workspaceFigures(euroAccount))
          await routeReads.wait()
        }
      )
    }
  })

  for (const closeDuringRefresh of [false, true]) {
    test(`committed imports stay successful through a failed refresh (closed=${closeDuringRefresh})`, async ({
      page,
    }) => {
      await executeE2eSql(
        'INSERT INTO accounts (id, name, type, currency, balance) VALUES (?, ?, ?, ?, ?)',
        ['qa-refresh-account', qaName('Refresh Checking'), 'checking', 'USD', 10000]
      )
      await openTransactions(page)
      const dialog = await openBankFileImport(page)
      await chooseImportAccount(page, dialog, qaName('Refresh Checking'))
      const date = new Date().toISOString().slice(0, 10).replaceAll('-', '')
      await dialog.locator('input[type="file"]').setInputFiles({
        name: 'refresh.ofx',
        mimeType: 'application/x-ofx',
        buffer: Buffer.from(`<OFX><STMTRS><CURDEF>USD
<STMTTRN><DTPOSTED>${date}<TRNAMT>-10.00<FITID>refresh-row<NAME>${qaName('Refresh Import')}</STMTTRN>
</STMTRS></OFX>`),
      })
      await dialog.getByRole('button', { name: 'Preview', exact: true }).click()
      await expect(
        dialog.getByRole('button', { name: 'Import Transactions', exact: true })
      ).toBeEnabled()
      await page.evaluate(() => {
        window.addEventListener('shikin:transaction-page-invalidate', (event) => {
          if ((event as CustomEvent).detail === 'import') {
            document.documentElement.dataset.importCommitted = 'true'
          }
        })
      })
      let release!: () => void
      const heldRead = new Promise<void>((resolve) => {
        release = resolve
      })
      let readStarted = false
      let committedBeforeRead = false
      await page.route('**/api/db/query', async (route) => {
        const body = route.request().postDataJSON() as { sql?: string }
        if (!readStarted && body.sql?.includes('ORDER BY t.date DESC, t.created_at DESC')) {
          committedBeforeRead = await page.evaluate(
            () => document.documentElement.dataset.importCommitted === 'true'
          )
          readStarted = true
          await heldRead
          await route.fulfill({ status: 500, json: { error: 'Presentation read unavailable' } })
        } else await route.continue()
      })
      try {
        await dialog.getByRole('button', { name: 'Import Transactions', exact: true }).click()
        await expect.poll(() => readStarted).toBe(true)
        // The event is immediate; the serialized database queue can still delay page reads.
        expect(committedBeforeRead).toBe(true)
        if (closeDuringRefresh)
          await dialog.getByRole('button', { name: 'Close', exact: true }).click()
      } finally {
        release()
      }
      await expect(
        page.getByText(
          'The import was saved, but some views could not be refreshed. Reload the view; do not import the file again.',
          { exact: true }
        )
      ).toBeVisible()
      await expect(dialog).not.toBeVisible()
      await expect(page.getByText('Import failed', { exact: true })).not.toBeVisible()
      // The row's pencil shows from md; below it the row itself opens the detail.
      const imported = qaName('Refresh Import')
      await expect(
        (page.viewportSize()?.width ?? 0) < 768
          ? page.locator('[data-transaction-row]').filter({ hasText: imported })
          : page.locator(`[aria-label="Edit ${imported}"]`)
      ).toBeVisible()
      expect(
        await queryE2eSql('SELECT amount FROM transactions WHERE account_id = ?', [
          'qa-refresh-account',
        ])
      ).toEqual([{ amount: 1000 }])
      expect(
        await queryE2eSql('SELECT balance FROM accounts WHERE id = ?', ['qa-refresh-account'])
      ).toEqual([{ balance: 9000 }])
      await page.unrouteAll({ behavior: 'wait' })
    })
  }

  test('the bank-file dialog offers OFX, QFX and QIF only', async ({ page }) => {
    await executeE2eSql(
      'INSERT INTO accounts (id, name, type, currency, balance) VALUES (?, ?, ?, ?, ?)',
      ['qa-e2e-format-usd', qaName('Format USD'), 'checking', 'USD', 100000]
    )
    await openTransactions(page)
    const dialog = await openBankFileImport(page)
    await expect(dialog.getByText('Supported: .ofx, .qfx, .qif')).toBeVisible()
    const input = dialog.locator('input[type="file"]')
    await expect(input).toHaveAttribute('accept', '.ofx,.qfx,.qif')

    await chooseImportAccount(page, dialog, qaName('Format USD'))
    await input.setInputFiles({
      name: 'statement.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Date,Amount,Description\n2025-01-15,-12.34,Coffee\n'),
    })
    await expect(
      dialog.getByText('Unsupported file format: .csv. Supported formats: .ofx, .qfx, .qif')
    ).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Preview', exact: true })).toBeDisabled()
  })

  const statements = [
    {
      format: 'OFX',
      file: 'statement.ofx',
      currency: 'EUR',
      symbol: '€',
      body: (name: string) => `<OFX><STMTRS><CURDEF>EUR
<STMTTRN><DTPOSTED>20250115<TRNAMT>-12.34<FITID>${name}-1<NAME>${name} Coffee</STMTTRN>
<STMTTRN><DTPOSTED>20250116<TRNAMT>50.00<FITID>${name}-2<NAME>${name} Salary</STMTTRN>
</STMTRS></OFX>`,
    },
    {
      format: 'QFX',
      file: 'statement.qfx',
      currency: 'USD',
      symbol: '$',
      body: (name: string) => `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX><STMTRS><CURDEF>USD
<STMTTRN><DTPOSTED>20250115<TRNAMT>-12.34<FITID>${name}-1<NAME>${name} Coffee</STMTTRN>
<STMTTRN><DTPOSTED>20250116<TRNAMT>50.00<FITID>${name}-2<NAME>${name} Salary</STMTTRN>
</STMTRS></OFX>`,
    },
    {
      // QIF carries no currency: the chosen account decides it, and the dialog says so.
      format: 'QIF',
      file: 'statement.qif',
      currency: 'EUR',
      symbol: '€',
      body: (name: string) => `!Type:Bank
D01/15/2025
T-12.34
P${name} Coffee
^
D01/16/2025
T50.00
P${name} Salary
^
`,
    },
  ]
  for (const statement of statements) {
    test(`${statement.format} import previews, then commits in the account currency`, async ({
      page,
    }) => {
      const accountId = `qa-e2e-format-${statement.format.toLowerCase()}`
      const accountName = qaName(`${statement.format} ${statement.currency} Account`)
      const description = qaName(statement.format)
      await executeE2eSql(
        'INSERT INTO accounts (id, name, type, currency, balance) VALUES (?, ?, ?, ?, ?)',
        [accountId, accountName, 'checking', statement.currency, 100000]
      )
      await openTransactions(page)
      const dialog = await openBankFileImport(page)
      await chooseImportAccount(page, dialog, accountName)
      await dialog.locator('input[type="file"]').setInputFiles({
        name: statement.file,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(statement.body(description)),
      })
      await expect(dialog.getByText('2 transactions found')).toBeVisible()
      await dialog.getByRole('button', { name: 'Preview', exact: true }).click()

      await expect(dialog.getByText('2 will be imported')).toBeVisible()
      // Net +50.00 − 12.34, in the account's own currency rather than an assumed dollar.
      await expect(
        dialog.getByText(`Account balance impact: ${statement.symbol}37.66`)
      ).toBeVisible()
      if (statement.format === 'QIF') {
        await expect(dialog.getByText('Source limitations')).toBeVisible()
      }
      await dialog.getByRole('button', { name: 'Import Transactions', exact: true }).click()
      await expect(dialog).toHaveCount(0)

      await expect(page.getByText('Imported 2 transactions')).toBeVisible()
      await expect(
        page.locator('[data-transaction-item]').filter({ hasText: `${description} Coffee` })
      ).toContainText(`${MINUS}${statement.symbol}12.34`)
      await expect(
        page.locator('[data-transaction-item]').filter({ hasText: `${description} Salary` })
      ).toContainText(`+${statement.symbol}50.00`)
      expect(
        await queryE2eSql(
          'SELECT type, amount, currency, date FROM transactions WHERE account_id = ? ORDER BY amount',
          [accountId]
        )
      ).toEqual([
        { type: 'expense', amount: 1234, currency: statement.currency, date: '2025-01-15' },
        { type: 'income', amount: 5000, currency: statement.currency, date: '2025-01-16' },
      ])
      expect(await queryE2eSql('SELECT balance FROM accounts WHERE id = ?', [accountId])).toEqual([
        { balance: 103766 },
      ])
    })
  }

  test('the detail lists other records with the same description in this account', async ({
    page,
  }) => {
    const now = '2026-03-01T12:00:00.000Z'
    for (const [id, name] of [
      ['qa-e2e-rel-a', qaName('Related A')],
      ['qa-e2e-rel-b', qaName('Related B')],
    ]) {
      await executeE2eSql(
        `INSERT INTO accounts (id, name, type, currency, balance, is_archived, is_primary, account_mode, created_at, updated_at)
         VALUES (?, ?, 'checking', 'USD', 100000, 0, 0, 'transactional', ?, ?)`,
        [id, name, now, now]
      )
    }
    const coffee = qaName('Coffee')
    // Three in account A (the related ones), one in account B (never related), one other in A.
    for (const [id, account, description, date, amount] of [
      ['qa-e2e-rel-a1', 'qa-e2e-rel-a', coffee, '2025-03-01', 450],
      ['qa-e2e-rel-a2', 'qa-e2e-rel-a', coffee, '2025-03-02', 460],
      ['qa-e2e-rel-a3', 'qa-e2e-rel-a', coffee, '2025-03-03', 470],
      ['qa-e2e-rel-b1', 'qa-e2e-rel-b', coffee, '2025-03-04', 999],
      ['qa-e2e-rel-a4', 'qa-e2e-rel-a', qaName('Tea'), '2025-03-05', 300],
    ] as const) {
      await executeE2eSql(
        `INSERT INTO transactions (
          id, account_id, category_id, type, amount, currency, description, notes, status, source,
          date, tags, is_recurring, is_archived, ledger_treatment, reporting_treatment,
          transaction_kind, created_at, updated_at
        ) VALUES (?, ?, NULL, 'expense', ?, 'USD', ?, NULL, 'posted', 'manual',
          ?, '[]', 0, 0, 'normal', 'normal', 'standard', ?, ?)`,
        [id, account, amount, description, date, now, now]
      )
    }

    await openTransactions(page, `${searchFor(coffee)}&selected=qa-e2e-rel-a3`)
    const detail = transactionDetail(page)
    await expect(detail.getByRole('heading', { name: coffee })).toBeVisible()
    const initial = detail.locator('[data-transaction-detail="qa-e2e-rel-a3"]')
    await expect(initial).toBeVisible()
    const related = initial.getByRole('region', { name: 'Same description in this account' })
    // Newest first, never the record itself and never another account's.
    await expect
      .poll(() =>
        related
          .locator('[data-related-transaction]')
          .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-related-transaction')))
      )
      .toEqual(['qa-e2e-rel-a2', 'qa-e2e-rel-a1'])
    await expect(related.locator('[data-related-transaction="qa-e2e-rel-a2"]')).toContainText(
      `${MINUS}$4.60`
    )

    await related.locator('[data-related-transaction="qa-e2e-rel-a2"]').click()
    await expect.poll(param(page, 'selected')).toBe('qa-e2e-rel-a2')
    const selected = detail.locator('[data-transaction-detail="qa-e2e-rel-a2"]')
    await expect(selected).toBeVisible()
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
    await expect(selected.locator('[data-related-transaction="qa-e2e-rel-a3"]')).toBeVisible()
    await expect(selected.locator('[data-related-transaction="qa-e2e-rel-a2"]')).toHaveCount(0)

    await selected.getByRole('button', { name: 'Show all', exact: true }).click()
    await expect.poll(param(page, 'account')).toBe('qa-e2e-rel-a')
    await expect.poll(param(page, 'search')).toBe(coffee)
    await expect.poll(param(page, 'selected')).toBeNull()
    await expect(totalsCount(page)).toHaveText('3 transactions')
    await expect
      .poll(() => visibleRowIds(page))
      .toEqual(['qa-e2e-rel-a3', 'qa-e2e-rel-a2', 'qa-e2e-rel-a1'])
  })

  test.describe('Upcoming', () => {
    test.beforeEach(async () => {
      await seedWorkspace()
      await seedWorkspaceRules()
    })

    async function openUpcoming(page: Page) {
      await page.goto('/transactions?tab=upcoming')
      await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
      // The counts exist only after the schedule read settled.
      await expect(page.locator('#transactions-upcoming-panel dl')).toBeVisible()
    }

    test('lists the next 30 days with counts and pages, beside the repeating rules', async ({
      page,
    }) => {
      await openUpcoming(page)
      const panel = page.locator('#transactions-upcoming-panel')
      await expect(panel.getByRole('heading', { level: 2, name: 'Due schedule' })).toBeVisible()
      // Five weekly rules, first due tomorrow through five days out: 21 items in 30 days.
      const counts = panel.getByLabel('Unsettled items by due date')
      await expect(counts.locator('dd:first-of-type')).toHaveText(['0', '5', '16'])
      // Each counter lists its own per-currency total: 5 and 16 weekly $100.00 expenses.
      await expect(counts).toContainText('−$500.00')
      await expect(counts).toContainText('−$1,600.00')
      const items = panel.getByRole('list', { name: 'Due in the next 30 days' }).locator('li')
      await expect(items).toHaveCount(10)
      await expect(panel.getByText('10 of 21')).toBeVisible()
      await panel.getByRole('button', { name: 'Show 10 more' }).click()
      await expect(items).toHaveCount(20)
      await expect(panel.getByText('20 of 21')).toBeVisible()

      await expect(panel.getByText('5 active · 0 paused')).toBeVisible()
      await expect(
        panel.getByRole('list', { name: 'Repeating rules' }).locator('> li')
      ).toHaveCount(5)
    })

    test('edits, pauses and resumes a repeating rule from the tab, and estimates monthly cost', async ({
      page,
    }) => {
      await openUpcoming(page)
      const panel = page.locator('#transactions-upcoming-panel')
      const rule = WORKSPACE_RULES[1]!
      const stored = () =>
        queryE2eSql<{ description: string; amount: number; active: number }>(
          'SELECT description, amount, active FROM recurring_rules WHERE id = ?',
          [rule.id]
        )

      await openMonthlyEstimate(page, panel)
      // 5 × $100.00 weekly = 5 × (10000 × 869 / 200) centavos a month.
      await expect(panel.getByText('≈ $2,172.50 a month')).toBeVisible()
      await expect(panel.getByText(/^From 5 active repeating expenses/)).toBeVisible()

      await panel.getByRole('button', { name: `Edit ${rule.name}` }).click()
      const dialog = page.getByRole('dialog', { name: 'Edit Rule', exact: true })
      await expect(dialog.getByLabel('Description', { exact: true })).toHaveValue(rule.name)
      await dialog.getByLabel('Description', { exact: true }).fill(`${rule.name} Edited`)
      await dialog.getByLabel('Amount', { exact: true }).fill('120')
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog).toHaveCount(0)

      expect(await stored()).toEqual([
        { description: `${rule.name} Edited`, amount: 12000, active: 1 },
      ])
      await expect(panel.getByRole('button', { name: `Edit ${rule.name} Edited` })).toBeVisible()
      // The schedule is recomputed from the edited rule.
      await expect(
        panel
          .getByRole('list', { name: 'Due in the next 30 days' })
          .locator('li')
          .filter({ hasText: `${rule.name} Edited` })
          .first()
      ).toBeVisible()
      // 4 × 43450 + 52140 centavos a month.
      await expect(panel.getByText('≈ $2,259.40 a month')).toBeVisible()

      await panel.getByRole('button', { name: `Pause ${rule.name} Edited` }).click()
      await expect(panel.getByText('4 active · 1 paused')).toBeVisible()
      expect((await stored())[0]?.active).toBe(0)
      await panel.getByRole('button', { name: `Resume ${rule.name} Edited` }).click()
      await expect(panel.getByText('5 active · 0 paused')).toBeVisible()
      expect((await stored())[0]?.active).toBe(1)
    })

    test('Home links to the tab, where the item Home omitted is visible', async ({ page }) => {
      await page.goto('/')
      await expect(page.locator('[data-startup-state="ready"]')).toBeVisible()
      const coming = page.getByRole('region', { name: 'Coming up' })
      // Home previews the first four due items; the fifth rule is the one it omits.
      for (const rule of WORKSPACE_RULES.slice(0, 4)) {
        await expect(coming.getByText(rule.name, { exact: true })).toHaveCount(1)
      }
      const omitted = WORKSPACE_RULES[4]!
      await expect(coming.getByText(omitted.name, { exact: true })).toHaveCount(0)

      await coming.getByRole('link', { name: 'See everything upcoming' }).click()
      await expect(page).toHaveURL('/transactions?tab=upcoming')
      await expect(page.locator('#transactions-upcoming-panel dl')).toBeVisible()
      const due = page.getByRole('list', { name: 'Due in the next 30 days' }).locator('li')
      await expect(
        due.filter({ hasText: omitted.name }).filter({
          has: page.locator(`time[datetime="${localDay(omitted.firstDueOffset)}"]`),
        })
      ).toBeVisible()
    })
  })
})
