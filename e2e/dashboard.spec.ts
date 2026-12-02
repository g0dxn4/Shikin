import { test, expect } from '@playwright/test'
import { mockTauri } from './fixtures/tauri-mock'

test.describe('Dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await mockTauri(page)
  })

  test('renders page title', async ({ page }) => {
    await page.goto('/')
    await page.waitForLoadState('networkidle')

    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  })

  test('keeps the Home top area focused on finance views', async ({ page }) => {
    await page.goto('/')
    await page.waitForLoadState('networkidle')

    await expect(page.getByRole('heading', { name: 'Good evening' })).toHaveCount(0)
    await expect(page.locator('.page-toolbar')).toHaveCount(0)
    await expect(page.getByRole('tab', { name: 'Summary' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
  })

  test('switches between numbers, net-worth history, and account comparison', async ({ page }) => {
    await page.goto('/')
    await page.waitForLoadState('networkidle')

    const totals = page
      .getByRole('tabpanel', { name: 'Summary' })
      .getByRole('region', { name: 'Totals', exact: true })
    const kpiTabs = totals.getByRole('tablist', { name: 'Totals' })
    for (const name of ['Net worth', 'Income', 'Spent', 'Saved']) {
      await expect(kpiTabs.getByRole('tab', { name, exact: true })).toBeVisible()
    }
    await expect(kpiTabs.getByRole('tab', { name: 'Net worth', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    // The chart starts collapsed behind "Show chart" on phones and on windows under 900px tall.
    const showChart = totals.getByRole('button', { name: 'Show chart' })
    if (await showChart.isVisible()) await showChart.click()
    await expect(totals.getByRole('group', { name: 'Chart range' })).toBeVisible()
    await expect(totals.getByRole('button', { name: '6 months', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await kpiTabs.getByRole('tab', { name: 'Spent', exact: true }).click()
    await expect(totals).toHaveAttribute('data-selected-tab', 'spent')
    // The range picks recorded snapshots, so only Net worth shows it.
    await expect(totals.getByRole('group', { name: 'Chart range' })).toHaveCount(0)
    await expect(page.getByTestId('overview-summary-metrics')).toHaveCount(0)
    await expect(page.getByRole('img', { name: 'Net worth over time' })).toHaveCount(0)

    await page.getByRole('tab', { name: 'History' }).click()
    await expect(page.getByText('Net worth history')).toBeVisible()

    await page.getByRole('tab', { name: 'Compare accounts' }).click()
    await expect(page.getByText('Add accounts to compare their recorded balances.')).toBeVisible()
    await expect(page.getByLabel('First account')).toHaveCount(0)
    await expect(page.getByLabel('Second account')).toHaveCount(0)
  })

  test('aligns Summary panels across desktop, intermediate, and 320px layouts', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const summary = page.getByRole('tabpanel', { name: 'Summary' })
    const panels = ['Outflows', 'Balance sheet', 'Coming up'].map((name) =>
      summary.getByRole('region', { name, exact: true })
    )
    for (const panel of panels) await expect(panel).toBeVisible()
    // Each panel's read and the chart above the strip change the strip's height and position.
    for (const panel of panels) await expect(panel).toHaveAttribute('aria-busy', 'false')
    await expect(summary.getByRole('region', { name: 'Totals', exact: true })).not.toHaveAttribute(
      'data-plot-status',
      'loading'
    )

    for (const width of [1440, 1920]) {
      await page.setViewportSize({ width, height: 900 })
      const [first, second, third] = await Promise.all(panels.map((panel) => panel.boundingBox()))
      const footers = await Promise.all(
        panels.map((panel) => panel.locator('footer').boundingBox())
      )
      expect(second!.x).toBeGreaterThan(first!.x)
      expect(third!.x).toBeGreaterThan(second!.x)
      for (const panel of [second!, third!]) {
        expect(panel.width).toBeCloseTo(first!.width, 0)
        expect(panel.y).toBeCloseTo(first!.y, 0)
        expect(panel.y + panel.height).toBeCloseTo(first!.y + first!.height, 0)
      }
      for (const footer of footers.slice(1)) expect(footer!.y).toBeCloseTo(footers[0]!.y, 0)
    }

    await page.setViewportSize({ width: 850, height: 900 })
    const [first, second, third] = await Promise.all(panels.map((panel) => panel.boundingBox()))
    expect(second!.width).toBeCloseTo(first!.width, 0)
    expect(second!.y).toBeCloseTo(first!.y, 0)
    expect(second!.height).toBeCloseTo(first!.height, 0)
    expect(third!.y).toBeGreaterThan(first!.y + first!.height)
    expect(third!.x).toBeCloseTo(first!.x, 0)
    expect(third!.x + third!.width).toBeCloseTo(second!.x + second!.width, 0)

    await page.getByRole('tab', { name: 'History' }).click()
    await expect(panels[0]).toHaveCount(0)
    await page.getByRole('tab', { name: 'Summary' }).click()

    await page.setViewportSize({ width: 320, height: 900 })
    const mobile = await Promise.all(panels.map((panel) => panel.boundingBox()))
    for (const [index, panel] of mobile.slice(1).entries()) {
      expect(panel!.x).toBeCloseTo(mobile[0]!.x, 0)
      expect(panel!.width).toBeCloseTo(mobile[0]!.width, 0)
      expect(panel!.y).toBeGreaterThan(mobile[index]!.y + mobile[index]!.height)
    }
    expect(mobile[2]!.x + mobile[2]!.width).toBeLessThanOrEqual(320)
  })

  test('keeps inactive finance panels mounted without inflating the visible view', async ({
    page,
  }) => {
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/')
      await page.waitForLoadState('networkidle')
      for (const tab of ['Summary', 'History', 'Compare accounts']) {
        await page.getByRole('tab', { name: tab }).click()
        const measure = await page.locator('#overview-summary-panel').evaluate((summary) => {
          const panels = ['summary', 'history', 'comparison'].map(
            (name) => document.getElementById(`overview-${name}-panel`)!
          )
          const card = summary.closest('[aria-labelledby="overview-finance-heading"]')!
          const active = panels.find((panel) => panel.getAttribute('aria-hidden') !== 'true')!
          const hidden = panels.filter((panel) => panel !== active)
          return {
            mounted: panels.every(Boolean),
            sameParent: new Set(panels.map((panel) => panel.parentElement)).size === 1,
            hiddenInert: hidden.every(
              (panel) =>
                panel.getAttribute('aria-hidden') === 'true' &&
                panel.hasAttribute('inert') &&
                (panel.hasAttribute('hidden') || getComputedStyle(panel).display === 'none') &&
                panel.getBoundingClientRect().height === 0
            ),
            activeHeight: active.getBoundingClientRect().height,
            cardHeight: card.getBoundingClientRect().height,
          }
        })
        expect(measure.mounted).toBe(true)
        expect(measure.sameParent).toBe(true)
        expect(measure.hiddenInert).toBe(true)
        expect(measure.activeHeight).toBeGreaterThan(0)
        expect(measure.cardHeight).toBeLessThan(measure.activeHeight + 120)
      }
    }
  })

  test('KPI tabs display values', async ({ page }) => {
    await page.goto('/')
    await page.waitForLoadState('networkidle')

    const totals = page.getByRole('region', { name: 'Totals', exact: true })
    await expect(totals.getByRole('tablist', { name: 'Totals' })).toContainText('$0.00')
  })

  test('has correct page structure', async ({ page }) => {
    await page.goto('/')
    await page.waitForLoadState('networkidle')

    await expect(page.locator('.page-content')).toBeVisible()
    await expect(page.locator('.native-panel').first()).toBeVisible()
  })
})
