import { expect, type Page } from '@playwright/test'
import { executeE2eSql } from './fixtures/e2e-db'
import { test } from './fixtures/route-read-settlement'
import { localDay } from './fixtures/transactions-workspace'

const FILL_ACCOUNT_ID = 'qa-reports-fill-account'
const FILL_TX_PREFIX = 'qa-reports-fill-tx-'

/** Six weeks of USD expenses (the e2e main currency), so the heatmap has a calendar to size. */
async function seedFillSpending() {
  await cleanFillSpending()
  const now = new Date().toISOString()
  await executeE2eSql(
    `INSERT INTO accounts (id, name, type, currency, balance, is_archived, is_primary, account_mode, created_at, updated_at)
     VALUES (?, 'QA Reports Fill', 'checking', 'USD', 500000, 0, 0, 'transactional', ?, ?)`,
    [FILL_ACCOUNT_ID, now, now]
  )
  const days = Array.from({ length: 42 }, (_, index) => index)
  await executeE2eSql(
    `INSERT INTO transactions (
       id, account_id, type, amount, currency, description, status, source, date, tags,
       is_recurring, is_archived, ledger_treatment, reporting_treatment, transaction_kind,
       created_at, updated_at
     ) VALUES ${days
       .map(
         () =>
           "(?, ?, 'expense', ?, 'USD', 'QA Reports Fill spend', 'posted', 'manual', ?, '[]', 0, 0, 'normal', 'normal', 'standard', ?, ?)"
       )
       .join(', ')}`,
    days.flatMap((index) => [
      `${FILL_TX_PREFIX}${index}`,
      FILL_ACCOUNT_ID,
      1500 + ((index * 3779) % 9000),
      localDay(-index),
      now,
      now,
    ])
  )
}

async function cleanFillSpending() {
  await executeE2eSql('DELETE FROM transactions WHERE id LIKE ?', [`${FILL_TX_PREFIX}%`])
  await executeE2eSql('DELETE FROM account_balance_history WHERE account_id = ?', [FILL_ACCOUNT_ID])
  await executeE2eSql('DELETE FROM accounts WHERE id = ?', [FILL_ACCOUNT_ID])
}

type Box = { x: number; y: number; width: number; height: number }

