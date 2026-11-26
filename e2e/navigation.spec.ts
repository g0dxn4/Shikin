import { expect, type Page } from '@playwright/test'
import { test } from './fixtures/route-read-settlement'
import { mockTauri } from './fixtures/tauri-mock'

interface SurveyRoute {
  path: string
  title: string
}

const PRIMARY_PAGES: SurveyRoute[] = [
  { path: '/', title: 'Home' },
  { path: '/transactions', title: 'Transactions' },
  { path: '/accounts', title: 'Accounts' },
  { path: '/budgets', title: 'Budgets' },
  { path: '/reports', title: 'Reports' },
]
const SETTINGS_PAGE = { path: '/settings', title: 'Preferences' }
const SECONDARY_PAGES: Record<string, SurveyRoute[]> = {
  Accounts: [
    { path: '/investments', title: 'Investments' },
    { path: '/receivables', title: 'Receivables' },
  ],
  Budgets: [
    { path: '/goals', title: 'Goals' },
    { path: '/debt-payoff', title: 'Debt Payoff' },
    { path: '/forecast', title: 'Forecast' },
  ],
  Reports: [
    { path: '/net-worth', title: 'Net Worth' },
    { path: '/spending-insights', title: 'Spending Insights' },
    { path: '/spending-heatmap', title: 'Heatmap' },
  ],
  Settings: [
    { path: '/categories', title: 'Categories' },
    { path: '/extensions', title: 'Extensions' },
  ],
}
const PRIMARY_ROUTES = PRIMARY_PAGES.map(({ path }) => path)
const SECONDARY_ROUTES = Object.values(SECONDARY_PAGES)
  .flat()
  .map(({ path }) => path)

async function expectDesktopRoute(page: Page, title: string, link: string, contextual = false) {
  await expect(page.locator('[data-startup-state]')).toHaveAttribute('data-startup-state', 'ready')
  await expect(page.locator('h1')).toHaveCount(1)
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toHaveClass(
    /sr-only/
  )
  await expect(page.locator('.native-topbar')).toHaveCount(0)
  const rail = page.getByRole('complementary', { name: 'Primary navigation', exact: true })
  await expect(rail.getByRole('link', { name: link, exact: true })).toHaveAttribute(
    'aria-current',
    contextual ? 'location' : 'page'
  )
  if (contextual) {
    await rail.getByRole('button', { name: 'More pages', exact: true }).click()
    const more = page.getByRole('dialog', { name: 'More pages', exact: true })
    await expect(more.getByRole('link', { name: title, exact: true })).toHaveAttribute(
      'aria-current',
      'page'
    )
    await page.keyboard.press('Escape')
    await expect(more).toHaveCount(0)
  }

  // A shell title can render before the lazy page or its first query. Require the
  // route content without loading placeholders before draining its database reads.
  await expect(
    page
      .getByRole('main')
      .locator('.page-content:not([aria-busy="true"]):not(:has(.skeleton, [aria-busy="true"]))')
  ).toBeVisible()
}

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

  test('primary routes expose their shell title and current link', async ({ page, routeReads }) => {
    // The shared setup has already opened Home.
    for (const { path, title } of PRIMARY_PAGES) {
      await test.step(path, async () => {
        if (path !== '/') await page.goto(path)
        await expectDesktopRoute(page, title, title)
        await routeReads.wait()
      })
    }
  })

  for (const [place, routes] of Object.entries(SECONDARY_PAGES)) {
    test(`${place} routes expose the shell title and current links`, async ({
      page,
      routeReads,
    }) => {
      if (place === 'Settings') {
        await page.goto(SETTINGS_PAGE.path)
        await expectDesktopRoute(page, SETTINGS_PAGE.title, place)
        await routeReads.wait()
      }
      for (const { path, title } of routes) {
        await test.step(path, async () => {
          await page.goto(path)
          await expectDesktopRoute(page, title, place, true)
          await routeReads.wait()
        })
      }
    })
  }

  test('Upcoming and the retired Insights address expose the destination shell', async ({
    page,
    routeReads,
  }) => {
    await page.goto('/transactions?tab=upcoming')
    await expectDesktopRoute(page, 'Transactions', 'Transactions')
    await routeReads.wait()

    await page.goto('/insights')
    await page.waitForURL('/reports')
    await expectDesktopRoute(page, 'Reports', 'Reports')
    await routeReads.wait()
  })

  test('browser Back restores the previous route and current link', async ({
    page,
    routeReads,
  }) => {
    await page.goto('/transactions')
    await expectDesktopRoute(page, 'Transactions', 'Transactions')
    await routeReads.wait()
    await page.goto('/accounts')
    await expectDesktopRoute(page, 'Accounts', 'Accounts')
    await routeReads.wait()
    await page.goBack()
    await expect(page).toHaveURL(/\/transactions$/)
    await expectDesktopRoute(page, 'Transactions', 'Transactions')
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
