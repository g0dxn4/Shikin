import { expect, type Page } from '@playwright/test'
import { test, type RouteReadSettlement } from './fixtures/route-read-settlement'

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
/** Former secondary pages now live as tabs or sections inside a place. */
const IN_PLACE_PAGES: (SurveyRoute & { place: string })[] = [
  { path: '/budgets?tab=goals', title: 'Budgets', place: 'Budgets' },
  { path: '/reports?tab=net-worth', title: 'Reports', place: 'Reports' },
  { path: '/reports?tab=heatmap', title: 'Reports', place: 'Reports' },
  { path: '/settings?section=categories', title: 'Preferences', place: 'Settings' },
]
const OLD_ADDRESSES: [from: string, to: string][] = [
  ['/goals', '/budgets?tab=goals'],
  ['/net-worth', '/reports?tab=net-worth'],
  ['/spending-heatmap', '/reports?tab=heatmap'],
  ['/categories', '/settings?section=categories'],
  ['/spending-insights', '/reports'],
  ['/forecast', '/'],
  ['/debt-payoff', '/budgets'],
  ['/receivables', '/accounts'],
  ['/investments', '/accounts'],
  ['/extensions', '/settings'],
]
const PRIMARY_ROUTES = PRIMARY_PAGES.map(({ path }) => path)

async function expectDesktopRoute(page: Page, title: string, link: string) {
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
    'page'
  )
  await expect(rail.getByRole('button', { name: 'More pages' })).toHaveCount(0)

  // A shell title can render before the lazy page or its first query. Require the
  // route content without loading placeholders before draining its database reads.
  await expect(
    page
      .getByRole('main')
      .locator(
        '.page-content:not([aria-busy="true"], .page-content .page-content):not(:has(.skeleton, [aria-busy="true"]))'
      )
  ).toBeVisible()
}

// Register inside each suite after its device check. Excluded cases must
// never start the application or leave Home reads behind.
async function openSettledHome({
  page,
  routeReads,
}: {
  page: Page
  routeReads: RouteReadSettlement
}) {
  await page.goto('/')
  await page.locator('[data-summary-strip]').waitFor()
  await routeReads.wait()
}

test.describe('Transactions and its Upcoming tab', () => {
  test.beforeEach(openSettledHome)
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

// Each retired address is an independent cold entry point. Start every redirect
// from the same settled Home instead of leaving history from another redirect.
test.describe('retired addresses', () => {
  test.beforeEach(openSettledHome)
  for (const [from, to] of OLD_ADDRESSES) {
    test(`old address ${from} lands on ${to}`, async ({ page, routeReads }) => {
      await page.goto(from)
      await expect(page).toHaveURL(to)
      if (to === '/') {
        await page
          .locator(
            '[data-summary-strip] > section[aria-labelledby="overview-upcoming-heading"][aria-busy="false"]'
          )
          .waitFor()
      }
      await routeReads.wait()
    })
  }
})

test.describe('desktop native navigation', () => {
  test.skip(({ isMobile }) => isMobile, 'Desktop rail is hidden on mobile')
  test.beforeEach(openSettledHome)

  test('shows the five places and Settings, with no More pages menu', async ({ page }) => {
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
    await expect(rail.getByRole('link')).toHaveCount(6)
    await expect(rail.getByRole('link', { name: 'Investments' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'More pages' })).toHaveCount(0)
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

  test('tabs and sections inside a place keep their address and current place', async ({
    page,
    routeReads,
  }) => {
    for (const { path, title, place } of IN_PLACE_PAGES) {
      await test.step(path, async () => {
        await page.goto(path)
        await expect(page).toHaveURL(path)
        await expectDesktopRoute(page, title, place)
        await routeReads.wait()
      })
    }
  })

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
  test.beforeEach(openSettledHome)

  test('indicates the proper place on in-place tabs', async ({ page, routeReads }) => {
    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    for (const [path, place] of [
      ['/budgets?tab=goals', 'Budgets'],
      ['/reports?tab=heatmap', 'Reports'],
    ]) {
      await page.goto(path)
      await expect(bottomNav.getByRole('link', { name: place })).toHaveAttribute(
        'aria-current',
        'page'
      )
      await routeReads.wait()
    }
  })

  test('shows five places and only Settings in the header, with no More pages menu', async ({
    page,
    routeReads,
  }) => {
    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    const header = page.getByRole('banner')
    const settings = header.getByRole('link', { name: 'Settings' })

    await expect(bottomNav.getByRole('link')).toHaveCount(PRIMARY_ROUTES.length)
    expect(
      await bottomNav
        .getByRole('link')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href')))
    ).toEqual(PRIMARY_ROUTES)
    await expect(header.getByRole('link')).toHaveCount(1)
    await expect(settings).toHaveAttribute('href', '/settings')
    await expect(page.getByRole('button', { name: 'More pages' })).toHaveCount(0)

    await page.goto('/settings?section=categories')
    await expect(settings).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('heading', { level: 1, name: 'Preferences' })).toHaveClass(
      /sr-only/
    )
    await routeReads.wait()
  })
})
