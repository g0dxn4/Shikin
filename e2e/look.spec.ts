import { expect, type Page } from '@playwright/test'
import { executeE2eSql } from './fixtures/e2e-db'
import { test } from './fixtures/route-read-settlement'
import { sampleTextContrast } from './helpers/contrast'

/**
 * The C look on every route: light and dark, English and Spanish, phone to ultrawide.
 * Each slice runs its own routes with `--grep <route name>` (for example `--grep "look budgets"`).
 */

const ACCOUNT_ID = 'e2e-look-account'
const CARD_ID = 'e2e-look-card'
const INVESTMENT_ACCOUNT_ID = 'e2e-look-investment-account'
const HOLDING_ID = 'e2e-look-holding'
const QUOTE_ID = 'e2e-look-quote'
const INSTRUMENT_KEY = 'v1|stock|manual|E2E-LOOK||USD'
const BUDGET_ID = 'e2e-look-budget'

const ROUTES = [
  { name: 'home', path: '/', kpi: true },
  { name: 'transactions', path: '/transactions', kpi: true },
  { name: 'upcoming', path: '/transactions?tab=upcoming', kpi: false },
  { name: 'accounts', path: '/accounts', kpi: true },
  { name: 'account selection', path: `/accounts?account=${ACCOUNT_ID}`, kpi: false },
  { name: 'budgets', path: '/budgets', kpi: true },
  { name: 'budget selection', path: `/budgets?budget=${BUDGET_ID}`, kpi: false },
  { name: 'reports', path: '/reports', kpi: true },
  { name: 'goals', path: '/budgets?tab=goals', kpi: false },
  {
    name: 'investment account selection',
    path: `/accounts?account=${INVESTMENT_ACCOUNT_ID}`,
    kpi: false,
  },
  { name: 'net worth', path: '/reports?tab=net-worth', kpi: false },
  { name: 'spending heatmap', path: '/reports?tab=heatmap', kpi: false },
  { name: 'settings', path: '/settings', kpi: false },
  { name: 'categories', path: '/settings?section=categories', kpi: false },
] as const

const APPEARANCES = ['native-light', 'native-dark'] as const
const LANGUAGES = ['en', 'es'] as const
const VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
  { width: 3440, height: 1440 },
] as const
const KPI_VIEWPORTS = VIEWPORTS.filter((viewport) => viewport.width >= 1366)

type Appearance = (typeof APPEARANCES)[number]

async function seedSelections() {
  // Two account groups (Cash and bank, Credit cards) so the Accounts KPI has tabs to compare.
  await executeE2eSql(
    `INSERT OR REPLACE INTO accounts (id, name, type, currency, balance)
     VALUES (?, 'QA Look Checking', 'checking', 'USD', 254310),
            (?, 'QA Look Card', 'credit_card', 'USD', -2517)`,
    [ACCOUNT_ID, CARD_ID]
  )
  // An investment account whose pane carries one priced holding, quoted on the local day.
  const now = new Date()
  const quoteDate = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-')
  await executeE2eSql(
    `INSERT OR REPLACE INTO accounts (id, name, type, currency, balance, valuation_mode)
     VALUES (?, 'QA Look Brokerage', 'investment', 'USD', 120000, 'cash_plus_holdings')`,
    [INVESTMENT_ACCOUNT_ID]
  )
  await executeE2eSql(
    `INSERT OR REPLACE INTO investments (
       id, account_id, symbol, name, type, shares, avg_cost_basis, currency, notes,
       quantity_decimal, avg_cost_basis_decimal, cost_basis_known, instrument_key
     ) VALUES (?, ?, 'QALK', 'QA Look Index Fund', 'stock', 12, 9850, 'USD', NULL, '12', '98.50', 1, ?)`,
    [HOLDING_ID, INVESTMENT_ACCOUNT_ID, INSTRUMENT_KEY]
  )
  await executeE2eSql(
    `INSERT OR REPLACE INTO instrument_prices (
       id, instrument_key, asset_type, provider, instrument_id, exchange, quote_currency,
       unit_price_decimal, quote_date
     ) VALUES (?, ?, 'stock', 'manual', 'E2E-LOOK', '', 'USD', '104.25', ?)`,
    [QUOTE_ID, INSTRUMENT_KEY, quoteDate]
  )
  await executeE2eSql(
    `INSERT OR REPLACE INTO budgets (id, name, category_id, amount, currency, period)
     VALUES (?, 'QA Look Budget', NULL, 60000, 'USD', 'monthly')`,
    [BUDGET_ID]
  )
}

