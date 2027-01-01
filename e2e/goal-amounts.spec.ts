import { expect } from '@playwright/test'
import { executeE2eSql, queryE2eSql } from './fixtures/e2e-db'
import { test } from './fixtures/route-read-settlement'

test('a large goal scrolls locally and retains both amounts at 320px', async ({
  page,
  routeReads,
}) => {
  const id = 'e2e-large-goal'
  const read = () => queryE2eSql('SELECT id FROM goals WHERE id = ?', [id])
  expect(await read()).toEqual([])
  await executeE2eSql(
    `INSERT INTO goals(id, name, target_amount, current_amount, currency)
     VALUES (?, 'Large goal', 9007199254740991, 9007199254740990, 'USD')`,
    [id]
  )
  try {
    await page.setViewportSize({ width: 320, height: 480 })
    await page.goto('/budgets?tab=goals')
    await page.getByRole('tabpanel', { name: 'Goals' }).waitFor()
    await routeReads.wait()
    const hero = page.locator('[data-goal-hero-layout]')
    await expect(hero.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '99')
    await expect(hero).toContainText('90,071,992,547,409.90')
    await expect(hero).toContainText('90,071,992,547,409.91')
    const overflow = await page
      .getByRole('main')
      .evaluate((main) => main.scrollWidth - main.clientWidth)
    expect(overflow).toBeLessThanOrEqual(1)
  } finally {
    await executeE2eSql('DELETE FROM goals WHERE id = ?', [id])
    expect(await read()).toEqual([])
  }
})
