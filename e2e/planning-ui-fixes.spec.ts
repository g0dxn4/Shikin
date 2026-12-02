import { test, expect, type Locator } from '@playwright/test'
import { mockTauri } from './fixtures/tauri-mock'

const GOAL_VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 320, height: 844 },
  { width: 390, height: 480 },
] as const

async function expectInViewport(locator: Locator, viewportHeight: number) {
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.y).toBeGreaterThanOrEqual(-1)
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewportHeight + 1)
}

test.describe('planning UI mobile fixes', () => {
  test.beforeEach(async ({ page }) => {
    await mockTauri(page)
  })

  for (const viewport of GOAL_VIEWPORTS) {
    test(`goal dialog stays reachable at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport)
      await page.goto('/budgets?tab=goals')
      await expect(page.locator('[data-startup-state]')).toHaveAttribute(
        'data-startup-state',
        'ready'
      )
      await page.getByRole('button', { name: 'Add Goal', exact: true }).first().click()

      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await expect
        .poll(async () =>
          dialog.evaluate((element) => {
            const style = getComputedStyle(element)
            const rect = element.getBoundingClientRect()
            return {
              overflowY: style.overflowY,
              top: rect.top,
              bottom: rect.bottom,
              focusInside: Boolean(element.contains(document.activeElement)),
            }
          })
        )
        .toMatchObject({
          overflowY: expect.stringMatching(/auto|scroll/),
          focusInside: true,
        })

      const geometry = await dialog.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return { top: rect.top, bottom: rect.bottom }
      })
      expect(geometry.top).toBeGreaterThanOrEqual(-1)
      expect(geometry.bottom).toBeLessThanOrEqual(viewport.height + 1)

      await expectInViewport(dialog.getByRole('button', { name: 'Close' }), viewport.height)
      await expectInViewport(dialog.getByRole('button', { name: 'Save' }), viewport.height)

      await page.getByLabel('Goal Name').fill('Viewport Goal')
      await dialog.getByRole('button', { name: 'Close' }).click()
      await expect(page.getByRole('dialog', { name: /discard/i })).toBeVisible()
    })
  }
})
