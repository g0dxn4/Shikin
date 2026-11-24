import { test, expect } from '@playwright/test'
import { mockTauri } from './fixtures/tauri-mock'

test.describe('mobile viewport', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test.beforeEach(async ({ page }) => {
    await mockTauri(page)
    await page.goto('/')
  })

  test('mobile: desktop rail is hidden and five destinations fit the bottom nav', async ({
    page,
  }) => {
    await expect(page.getByRole('complementary', { name: 'Primary navigation' })).not.toBeVisible()
    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    await expect(bottomNav).toBeVisible()
    await expect(bottomNav.getByRole('link')).toHaveCount(5)
    for (const name of ['Home', 'Transactions', 'Accounts', 'Budgets', 'Reports']) {
      const link = bottomNav.getByRole('link', { name })
      await expect(link).toBeVisible()
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    const header = page.getByRole('banner')
    await expect(header.getByRole('button', { name: 'More pages' })).toBeVisible()
    await expect(header.getByRole('link', { name: 'Settings' })).toBeVisible()
  })

  test('mobile: bottom nav navigation works', async ({ page }) => {
    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })

    await bottomNav.getByRole('link', { name: 'Transactions' }).click()
    await page.waitForURL('/transactions')
    expect(page.url()).toContain('/transactions')

    await bottomNav.getByRole('link', { name: 'Accounts' }).click()
    await page.waitForURL('/accounts')
    expect(page.url()).toContain('/accounts')

    await bottomNav.getByRole('link', { name: 'Budgets' }).click()
    await page.waitForURL('/budgets')
    expect(page.url()).toContain('/budgets')

    await bottomNav.getByRole('link', { name: 'Reports' }).click()
    await expect(page).toHaveURL('/reports')

    await page.getByRole('banner').getByRole('link', { name: 'Settings' }).click()
    await page.waitForURL('/settings')
    expect(page.url()).toContain('/settings')

    await bottomNav.getByRole('link', { name: 'Home' }).click()
    await page.waitForURL('/')
  })

  test('mobile: main content and the dock have separate layout space', async ({ page }) => {
    const main = page.getByRole('main')
    const nav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    await expect(main).toBeVisible()
    await expect(nav).toBeVisible()
    const contentBounds = (await main.boundingBox())!
    const dockBounds = (await nav.boundingBox())!
    expect(contentBounds.y + contentBounds.height).toBeCloseTo(dockBounds.y, 0)
    await expect(page.getByRole('heading', { level: 1 })).toHaveClass(/sr-only/)
  })

  test('mobile: More remains bounded and scrollable at narrow, short, large-text sizes', async ({
    page,
  }) => {
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 480 })
      await page.goto('/')
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '20px'
      })

      await page.getByRole('button', { name: 'More pages' }).click()
      const more = page.getByRole('dialog', { name: 'More pages' })
      await expect(more.getByRole('link')).toHaveCount(12)
      await expect(more.getByRole('link', { name: 'Spending Insights' })).toBeVisible()

      const overflow = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: document.documentElement.clientWidth,
      }))
      expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth)
      await expect(more).toHaveCSS('overflow-y', 'auto')

      await page.keyboard.press('Escape')
    }
  })
})

test.describe('desktop viewport', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test.beforeEach(async ({ page }) => {
    await mockTauri(page)
    await page.goto('/')
  })

  test('desktop: the 98px rail is visible, mobile chrome is hidden', async ({ page }) => {
    const rail = page.getByRole('complementary', { name: 'Primary navigation' })
    await expect(rail).toBeVisible()
    await expect(rail).toHaveCSS('width', '98px')
    await expect(page.getByRole('banner')).not.toBeVisible()

    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    await expect(bottomNav).not.toBeVisible()
  })
})