async function cleanSelections() {
  await executeE2eSql('DELETE FROM budgets WHERE id = ?', [BUDGET_ID])
  await executeE2eSql('DELETE FROM investments WHERE id = ?', [HOLDING_ID])
  await executeE2eSql('DELETE FROM instrument_prices WHERE id = ? OR instrument_key = ?', [
    QUOTE_ID,
    INSTRUMENT_KEY,
  ])
  await executeE2eSql('DELETE FROM account_balance_history WHERE account_id IN (?, ?, ?)', [
    ACCOUNT_ID,
    CARD_ID,
    INVESTMENT_ACCOUNT_ID,
  ])
  await executeE2eSql('DELETE FROM accounts WHERE id IN (?, ?, ?)', [
    ACCOUNT_ID,
    CARD_ID,
    INVESTMENT_ACCOUNT_ID,
  ])
}

/**
 * Document-only appearance, like overlay-appearance.spec: never persisted through settings.
 * Returns once the page shows the target theme's final colours: the canvas equals the target
 * token and no colour transition is still running (surfaces fade for ~150ms after the switch).
 */
async function applyAppearance(page: Page, appearance: Appearance) {
  await page.evaluate((next) => {
    const root = document.documentElement
    root.dataset.appearance = next
    root.style.colorScheme = next === 'native-dark' ? 'dark' : 'light'
    root.classList.toggle('dark', next === 'native-dark')
  }, appearance)
  await expect(page.locator('html')).toHaveAttribute('data-appearance', appearance)
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const probe = document.createElement('div')
          probe.style.backgroundColor = 'var(--color-background)'
          document.body.append(probe)
          const target = getComputedStyle(probe).backgroundColor
          probe.remove()
          // A transition that has just been created is still "pending" until the next frame.
          const running = document
            .getAnimations()
            .filter((animation) => animation instanceof CSSTransition)
            .filter(
              (animation) => animation.playState === 'running' || animation.playState === 'pending'
            ).length
          return {
            canvasSettled: getComputedStyle(document.body).backgroundColor === target,
            running,
          }
        }),
      { message: `the ${appearance} colours settle` }
    )
    .toEqual({ canvasSettled: true, running: 0 })
}

async function settleLayout(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport)
  // Two frames: one for the resize, one for container queries and ResizeObserver.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  )
  // Charts re-measure after a debounce: wait until every drawn chart matches its container.
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            [...document.querySelectorAll<SVGElement>('svg.recharts-surface')]
              .filter((svg) => svg.getClientRects().length > 0)
              .filter((svg) => {
                const box = svg.closest<HTMLElement>('.recharts-responsive-container')
                return (
                  box !== null &&
                  Math.abs(svg.getBoundingClientRect().width - box.getBoundingClientRect().width) >
                    1
                )
              }).length
        ),
      { message: 'every chart matches its container width' }
    )
    .toBe(0)
}

