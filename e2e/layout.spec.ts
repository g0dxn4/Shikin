import { test, expect } from '@playwright/test'
import { mockTauri } from './fixtures/tauri-mock'

test.beforeEach(async ({ page }) => {
  await mockTauri(page)
  await page.goto('/')
})

test.describe('desktop layout', () => {
  test.skip(({ isMobile }) => isMobile, 'Rail layout tests require desktop viewport')

  test('app shell renders a compact rail beside the main content', async ({ page }) => {
    const rail = page.getByRole('complementary', { name: 'Primary navigation' })
    const main = page.getByRole('main')
    await expect(rail).toBeVisible()
    await expect(rail).toHaveCSS('width', '98px')
    await expect(rail.getByRole('img', { name: 'Shikin' })).toBeVisible()
    await expect(main).toBeVisible()
    const railBox = (await rail.boundingBox())!
    const mainBox = (await main.boundingBox())!
    expect(mainBox.x).toBe(railBox.x + railBox.width)
  })

  test('the fixed rail retains its width and five places across navigation', async ({ page }) => {
    const rail = page.getByRole('complementary', { name: 'Primary navigation' })
    const places = rail.getByRole('navigation', { name: 'Main navigation' })
    for (const [name, path] of [
      ['Transactions', '/transactions'],
      ['Accounts', '/accounts'],
      ['Budgets', '/budgets'],
      ['Reports', '/reports'],
      ['Home', '/'],
    ]) {
      await places.getByRole('link', { name }).click()
      await expect(page).toHaveURL(path)
      await expect(places.getByRole('link', { name })).toHaveAttribute('aria-current', 'page')
      await expect(rail).toHaveCSS('width', '98px')
      await expect(places.getByRole('link')).toHaveCount(5)
    }
    await expect(rail.getByRole('link', { name: 'Investments' })).toHaveCount(0)
  })

  test('opens Settings directly and keeps its related destinations accessible', async ({
    page,
  }) => {
    const rail = page.getByRole('complementary', { name: 'Primary navigation' })
    const settings = rail.getByRole('link', { name: 'Settings' })
    await settings.click()
    await expect(page).toHaveURL('/settings')
    await expect(settings).toHaveAttribute('aria-current', 'page')
    await rail.getByRole('button', { name: 'More pages' }).click()
    const more = page.getByRole('dialog', { name: 'More pages' })
    const section = more.getByRole('region', { name: 'Settings' })
    await expect(section.getByRole('link', { name: 'Categories' })).toBeVisible()
    await expect(section.getByRole('link', { name: 'Extensions' })).toBeVisible()
  })

  test('page content renders in scrollable main area', async ({ page }) => {
    const main = page.locator('main')
    await expect(main).toBeVisible()
    await expect(main).toHaveClass(/overflow-y-auto/)
  })

  test('omits the native topbar and keeps a screen-reader route heading', async ({ page }) => {
    await expect(page.locator('.native-topbar')).toHaveCount(0)
    const heading = page.getByRole('heading', { level: 1, name: 'Home' })
    await expect(heading).toHaveClass(/sr-only/)
    await expect(page.getByRole('navigation', { name: /Home section/ })).toHaveCount(0)
    await expect(page.getByRole('main')).toHaveAttribute('aria-labelledby', 'page-title')
  })
})

test.describe('mobile layout', () => {
  test.skip(({ isMobile }) => !isMobile, 'Mobile layout tests require mobile viewport')

  test('desktop rail is hidden on mobile', async ({ page }) => {
    await expect(page.getByRole('complementary', { name: 'Primary navigation' })).not.toBeVisible()
  })

  test('bottom nav is visible on mobile', async ({ page }) => {
    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    await expect(bottomNav).toBeVisible()
  })

  test('main content area is present', async ({ page }) => {
    const main = page.locator('main')
    await expect(main).toBeVisible()
  })

  test('the bottom nav stays outside the main scroller without covering content', async ({
    page,
  }) => {
    const main = page.getByRole('main')
    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    await expect(main.getByRole('navigation', { name: 'Mobile primary navigation' })).toHaveCount(0)
    const mainBox = (await main.boundingBox())!
    const navBox = (await bottomNav.boundingBox())!
    expect(mainBox.y + mainBox.height).toBeCloseTo(navBox.y, 0)
    expect(navBox.y + navBox.height).toBeCloseTo(page.viewportSize()!.height, 0)
  })

  test('omits the native topbar on mobile', async ({ page }) => {
    await expect(page.locator('.native-topbar')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1 })).toHaveClass(/sr-only/)
  })
})
