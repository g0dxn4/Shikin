import { expect, type Locator } from '@playwright/test'
import { test } from './fixtures/route-read-settlement'

async function expectAccessibleClippedTable(panel: Locator, name: string, firstColumn: string) {
  const table = panel.getByRole('table', { name, exact: true })
  await expect(table).toHaveCount(1)
  await expect(table.getByRole('columnheader').first()).toHaveText(firstColumn)
  await expect(table.getByRole('row').nth(1)).toBeAttached()

  const tableId = await table.getAttribute('id')
  expect(tableId).toBeTruthy()
  const chart = panel.getByRole('img', { name, exact: true })
  const descriptionIds = (await chart.getAttribute('aria-describedby'))?.split(/\s+/)
  expect(descriptionIds).toContain(tableId)

  const geometry = await table.evaluate((element) => {
    const wrapper = element.parentElement
    if (!wrapper) throw new Error('Expected the accessible table to have a wrapper')

    const wrapperRect = wrapper.getBoundingClientRect()
    const { overflowX, overflowY } = getComputedStyle(wrapper)
    return { overflowX, overflowY, width: wrapperRect.width, height: wrapperRect.height }
  })

  expect(geometry.overflowX).toMatch(/^(hidden|clip)$/)
  expect(geometry.overflowY).toMatch(/^(hidden|clip)$/)
  expect(geometry.width).toBeLessThanOrEqual(1)
  expect(geometry.height).toBeLessThanOrEqual(1)
}

test.describe('accessible chart data tables', () => {
  test('keeps chart tables semantic and clips their wrappers while the dashboard scrolls', async ({
    page,
    routeReads,
  }) => {
    await page.goto('/')

    const modes = page.getByRole('tablist', { name: 'Spending view modes' })
    const pace = page.getByRole('tabpanel', { name: 'Pace', exact: true })
    const paceName = 'Cumulative spending pace for current month'
    const cashFlowChart = page.getByRole('img', { name: 'Cash flow', exact: true })

    await pace.waitFor()
    await routeReads.wait()
    await expectAccessibleClippedTable(pace, paceName, 'Day')
    await expect(cashFlowChart).toHaveCount(0)

    const main = page.getByRole('main')
    await main.evaluate((element) => {
      element.scrollTo(0, Math.min(300, element.scrollHeight - element.clientHeight))
    })
    await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)

    await expectAccessibleClippedTable(pace, paceName, 'Day')

    await modes.getByRole('tab', { name: 'Trend', exact: true }).click()
    const trend = page.getByRole('tabpanel', { name: 'Trend', exact: true })
    await expectAccessibleClippedTable(
      trend,
      'Income, expenses, and net trend over the last 12 months',
      'Month'
    )

    await modes.getByRole('tab', { name: 'Categories', exact: true }).click()
    const categories = page.getByRole('tabpanel', { name: 'Categories', exact: true })
    await expectAccessibleClippedTable(
      categories,
      'Monthly spending composition by category',
      'Month'
    )

    await modes.getByRole('tab', { name: 'Cash flow', exact: true }).click()
    const cashFlow = page.getByRole('tabpanel', { name: 'Cash flow', exact: true })
    await expect(page.getByRole('heading', { name: 'Cash flow', exact: true })).toHaveCount(1)
    await expectAccessibleClippedTable(cashFlow, 'Cash flow', 'Month')
    await expect(cashFlowChart).toHaveCount(1)
    await main.evaluate((element) => element.scrollTo(0, 150))
    await expectAccessibleClippedTable(cashFlow, 'Cash flow', 'Month')
  })
})