async function readLayoutFindings(page: Page) {
  return page.evaluate(() => {
    const visible = (element: Element) => element.getClientRects().length > 0

    const root = document.documentElement
    const overflow = root.scrollWidth - root.clientWidth

    const truncatedFigures = [
      ...document.querySelectorAll(
        '[data-kpi-figure], .metric-value, [class*="text-kpi"], [class*="text-hero"], [class*="text-panel-figure"]'
      ),
    ]
      .filter(
        (element) =>
          visible(element) &&
          element.clientWidth > 0 &&
          element.scrollWidth > element.clientWidth + 1
      )
      .map((element) => element.textContent?.trim() ?? '')

    // Words may wrap between lines; a single word must never be split across two lines.
    const brokenNavWords: string[] = []
    const range = document.createRange()
    for (const label of document.querySelectorAll('.rail-link > span, .bottom-nav-link > span')) {
      if (!visible(label)) continue
      const link = label.parentElement!.getBoundingClientRect()
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? ''
        for (const word of text.matchAll(/\S+/g)) {
          range.setStart(node, word.index)
          range.setEnd(node, word.index + word[0].length)
          const lines = new Set(
            [...range.getClientRects()]
              .filter((rect) => rect.width > 0)
              .map((rect) => Math.round(rect.top))
          )
          const box = range.getBoundingClientRect()
          if (lines.size > 1) brokenNavWords.push(`${word[0]} (split)`)
          if (box.left < link.left - 1 || box.right > link.right + 1) {
            brokenNavWords.push(`${word[0]} (outside its tab)`)
          }
        }
      }
    }

    const shadowedSections = [
      ...document.querySelectorAll(
        '.native-panel, .metric-strip, .metric-item, .native-inset, .native-pane, .native-row, .native-table-head, [data-kpi-chart]'
      ),
    ]
      .filter((element) => visible(element) && getComputedStyle(element).boxShadow !== 'none')
      .map((element) => element.className.toString().slice(0, 80))

    const toolbarRows = [...document.querySelectorAll('.page-toolbar')]
      .filter(visible)
      .map((bar) => {
        const tops = [
          ...bar.querySelectorAll(
            'button, a[href], input, select, [role="combobox"], [role="tab"], [role="search"]'
          ),
        ]
          .filter(visible)
          .map((control) => control.getBoundingClientRect().top)
          .sort((a, b) => a - b)
        let rows = 0
        let rowTop = Number.NEGATIVE_INFINITY
        for (const top of tops) {
          if (top > rowTop + 8) {
            rows += 1
            rowTop = top
          }
        }
        return rows
      })

    return { overflow, truncatedFigures, brokenNavWords, shadowedSections, toolbarRows }
  })
}

async function readKpiGeometry(page: Page) {
  return page.evaluate(() => {
    const px = (value: string) => Number.parseFloat(value)
    const bodySize = px(getComputedStyle(document.body).fontSize)
    return [...document.querySelectorAll<HTMLElement>('[data-kpi-chart]')]
      .filter((module) => module.getClientRects().length > 0)
      .map((module) => {
        const tablist = module.querySelector<HTMLElement>('[role="tablist"]')!
        const tabs = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')].map((tab) =>
          tab.getBoundingClientRect()
        )
        const panel = module.querySelector<HTMLElement>('[role="tabpanel"]')!
        const panelStyle = getComputedStyle(panel)
        const plot = panel.querySelector<SVGElement>('svg.recharts-surface')
        const parent = module.parentElement!
        const parentStyle = getComputedStyle(parent)
        const selectedFigure = tablist.querySelector('[aria-selected="true"] [data-kpi-figure]')
        const figureSize = selectedFigure
          ? Math.max(
              ...[selectedFigure, ...selectedFigure.querySelectorAll('*')].map((element) =>
                px(getComputedStyle(element).fontSize)
              )
            )
          : 0
        return {
          tabWidths: tabs.map((rect) => Math.round(rect.width)),
          tabTops: tabs.map((rect) => Math.round(rect.top)),
          tabBottoms: tabs.map((rect) => Math.round(rect.bottom)),
          tablistWidth: tablist.getBoundingClientRect().width,
          panelWidth: panel.getBoundingClientRect().width,
          panelContentWidth:
            panel.clientWidth - px(panelStyle.paddingLeft) - px(panelStyle.paddingRight),
          plotWidth: plot?.getBoundingClientRect().width ?? null,
          moduleWidth: module.getBoundingClientRect().width,
          columnWidth:
            parent.clientWidth - px(parentStyle.paddingLeft) - px(parentStyle.paddingRight),
          figureRatio: figureSize / bodySize,
          figureKind: selectedFigure?.getAttribute('data-kpi-figure') ?? null,
          figureText: selectedFigure?.textContent?.trim() ?? '',
          figureVisible: selectedFigure ? selectedFigure.getClientRects().length > 0 : false,
        }
      })
  })
}

const spread = (values: number[]) => Math.max(...values) - Math.min(...values)

