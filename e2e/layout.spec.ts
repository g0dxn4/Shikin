import { test, expect, type Locator, type Page } from '@playwright/test'
import { test as readTest } from './fixtures/route-read-settlement'
import { mockTauri } from './fixtures/tauri-mock'
import {
  WORKSPACE_RULES,
  WS,
  cleanupWorkspace,
  seedWorkspace,
  seedWorkspaceRules,
  filterControl,
  totalsCount,
  totalsTab,
  transactionDetail,
  workspaceRowsFor,
} from './fixtures/transactions-workspace'

// Only the shell suites start on Home, and they settle its reads and writes before navigating away
// or closing. The workspace suites seed first and then open their own address. Either way no
// transaction is cut short and left holding the data server until it expires.
test.beforeEach(async ({ page }) => {
  await mockTauri(page)
})

readTest.describe('desktop layout', () => {
  readTest.skip(({ isMobile }) => isMobile, 'Rail layout tests require desktop viewport')
  readTest.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  readTest('app shell renders a compact rail beside the main content', async ({ page }) => {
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

  readTest(
    'Home supporting panels fill the ultrawide workspace with aligned edges',
    async ({ page }) => {
      await page.setViewportSize({ width: 3440, height: 1440 })
      const main = page.getByRole('main')
      const panels = ['Outflows', 'Balance sheet', 'Coming up'].map((name) =>
        main.getByRole('region', { name, exact: true })
      )
      await Promise.all(panels.map((panel) => expect(panel).toBeVisible()))
      // Each panel's read and the chart above the strip change the strip's height and position.
      await Promise.all(panels.map((panel) => expect(panel).toHaveAttribute('aria-busy', 'false')))
      await expect(main.getByRole('region', { name: 'Totals', exact: true })).not.toHaveAttribute(
        'data-plot-status',
        'loading'
      )

      const [workArea, [outflows, balanceSheet, comingUp]] = await Promise.all([
        main.evaluate((element) => ({
          left: element.getBoundingClientRect().left + element.clientLeft,
          width: element.clientWidth,
        })),
        Promise.all(panels.map(async (panel) => (await panel.boundingBox())!)),
      ])
      const leftGutter = outflows.x - workArea.left
      const rightGutter = workArea.left + workArea.width - comingUp.x - comingUp.width
      for (const gutter of [leftGutter, rightGutter]) {
        expect(gutter).toBeGreaterThanOrEqual(24)
        expect(gutter).toBeLessThanOrEqual(64)
      }
      expect(leftGutter).toBeCloseTo(rightGutter, 0)

      for (const panel of [balanceSheet, comingUp]) {
        expect(panel.y).toBeCloseTo(outflows.y, 0)
        expect(panel.width).toBeCloseTo(outflows.width, 0)
        expect(panel.height).toBeCloseTo(outflows.height, 0)
      }
    }
  )

  readTest(
    'the fixed rail retains its width and five places across navigation',
    async ({ page }) => {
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
    }
  )

  readTest(
    'opens Settings directly and keeps its related destinations accessible',
    async ({ page, routeReads }) => {
      const rail = page.getByRole('complementary', { name: 'Primary navigation' })
      const settings = rail.getByRole('link', { name: 'Settings' })
      await settings.click()
      await expect(page).toHaveURL('/settings')
      await expect(settings).toHaveAttribute('aria-current', 'page')
      await expect(rail.getByRole('button', { name: 'More pages' })).toHaveCount(0)
      await routeReads.wait()
      await page.goto('/settings?section=categories')
      await expect(page.getByRole('region', { name: 'Categories', exact: true })).toBeVisible()
      await expect(settings).toHaveAttribute('aria-current', 'page')
    }
  )

  readTest('page content renders in scrollable main area', async ({ page }) => {
    const main = page.locator('main')
    await expect(main).toBeVisible()
    await expect(main).toHaveClass(/overflow-y-auto/)
  })

  readTest('omits the native topbar and keeps a screen-reader route heading', async ({ page }) => {
    await expect(page.locator('.native-topbar')).toHaveCount(0)
    const heading = page.getByRole('heading', { level: 1, name: 'Home' })
    await expect(heading).toHaveClass(/sr-only/)
    await expect(page.getByRole('navigation', { name: /Home section/ })).toHaveCount(0)
    await expect(page.getByRole('main')).toHaveAttribute('aria-labelledby', 'page-title')
  })
})

readTest.describe('mobile layout', () => {
  readTest.skip(({ isMobile }) => !isMobile, 'Mobile layout tests require mobile viewport')
  readTest.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  readTest('desktop rail is hidden on mobile', async ({ page }) => {
    await expect(page.getByRole('complementary', { name: 'Primary navigation' })).not.toBeVisible()
  })

  readTest('bottom nav is visible on mobile', async ({ page }) => {
    const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
    await expect(bottomNav).toBeVisible()
  })

  readTest('main content area is present', async ({ page }) => {
    const main = page.locator('main')
    await expect(main).toBeVisible()
  })

  readTest(
    'the bottom nav stays outside the main scroller without covering content',
    async ({ page }) => {
      const main = page.getByRole('main')
      const bottomNav = page.getByRole('navigation', { name: 'Mobile primary navigation' })
      await expect(main.getByRole('navigation', { name: 'Mobile primary navigation' })).toHaveCount(
        0
      )
      const mainBox = (await main.boundingBox())!
      const navBox = (await bottomNav.boundingBox())!
      expect(mainBox.y + mainBox.height).toBeCloseTo(navBox.y, 0)
      expect(navBox.y + navBox.height).toBeCloseTo(page.viewportSize()!.height, 0)
    }
  )

  readTest('omits the native topbar on mobile', async ({ page }) => {
    await expect(page.locator('.native-topbar')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1 })).toHaveClass(/sr-only/)
  })
})

