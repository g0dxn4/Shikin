import { expect } from '@playwright/test'
import { test } from './fixtures/route-read-settlement'

test.describe('mobile viewport', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('mobile: the dock fits below content and all destinations are reachable', async ({
    page,
    routeReads,
  }) => {
    await page.goto('/')
    await page.locator('[data-summary-strip]').waitFor()
    await routeReads.wait()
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
    const settings = header.getByRole('link', { name: 'Settings' })
    await expect(header.getByRole('link')).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'More pages' })).toHaveCount(0)
    await expect(settings).toBeVisible()

    const main = page.getByRole('main')
    await expect(main).toBeVisible()
    await expect(main.getByRole('navigation', { name: 'Mobile primary navigation' })).toHaveCount(0)
    const mainBox = (await main.boundingBox())!
    const navBox = (await bottomNav.boundingBox())!
    expect(mainBox.y + mainBox.height).toBeCloseTo(navBox.y, 0)
    expect(navBox.y + navBox.height).toBeCloseTo(page.viewportSize()!.height, 0)
    await expect(page.locator('.native-topbar')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1 })).toHaveClass(/sr-only/)

    for (const [name, path] of [
      ['Transactions', '/transactions'],
      ['Accounts', '/accounts'],
      ['Budgets', '/budgets'],
      ['Reports', '/reports'],
    ]) {
      await bottomNav.getByRole('link', { name }).click()
      await expect(page).toHaveURL(path)
      if (path === '/accounts') {
        await expect(
          main.getByRole('heading', { level: 2, name: 'Accounts', exact: true })
        ).toBeVisible()
      }
      await routeReads.wait()
    }

    await settings.click()
    await expect(page).toHaveURL('/settings')
    await routeReads.wait()

    await bottomNav.getByRole('link', { name: 'Home' }).click()
    await expect(page).toHaveURL('/')
    // Returning from Settings remounts Home and starts fresh summary reads.
    await expect(page.getByRole('region', { name: 'Coming up', exact: true })).toHaveAttribute(
      'aria-busy',
      'false'
    )
    await routeReads.wait()
  })

  test('mobile: the shell stays inside the viewport at narrow, short, large-text sizes', async ({
    page,
    routeReads,
  }) => {
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 480 })
      await page.goto('/')
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '20px'
      })
      await page
        .locator(
          '[data-summary-strip] > section[aria-labelledby="overview-upcoming-heading"][aria-busy="false"]'
        )
        .waitFor()
      await expect(page.getByRole('banner').getByRole('link', { name: 'Settings' })).toBeVisible()
      await routeReads.wait()

      const overflow = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: document.documentElement.clientWidth,
      }))
      expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewportWidth)
    }
  })
})

test.describe('desktop viewport', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('desktop: the 98px rail is visible, mobile chrome is hidden', async ({ page }) => {
    await page.goto('/')
    const rail = page.getByRole('complementary', { name: 'Primary navigation' })
    await expect(rail).toBeVisible()
    await expect(rail).toHaveCSS('width', '98px')
    await expect(page.getByRole('banner')).not.toBeVisible()

    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    await expect(bottomNav).not.toBeVisible()
  })
})
