import { expect } from '@playwright/test'
import { test } from './fixtures/route-read-settlement'
import { mockTauri } from './fixtures/tauri-mock'

const PRIMARY_ROUTES = ['/', '/transactions', '/accounts', '/budgets', '/reports']
const SECONDARY_ROUTES = [
  '/investments',
  '/receivables',
  '/goals',
  '/debt-payoff',
  '/forecast',
  '/net-worth',
  '/spending-insights',
  '/spending-heatmap',
  '/categories',
  '/extensions',
]
const ALL_ROUTES = [...PRIMARY_ROUTES, '/settings', ...SECONDARY_ROUTES]

test.beforeEach(async ({ page, routeReads }) => {
  await mockTauri(page)
  await page.goto('/')
  await routeReads.wait()
})

test.describe('Transactions and its Upcoming tab', () => {
  for (const legacy of ['/bills', '/bill-calendar']) {
    test(`${legacy} replaces itself with the Upcoming tab and keeps focus and history`, async ({
      page,
      routeReads,
      isMobile,
    }) => {
      await page.goto('/accounts')
      await routeReads.wait()

      await page.goto(legacy)
      await expect(page).toHaveURL('/transactions?tab=upcoming')
      await expect(page.getByRole('tab', { name: 'Upcoming', exact: true })).toHaveAttribute(
        'aria-selected',
        'true'
      )
      await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toHaveClass(
        /sr-only/
      )
      const places = isMobile
        ? page.getByRole('navigation', { name: 'Mobile primary navigation' })
        : page
            .getByRole('complementary', { name: 'Primary navigation' })
            .getByRole('navigation', { name: 'Main navigation' })
      await expect(places.getByRole('link', { name: 'Transactions' })).toHaveAttribute(
        'aria-current',
        'page'
      )
      // Main takes focus on arrival, so the next tab stop is the selected workspace tab.
      await expect(page.getByRole('main')).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(page.getByRole('tab', { name: 'Upcoming', exact: true })).toBeFocused()
      await routeReads.wait()

      // The alias was replaced, not stacked: Back leaves it entirely.
      await page.goBack()
      await expect(page).toHaveURL('/accounts')
      await routeReads.wait()
    })
  }

  test('the canonical Upcoming address needs no redirect and keeps Transactions current', async ({
    page,
    routeReads,
    isMobile,
  }) => {
    await page.goto('/transactions?tab=upcoming')
    await expect(page).toHaveURL('/transactions?tab=upcoming')
    await expect(page.getByRole('tab', { name: 'Upcoming', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    const places = isMobile
      ? page.getByRole('navigation', { name: 'Mobile primary navigation' })
      : page
          .getByRole('complementary', { name: 'Primary navigation' })
          .getByRole('navigation', { name: 'Main navigation' })
    await expect(places.getByRole('link', { name: 'Transactions' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    await routeReads.wait()

    await page.goto('/transactions')
    await expect(page.getByRole('tab', { name: 'All', exact: true })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await routeReads.wait()
  })
})

test.describe('desktop native navigation', () => {
  test.skip(({ isMobile }) => isMobile, 'Desktop rail is hidden on mobile')

  test('shows five direct places and exposes the full secondary menu by keyboard', async ({
    page,
    routeReads,
  }) => {
    const rail = page.getByRole('complementary', { name: 'Primary navigation' })
    const mainNav = rail.getByRole('navigation', { name: 'Main navigation' })
    await expect(mainNav.getByRole('link')).toHaveCount(5)
    await expect(mainNav.getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    const settings = rail.getByRole('link', { name: 'Settings' })
    await expect(settings).toHaveAttribute('href', '/settings')
    await expect(mainNav.getByRole('link', { name: 'Settings' })).toHaveCount(0)
    await expect(rail.getByRole('link', { name: 'Investments' })).toHaveCount(0)

    const more = rail.getByRole('button', { name: 'More pages' })
    await more.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'More pages' })
    await expect(dialog.getByRole('link')).toHaveCount(SECONDARY_ROUTES.length)
    expect(
      await dialog
        .getByRole('link')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href')))
    ).toEqual(SECONDARY_ROUTES)
    await dialog.getByRole('link', { name: 'Categories' }).press('Enter')
    await expect(page).toHaveURL('/categories')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('main')).toBeFocused()
    await routeReads.wait()

    const heading = page.getByRole('heading', { level: 1, name: 'Categories' })
    await expect(heading).toHaveClass(/sr-only/)
    await expect(page.locator('.native-subnav')).toHaveCount(0)
    await expect(settings).toHaveAttribute('aria-current', 'location')
    await more.press('Space')
    await expect(dialog.getByRole('link', { name: 'Categories' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(more).toBeFocused()
  })

  test('the skip link focuses main without replacing a Settings deep link', async ({
    page,
    routeReads,
  }) => {
    const deepLink = '/settings?section=money#manual-rates'
    await page.goto(deepLink)
    await expect(page.locator('#manual-rates')).toHaveAttribute('open', '')
    await routeReads.wait()
    await page.getByRole('link', { name: 'Skip to main content' }).press('Enter')
    await expect(page.getByRole('main')).toBeFocused()
    await expect(page).toHaveURL(deepLink)
  })

  test('all 16 visible routes expose the shell title and browser history remains functional', async ({
    page,
    routeReads,
  }) => {
    for (const route of ALL_ROUTES) {
      await page.goto(route)
      await expect(page.locator('[data-startup-state]')).toHaveAttribute(
        'data-startup-state',
        'ready'
      )
      await routeReads.wait()
      await expect(page.locator('h1')).toHaveCount(1)
      const heading = page.getByRole('heading', { level: 1 })
      await expect(heading).toHaveCount(1)
      await expect(heading).toHaveClass(/sr-only/)
      await expect(page.locator('.native-topbar')).toHaveCount(0)
    }

    // The Upcoming tab shares the Transactions title and shell, and settles on its own reads.
    await page.goto('/transactions?tab=upcoming')
    await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toHaveClass(
      /sr-only/
    )
    await routeReads.wait()

    await page.goto('/insights')
    await page.waitForURL('/reports')
    await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toHaveClass(/sr-only/)
    await routeReads.wait()

    await page.goto('/transactions')
    await routeReads.wait()
    await page.goto('/accounts')
    await routeReads.wait()
    await page.goBack()
    await expect(page).toHaveURL(/\/transactions$/)
    await routeReads.wait()
  })
})

test.describe('mobile native navigation', () => {
  test.skip(({ isMobile }) => !isMobile, 'Mobile navigation is hidden on desktop')

  test('indicates the proper main section on contextual pages', async ({ page, routeReads }) => {
    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    for (const [path, place] of [
      ['/investments', 'Accounts'],
      ['/receivables', 'Accounts'],
      ['/goals', 'Budgets'],
      ['/spending-insights', 'Reports'],
    ]) {
      await page.goto(path)
      await expect(bottomNav.getByRole('link', { name: place })).toHaveAttribute(
        'aria-current',
        'location'
      )
      await expect(bottomNav.locator('[aria-current="page"]')).toHaveCount(0)
      await routeReads.wait()
    }
  })

  test('shows five places and reaches the 10 secondary pages outside the bottom bar', async ({
    page,
    routeReads,
  }) => {
    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    const header = page.getByRole('banner')
    const more = header.getByRole('button', { name: 'More pages' })
    const settings = header.getByRole('link', { name: 'Settings' })

    await expect(bottomNav.getByRole('link')).toHaveCount(PRIMARY_ROUTES.length)
    expect(
      await bottomNav
        .getByRole('link')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href')))
    ).toEqual(PRIMARY_ROUTES)
    await expect(bottomNav.getByRole('button', { name: 'More pages' })).toHaveCount(0)
    await expect(settings).toHaveAttribute('href', '/settings')

    await more.click()
    const dialog = page.getByRole('dialog', { name: 'More pages' })
    await expect(dialog.getByRole('link')).toHaveCount(SECONDARY_ROUTES.length)
    expect(
      await dialog
        .getByRole('link')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href')))
    ).toEqual(SECONDARY_ROUTES)
    for (const place of ['Accounts', 'Budgets', 'Reports', 'Settings']) {
      await expect(dialog.getByRole('heading', { name: place, exact: true })).toBeVisible()
    }

    await dialog.getByRole('link', { name: 'Extensions' }).click()
    await expect(page).toHaveURL('/extensions')
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('main')).toBeFocused()
    await expect(page.locator('.native-topbar')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: 'Extensions' })).toHaveClass(/sr-only/)
    await expect(settings).toHaveAttribute('aria-current', 'location')
    await routeReads.wait()

    await settings.click()
    await expect(page).toHaveURL('/settings')
    await expect(settings).toHaveAttribute('aria-current', 'page')
    await routeReads.wait()
  })
})