test.describe('look', () => {
  test.skip(({ isMobile }) => isMobile, 'each test sets its own phone and desktop viewports')

  test.beforeAll(seedSelections)
  test.afterAll(cleanSelections)

  for (const route of ROUTES) {
    for (const appearance of APPEARANCES) {
      for (const language of LANGUAGES) {
        test(`look ${route.name} in ${appearance} ${language}`, async ({ page, routeReads }) => {
          await page.addInitScript((code) => {
            localStorage.setItem('i18nextLng', code)
          }, language)
          await page.setViewportSize(VIEWPORTS[1])
          await page.goto(route.path)
          // At 1366px the detail sheet lives outside the main route. Its monthly
          // table is rendered only after the selected budget's history arrives.
          const history =
            route.name === 'budget selection'
              ? page.locator(`[data-budget-pane="${BUDGET_ID}"]`).getByRole('table')
              : null
          if (history) await history.waitFor()
          await routeReads.wait()
          await expect(page.locator('html')).toHaveAttribute('lang', language)
          await applyAppearance(page, appearance)

          for (const viewport of VIEWPORTS) {
            await test.step(`${viewport.width}px`, async () => {
              await settleLayout(page, viewport)
              // Moving between sheet and dock can remount the detail.
              if (history) {
                await expect(history).toBeVisible()
                await routeReads.wait()
              }
              const findings = await readLayoutFindings(page)
              expect(findings.overflow, 'document scrolls sideways').toBeLessThanOrEqual(0)
              expect(findings.truncatedFigures, 'figures are clipped').toEqual([])
              expect(findings.brokenNavWords, 'rail or dock label breaks a word').toEqual([])
              expect(findings.shadowedSections, 'sections cast a shadow').toEqual([])
              if (viewport.width === 1366) {
                for (const rows of findings.toolbarRows) {
                  expect(rows, 'toolbar wraps past two lines').toBeLessThanOrEqual(2)
                }
              }
              expect(await sampleTextContrast(page), 'text below WCAG AA').toEqual([])
            })
          }
        })
      }
    }

    if (!route.kpi) continue

    test(`look ${route.name} KPI geometry`, async ({ page, routeReads }) => {
      await page.setViewportSize(KPI_VIEWPORTS[0])
      await page.goto(route.path)
      await routeReads.wait()

      for (const appearance of APPEARANCES) {
        await applyAppearance(page, appearance)
        for (const viewport of KPI_VIEWPORTS) {
          await test.step(`${appearance} ${viewport.width}px`, async () => {
            await settleLayout(page, viewport)
            const modules = await readKpiGeometry(page)
            expect(modules.length, 'the route shows its KPI module').toBeGreaterThan(0)
            for (const module of modules) {
              expect(module.tabWidths.length).toBeGreaterThanOrEqual(2)
              expect(spread(module.tabWidths), 'tabs share one width').toBeLessThanOrEqual(1)
              expect(spread(module.tabTops), 'tab tops align').toBeLessThanOrEqual(1)
              expect(spread(module.tabBottoms), 'tab bottoms align').toBeLessThanOrEqual(1)
              expect(Math.abs(module.panelWidth - module.tablistWidth)).toBeLessThanOrEqual(1)
              if (module.plotWidth !== null) {
                expect(module.plotWidth, 'plot fills the module').toBeGreaterThanOrEqual(
                  module.panelContentWidth - 1
                )
              }
              expect(
                Math.abs(module.moduleWidth - module.columnWidth),
                'module spans its column'
              ).toBeLessThanOrEqual(1)
              if (module.figureKind === 'figure') {
                expect(module.figureRatio, 'selected figure vs body size').toBeGreaterThanOrEqual(
                  1.8
                )
              } else {
                // "Nothing recorded" and the other placeholders are words, not figures: they are
                // sized as text, but they must be shown and readable.
                expect(module.figureVisible, 'the placeholder is visible').toBe(true)
                expect(module.figureText, 'the placeholder says something').not.toBe('')
                expect(await sampleTextContrast(page), 'text below WCAG AA').toEqual([])
              }
            }
          })
        }
      }
    })
  }
})