test.describe('Transactions workspace geometry', () => {
  test.beforeEach(async () => {
    await cleanupWorkspace()
    await seedWorkspace()
    await seedWorkspaceRules()
  })

  test.afterEach(async () => {
    await cleanupWorkspace()
  })

  const allAddress = `/transactions?search=${encodeURIComponent(WS)}`
  const listRegion = (page: Page) => page.getByRole('region', { name: 'Transactions', exact: true })
  const totalsRegion = (page: Page) =>
    page.getByRole('region', { name: 'Totals for the matching transactions', exact: true })
  const aside = (page: Page) => transactionDetail(page)

  // Each measurement waits for the settled page (startup done, its follow-up reads drained), not
  // the first figures: those reads still re-render the panels being measured.
  for (const width of [1366, 1920, 3440]) {
    readTest(
      `the three totals tabs are equal and aligned at ${width}px`,
      async ({ page, routeReads }) => {
        await page.setViewportSize({ width, height: 1000 })
        await page.goto(allAddress)
        await expect(totalsCount(page)).toHaveText('125 transactions')
        await routeReads.wait()
        const [spending, income, matching] = await Promise.all(
          ['Spending', 'Income', 'Matching'].map(
            async (name) => (await totalsTab(page, name).boundingBox())!
          )
        )
        for (const box of [income!, matching!]) {
          expect(box.width).toBeCloseTo(spending!.width, 0)
          expect(box.y).toBeCloseTo(spending!.y, 0)
          expect(box.y + box.height).toBeCloseTo(spending!.y + spending!.height, 0)
        }
        expect(income!.x).toBeGreaterThanOrEqual(spending!.x + spending!.width - 1)
        expect(matching!.x).toBeGreaterThanOrEqual(income!.x + income!.width - 1)
        // The module, its tabs and chart together, spans exactly the list beneath it.
        const totals = (await totalsRegion(page).boundingBox())!
        const list = (await listRegion(page).boundingBox())!
        expect(totals.x).toBeCloseTo(list.x, 0)
        expect(totals.x + totals.width).toBeCloseTo(list.x + list.width, 0)
      }
    )

    readTest(
      `the two Upcoming panels are equal and reach the window bottom at ${width}px`,
      async ({ page, routeReads }) => {
        await page.setViewportSize({ width, height: 1000 })
        await page.goto('/transactions?tab=upcoming')
        await routeReads.wait()
        const due = (await page
          .getByRole('region', { name: 'Due schedule', exact: true })
          .boundingBox())!
        const rules = (await page
          .getByRole('region', { name: 'Repeating', exact: true })
          .boundingBox())!
        expect(rules.width).toBeCloseTo(due.width, 0)
        expect(rules.y).toBeCloseTo(due.y, 0)
        expect(rules.x).toBeGreaterThan(due.x + due.width)
        expect(rules.height).toBeCloseTo(due.height, 0)
        // Both end at the shell's bottom padding; nothing scrolls the page, only their lists.
        const padding = await page
          .locator('#main-content > div')
          .evaluate((shell) => Number.parseFloat(getComputedStyle(shell).paddingBottom))
        expect(Math.abs(due.y + due.height - (1000 - padding))).toBeLessThanOrEqual(1)
        expect(Math.abs(rules.y + rules.height - (1000 - padding))).toBeLessThanOrEqual(1)
        expect(
          await page.locator('main').evaluate((main) => main.scrollHeight - main.clientHeight)
        ).toBeLessThanOrEqual(1)
      }
    )
  }

  for (const width of [1920, 3440]) {
    readTest(
      `the docked detail keeps its place while rows scroll at ${width}px`,
      async ({ page, routeReads }) => {
        await page.setViewportSize({ width, height: 1080 })
        await page.goto(allAddress)
        const first = workspaceRowsFor()[0]!.id
        await expect(page.locator(`[data-transaction-detail="${first}"]`)).toBeVisible()
        await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
        await expect(page.getByRole('dialog')).toHaveCount(0)
        // The default record is shown without writing history.
        expect(new URL(page.url()).searchParams.has('selected')).toBe(false)
        await routeReads.wait()

        const dock = (await aside(page).boundingBox())!
        const list = (await listRegion(page).boundingBox())!
        // The dock column is clamp(420px, 26vw, 600px); the pane bleeds through the shell's right
        // padding to the window edge. The list takes the rest.
        const shellPadding = await page
          .locator('#main-content > div')
          .evaluate((shell) => Number.parseFloat(getComputedStyle(shell).paddingRight))
        expect(
          Math.abs(dock.width - Math.min(600, Math.max(420, width * 0.26)) - shellPadding)
        ).toBeLessThan(2)
        expect(Math.abs(dock.x + dock.width - width)).toBeLessThan(2)
        expect(dock.x).toBeGreaterThan(list.x + list.width)

        const filters = page.getByRole('search', { name: 'Transaction filters' })
        const filtersBefore = (await filters.boundingBox())!
        const firstRow = page.locator(`[data-transaction-row="${first}"]`)
        const rowBefore = (await firstRow.boundingBox())!
        const rows = page.locator('[data-transaction-rows]')
        await rows.hover()
        await page.mouse.wheel(0, 600)
        await expect.poll(() => rows.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
        expect(await aside(page).boundingBox()).toEqual(dock)
        expect(await filters.boundingBox()).toEqual(filtersBefore)
        expect((await firstRow.boundingBox())!.y).toBeLessThan(rowBefore.y)
        await expect(page.locator(`[data-transaction-detail="${first}"]`)).toBeVisible()

        // Choosing another record swaps the one inspector in place.
        const third = workspaceRowsFor()[2]!.id
        await page.locator(`[data-transaction-row="${third}"]`).click()
        await expect(page.locator(`[data-transaction-detail="${third}"]`)).toBeVisible()
        await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
        await expect(page.getByRole('dialog')).toHaveCount(0)
        expect(await aside(page).boundingBox()).toEqual(dock)
      }
    )
  }

  test('below 1920px the selected record is a sheet, never a second inspector', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 800 })
    await page.goto(allAddress)
    await expect(page.locator('[data-totals-count]')).toBeVisible()
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(0)
    await page.locator('[data-transaction-row]').first().click()
    await expect(page.getByRole('dialog', { name: 'Transaction', exact: true })).toBeVisible()
    await expect(page.getByRole('complementary', { name: 'Transaction', exact: true })).toHaveCount(
      0
    )
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
  })

  test('resizing across 1920px changes the presentation, not the selected record', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 1000 })
    await page.goto(`${allAddress}&selected=qa-txw-transfer`)
    await expect(page.getByRole('dialog', { name: 'Transaction', exact: true })).toBeVisible()

    await page.setViewportSize({ width: 1920, height: 1000 })
    await expect(
      page.getByRole('complementary', { name: 'Transaction', exact: true })
    ).toBeVisible()
    await expect(page.locator('[data-transaction-detail="qa-txw-transfer"]')).toBeVisible()
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(new URL(page.url()).searchParams.get('selected')).toBe('qa-txw-transfer')

    await page.setViewportSize({ width: 1366, height: 1000 })
    await expect(page.getByRole('dialog', { name: 'Transaction', exact: true })).toBeVisible()
    await expect(page.locator('[data-transaction-detail="qa-txw-transfer"]')).toBeVisible()
    await expect(page.locator('[data-transaction-detail]')).toHaveCount(1)
  })
})