function rectsOverlap(a: Box, b: Box) {
  return !(
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y
  )
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page
    .getByRole('main')
    .evaluate((element) => element.scrollWidth - element.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
}

test.describe('Reports tabs', () => {
  test('holds the tab in the address and follows Back and Forward', async ({
    page,
    routeReads,
  }) => {
    await page.goto('/reports')
    const tabs = page.getByRole('tablist', { name: 'Report views', exact: true })
    await expect(tabs.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await expect(page.getByRole('button', { name: 'Refresh from database' })).toBeVisible()

    await tabs.getByRole('tab', { name: 'Net worth', exact: true }).click()
    await expect(page).toHaveURL(/\/reports\?tab=net-worth$/)
    await expect(page.getByRole('group', { name: 'Net worth date range' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Refresh from database' })).toHaveCount(0)
    await expect(page.getByText('Filters', { exact: true })).toHaveCount(0)

    await tabs.getByRole('tab', { name: 'Heatmap', exact: true }).click()
    await expect(page).toHaveURL(/\/reports\?tab=heatmap$/)
    await expect(page.getByRole('group', { name: 'Time range', exact: true })).toBeVisible()

    await page.goBack()
    await expect(page).toHaveURL(/\/reports\?tab=net-worth$/)
    await expect(tabs.getByRole('tab', { name: 'Net worth', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await page.goBack()
    await expect(page).toHaveURL(/\/reports$/)
    await expect(page.getByRole('button', { name: 'Refresh from database' })).toBeVisible()
    // The Refresh button can render while Overview still holds its read transaction.
    await routeReads.wait()
    await page.goForward()
    await expect(page).toHaveURL(/\/reports\?tab=net-worth$/)
  })

  for (const width of [390, 320]) {
    test(`heatmap range sits in the tab row above daily activity at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/reports?tab=heatmap')
      const activityHeading = page.getByRole('heading', {
        name: 'Daily Spending Activity',
        exact: true,
      })
      await expect(activityHeading).toBeVisible({ timeout: 15000 })

      const tabs = page.getByRole('tablist', { name: 'Report views', exact: true })
      const rangeGroup = page.getByRole('group', { name: 'Time range', exact: true })
      const tabsBox = (await tabs.boundingBox())!
      const rangeBox = (await rangeGroup.boundingBox())!
      const activityBox = (await activityHeading.boundingBox())!
      expect(rectsOverlap(tabsBox, rangeBox)).toBe(false)
      expect(rangeBox.y + rangeBox.height).toBeLessThanOrEqual(activityBox.y)
      for (const box of [tabsBox, rangeBox]) {
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
      }

      const buttonBoxes: Box[] = []
      for (const name of ['This Month', '3 Months', '6 Months', 'This Year']) {
        const box = (await rangeGroup.getByRole('button', { name, exact: true }).boundingBox())!
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.x).toBeGreaterThanOrEqual(rangeBox.x)
        expect(box.x + box.width).toBeLessThanOrEqual(rangeBox.x + rangeBox.width)
        for (const previous of buttonBoxes) expect(rectsOverlap(previous, box)).toBe(false)
        buttonBoxes.push(box)
      }
      for (const tab of await tabs.getByRole('tab').all()) {
        expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      }
      await expectNoHorizontalOverflow(page)
    })
  }

  test('selecting the active heatmap range does not stick on loading', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/reports?tab=heatmap')
    await expect(page.getByText('Daily Spending Activity')).toBeVisible({ timeout: 15000 })

    const active = page.getByRole('button', { name: '3 Months' })
    await expect(active).toHaveAttribute('aria-pressed', 'true')
    await active.click()
    await page.waitForLoadState('networkidle')
    await expect(page.getByText('Daily Spending Activity')).toBeVisible()
    await expect(page.getByRole('status')).toHaveCount(0)
  })

  test('net worth keeps its range in the tab row and fits 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.goto('/reports?tab=net-worth')
    const periods = page.getByRole('group', { name: 'Net worth date range' })
    await expect(periods).toBeVisible()
    const tabsBox = (await page
      .getByRole('tablist', { name: 'Report views', exact: true })
      .boundingBox())!
    const periodsBox = (await periods.boundingBox())!
    expect(rectsOverlap(tabsBox, periodsBox)).toBe(false)
    expect(periodsBox.x + periodsBox.width).toBeLessThanOrEqual(320)
    await expect(page.getByRole('tab', { name: 'Line' })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  })

  test('shares one tab row with the tab controls on a wide window', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/reports?tab=heatmap')
    const tabsBox = (await page
      .getByRole('tablist', { name: 'Report views', exact: true })
      .boundingBox())!
    const rangeBox = (await page
      .getByRole('group', { name: 'Time range', exact: true })
      .boundingBox())!
    expect(
      Math.abs(tabsBox.y + tabsBox.height / 2 - (rangeBox.y + rangeBox.height / 2))
    ).toBeLessThanOrEqual(2)
    expect(Math.abs(tabsBox.height - rangeBox.height)).toBeLessThanOrEqual(1)
  })

  test.describe('with spending', () => {
    test.beforeAll(seedFillSpending)
    test.afterAll(cleanFillSpending)

    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 3440, height: 1440 },
    ]) {
      test(`the heatmap fills a ${viewport.width}×${viewport.height} window`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await page.goto('/reports?tab=heatmap')
        const calendar = page.getByRole('grid', { name: 'Daily Spending Activity' })
        await expect(calendar).toBeVisible({ timeout: 15000 })
        await page.waitForLoadState('networkidle')

        // The page ends at the shell's bottom padding without scrolling: no blank band below it.
        const main = page.getByRole('main')
        const overflow = await main.evaluate(
          (element) => element.scrollHeight - element.clientHeight
        )
        expect(overflow).toBeLessThanOrEqual(1)
        const panel = page.locator('[role="tabpanel"][id="reports-heatmap-panel"]')
        const panelBox = (await panel.boundingBox())!
        expect(viewport.height - (panelBox.y + panelBox.height)).toBeLessThanOrEqual(40)

        // The calendar grows past its phone height, and the day pane ends with the calendar.
        const calendarBox = (await calendar.boundingBox())!
        expect(calendarBox.height).toBeGreaterThan(7 * 36 + 18)
        const calendarPanel = page
          .locator('.native-panel')
          .filter({ has: page.getByRole('heading', { name: 'Daily Spending Activity' }) })
        const pane = page
          .locator('.native-panel')
          .filter({ has: page.getByRole('heading', { level: 3 }) })
          .first()
        const calendarPanelBox = (await calendarPanel.boundingBox())!
        const paneBox = (await pane.boundingBox())!
        expect(Math.abs(calendarPanelBox.y - paneBox.y)).toBeLessThanOrEqual(1)
        expect(
          Math.abs(calendarPanelBox.y + calendarPanelBox.height - (paneBox.y + paneBox.height))
        ).toBeLessThanOrEqual(1)
        await expectNoHorizontalOverflow(page)
      })
    }

    test('lists the days in range behind a labelled disclosure', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/reports?tab=heatmap')
      const toggle = page.getByText('List days in range', { exact: true })
      await expect(toggle).toBeVisible({ timeout: 15000 })
      await expect(page.getByRole('heading', { name: 'Days in range' })).toHaveCount(0)
      const list = page.getByRole('list', { name: 'Days in range', exact: true })
      await expect(list).toBeHidden()
      await toggle.click()
      await expect(list).toBeVisible()
      await expect(
        list.getByRole('button', { name: new RegExp(`^Days in range ${localDay(0)}:`) })
      ).toBeVisible()
    })
  })
})
