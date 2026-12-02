import { test, expect, type Page } from '@playwright/test'
import { mockTauri } from './fixtures/tauri-mock'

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
  test.beforeEach(async ({ page }) => {
    await mockTauri(page)
  })

  test('holds the tab in the address and follows Back and Forward', async ({ page }) => {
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
})