test.describe('Transactions workspace at 320px', () => {
  test.beforeEach(async ({ page }) => {
    await cleanupWorkspace()
    await seedWorkspace()
    await seedWorkspaceRules()
    await page.setViewportSize({ width: 320, height: 640 })
  })

  test.afterEach(async () => {
    await cleanupWorkspace()
  })

  const horizontalOverflow = (page: Page) =>
    page.evaluate(() => ({
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      main:
        (document.querySelector('main')?.scrollWidth ?? 0) -
        (document.querySelector('main')?.clientWidth ?? 0),
    }))

  test('All and Upcoming do not scroll the page sideways', async ({ page }) => {
    await page.goto(`/transactions?search=${encodeURIComponent(WS)}`)
    await expect(totalsCount(page)).toHaveText('125 transactions')
    expect(await horizontalOverflow(page)).toEqual({ page: 0, main: 0 })

    await page.goto('/transactions?tab=upcoming')
    await expect(page.locator('#transactions-upcoming-panel dl')).toBeVisible()
    await expect(page.locator('#repeating header p')).toBeVisible()
    expect(await horizontalOverflow(page)).toEqual({ page: 0, main: 0 })
  })

  for (const { code, nav: navName } of [
    { code: 'en', nav: 'Mobile primary navigation' },
    { code: 'es', nav: 'Navegación principal móvil' },
  ]) {
    test(`the first record is inside the first screen and can be hit in ${code}`, async ({
      page,
    }) => {
      await page.addInitScript((language) => {
        localStorage.setItem('i18nextLng', language)
      }, code)
      await page.setViewportSize({ width: 320, height: 700 })
      await page.goto(`/transactions?search=${encodeURIComponent(WS)}`)
      await expect(page.locator('html')).toHaveAttribute('lang', code)
      await expect(page.locator('[data-totals-count]')).toBeVisible()
      const first = page.locator('[data-transaction-row]').first()
      await expect(first).toBeVisible()
      const row = (await first.boundingBox())!
      const nav = (await page.getByRole('navigation', { name: navName }).boundingBox())!
      expect(row.y).toBeGreaterThanOrEqual(0)
      // Above the bottom bar, without scrolling.
      expect(row.y + row.height).toBeLessThanOrEqual(nav.y)
      // Nothing (sticky bar, bottom bar, overlay) covers the row's centre.
      expect(
        await first.evaluate((element) => {
          const box = element.getBoundingClientRect()
          const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          return top !== null && element.closest('li')?.contains(top) === true
        })
      ).toBe(true)
    })
  }

  test('the three totals stack into full-width rows with the chart behind a button', async ({
    page,
  }) => {
    await page.goto(`/transactions?search=${encodeURIComponent(WS)}`)
    await expect(totalsCount(page)).toBeVisible()
    const region = page.getByRole('region', {
      name: 'Totals for the matching transactions',
      exact: true,
    })
    const tabs = await Promise.all(
      ['Spending', 'Income', 'Matching'].map(
        async (name) => (await totalsTab(page, name).boundingBox())!
      )
    )
    for (const [index, tab] of tabs.entries()) {
      expect(tab.x).toBeCloseTo(tabs[0]!.x, 0)
      expect(tab.width).toBeCloseTo(tabs[0]!.width, 0)
      if (index > 0)
        expect(tab.y).toBeGreaterThanOrEqual(tabs[index - 1]!.y + tabs[index - 1]!.height - 1)
    }
    const box = (await region.boundingBox())!
    expect(tabs[0]!.x + tabs[0]!.width).toBeLessThanOrEqual(box.x + box.width)
    // The chart opens on request; the toggle keeps a 44px target.
    const toggle = region.getByRole('button', { name: 'Show chart' })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await toggle.click()
    await expect(region.getByRole('button', { name: 'Hide chart' })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    expect(await horizontalOverflow(page)).toEqual({ page: 0, main: 0 })
  })

  test('phones reach the next page from the list header', async ({ page }) => {
    await page.goto(`/transactions?search=${encodeURIComponent(WS)}`)
    await expect(page.locator('[data-totals-count]')).toBeVisible()
    const quick = page.getByRole('navigation', { name: 'Previous and next page' })
    await expect(quick.getByRole('button', { name: 'Previous page' })).toBeDisabled()
    await quick.getByRole('button', { name: 'Next page' }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('2')
    await expect(quick.getByRole('button', { name: 'Previous page' })).toBeEnabled()
  })

  test('every filter but search folds behind a Filters button that counts what is active', async ({
    page,
  }) => {
    await page.goto(`/transactions?search=${encodeURIComponent(WS)}`)
    await expect(page.locator('[data-totals-count]')).toBeVisible()
    const toggle = page.getByRole('button', { name: /^Filters/ })
    await expect(page.getByRole('searchbox', { name: /^Search/ })).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    // Search is always on screen, so it is not counted.
    await expect(toggle).toHaveAccessibleName('Filters')
    for (const label of ['Type', 'Category', 'Account', 'Period']) {
      await expect(filterControl(page, label)).toHaveCount(0)
    }

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    for (const label of ['Type', 'Category', 'Account', 'Period']) {
      await expect(filterControl(page, label)).toBeVisible()
    }
    await filterControl(page, 'Type').selectOption('income')
    await expect(toggle).toHaveAccessibleName('Filters 1')
    expect(await horizontalOverflow(page)).toEqual({ page: 0, main: 0 })

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(filterControl(page, 'Type')).toHaveCount(0)
    // Folding the fields does not drop the filter.
    await expect(toggle).toHaveAccessibleName('Filters 1')
    expect(new URL(page.url()).searchParams.get('type')).toBe('income')
  })

  test('the editor and rule dialogs keep their footer reachable', async ({ page }) => {
    const reachable = async (dialog: Locator) => {
      const save = dialog.getByRole('button', { name: 'Save', exact: true })
      await save.scrollIntoViewIfNeeded()
      const box = (await save.boundingBox())!
      const viewport = page.viewportSize()!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
      const overflow = await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)
      expect(overflow).toBeLessThanOrEqual(1)
    }

    await page.goto(`/transactions?search=${encodeURIComponent(WS)}`)
    await expect(page.locator('[data-totals-count]')).toBeVisible()
    await page.getByRole('button', { name: 'New transaction', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Add Transaction', exact: true })
    await expect(editor).toBeVisible()
    await reachable(editor)
    await page.keyboard.press('Escape')
    await expect(editor).toHaveCount(0)

    await page.goto('/transactions?tab=upcoming')
    await expect(page.locator('#repeating header p')).toBeVisible()
    await page.getByRole('button', { name: `Edit ${WORKSPACE_RULES[0]!.name}` }).click()
    const rule = page.getByRole('dialog', { name: 'Edit Rule', exact: true })
    await expect(rule).toBeVisible()
    await reachable(rule)
  })

  test('the selected record fills the narrow screen and can be closed', async ({ page }) => {
    await page.goto(`/transactions?search=${encodeURIComponent(WS)}`)
    await expect(page.locator('[data-totals-count]')).toBeVisible()
    await page.locator('[data-transaction-row]').first().click()
    const sheet = transactionDetail(page)
    await expect(sheet).toBeVisible()
    const first = workspaceRowsFor()[0]!.id
    await expect(sheet.locator(`[data-transaction-detail="${first}"]`)).toBeVisible()
    await expect(sheet).toHaveAttribute('data-state', 'open')
    // Visibility does not mean the Sheet has finished sliding into the viewport.
    await sheet.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished))
    })
    const box = (await sheet.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(320)
    expect(box.width).toBeGreaterThanOrEqual(300)
    expect(
      await sheet.evaluate((element) => element.scrollWidth - element.clientWidth)
    ).toBeLessThanOrEqual(1)
    await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
  })
})
