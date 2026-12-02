import { test, expect } from '@playwright/test'
import { executeE2eSql } from './fixtures/e2e-db'
import { mockTauri } from './fixtures/tauri-mock'

const BUDGET_ID = 'e2e-budgets-selection'
const BUDGET_NAME = 'QA Selection Budget'

test.describe('Budgets', () => {
  test.beforeEach(async ({ page }) => {
    await mockTauri(page)
    await page.goto('/budgets')
    await page.waitForLoadState('networkidle')
  })

  test('renders title and add button', async ({ page }) => {
    await expect(page.locator('.native-topbar')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: 'Budgets' })).toHaveClass(/sr-only/)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByRole('button', { name: /Add Budget/i }).first()).toBeVisible()
    await expect(page.locator('.native-subnav')).toHaveCount(0)
  })

  test('shows empty state', async ({ page }) => {
    await expect(page.getByText('No budgets yet')).toBeVisible()
  })
  test('retains period filtering and the real budget form', async ({ page }) => {
    const period = page.getByRole('combobox', { name: 'Current plan period', exact: true })
    await period.selectOption('weekly')
    await expect(period).toHaveValue('weekly')
    await page
      .getByRole('button', { name: /Add Budget/i })
      .first()
      .click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('textbox', { name: 'Budget Name' })).toBeVisible()
    await expect(dialog.getByRole('spinbutton', { name: 'Budget Amount (USD)' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeVisible()
  })

  test('switches to the Goals tab through the URL and back', async ({ page }) => {
    const tabs = page.getByRole('tablist', { name: 'Budgets and goals', exact: true })
    await expect(tabs.getByRole('tab', { name: 'Budgets', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await tabs.getByRole('tab', { name: 'Goals', exact: true }).click()
    await expect(page).toHaveURL(/\/budgets\?tab=goals$/)
    await expect(page.getByRole('tabpanel', { name: 'Goals', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add Goal', exact: true }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /Add Budget/i })).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Selected budget' })).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/budgets$/)
    await expect(page.getByRole('tabpanel', { name: 'Budgets', exact: true })).toBeVisible()
    await page.goForward()
    await expect(tabs.getByRole('tab', { name: 'Goals', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
  })
})

test.describe('Budgets selection', () => {
  test.beforeEach(async ({ page }) => {
    await executeE2eSql(
      `INSERT OR REPLACE INTO budgets (id, name, category_id, amount, currency, period)
       VALUES (?, ?, NULL, 60000, 'USD', 'monthly')`,
      [BUDGET_ID, BUDGET_NAME]
    )
    await mockTauri(page)
  })

  test.afterEach(async () => {
    await executeE2eSql('DELETE FROM budgets WHERE id = ?', [BUDGET_ID])
  })

  test('shows totals and opens a plan row in a sheet below 1920px', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 })
    await page.goto('/budgets')
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('tablist', { name: 'Budget totals' })).toBeVisible()
    await expect(page.getByRole('tab', { name: /^Spent/ })).toBeVisible()
    await expect(page.getByRole('tab', { name: /^Over budget/ })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Budgets' })).toBeVisible()

    const row = page.locator(`[data-budget-plan="${BUDGET_ID}"] [data-budget-row]`)
    await expect(row).toHaveRole('button')
    await row.click()
    const sheet = page.getByRole('dialog', { name: BUDGET_NAME })
    await expect(sheet.locator(`[data-budget-pane="${BUDGET_ID}"]`)).toBeVisible()
    await expect(sheet.getByRole('button', { name: `Edit ${BUDGET_NAME}` })).toBeVisible()
    await expect(sheet.getByRole('button', { name: `Delete ${BUDGET_NAME}` })).toBeVisible()
    await expect(row).toHaveAttribute('aria-current', 'true')
  })

  test('docks the selected plan beside the table at 1920px', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 })
    await page.goto(`/budgets?budget=${BUDGET_ID}`)
    await page.waitForLoadState('networkidle')
    const pane = page.getByRole('complementary', { name: 'Selected budget' })
    await expect(pane.locator(`[data-budget-pane="${BUDGET_ID}"]`)).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(pane.getByRole('button', { name: `Edit ${BUDGET_NAME}` })).toBeVisible()
  })

  test('keeps the plan row and sheet usable at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/budgets')
    await page.waitForLoadState('networkidle')
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
    expect(overflow).toBeLessThanOrEqual(0)
    const row = page.locator(`[data-budget-plan="${BUDGET_ID}"] [data-budget-row]`)
    const box = await row.boundingBox()
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
    await row.click()
    await expect(page.getByRole('dialog', { name: BUDGET_NAME })).toBeVisible()
  })
})
