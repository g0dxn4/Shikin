import { test, expect, type Locator } from '@playwright/test'

async function expectWholeWordsInOption(label: Locator) {
  const geometry = await label.evaluate((element) => {
    const text = element.firstChild
    const option = element.closest('button')
    const indicator = element.nextElementSibling
    if (!text?.textContent || !option || !indicator) {
      throw new Error('Expected a text label and check indicator inside the option')
    }

    const range = document.createRange()
    const words = []
    const pattern = /\S+/g
    for (let match = pattern.exec(text.textContent); match; match = pattern.exec(text.textContent)) {
      range.setStart(text, match.index)
      range.setEnd(text, match.index + match[0].length)
      words.push(
        Array.from(range.getClientRects(), ({ left, right, top, bottom }) => ({
          left,
          right,
          top,
          bottom,
        }))
      )
    }
    const bounds = option.getBoundingClientRect()
    const check = indicator.getBoundingClientRect()
    return {
      words,
      checkWidth: check.width,
      checkRight: check.right,
      textRight: Math.min(check.left, element.getBoundingClientRect().right),
      left: bounds.left,
      right: bounds.right,
      top: bounds.top,
      bottom: bounds.bottom,
      viewportWidth: document.documentElement.clientWidth,
    }
  })

  expect(geometry.left).toBeGreaterThanOrEqual(0)
  expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth)
  expect(geometry.checkWidth).toBeGreaterThan(0)
  expect(geometry.checkRight).toBeLessThanOrEqual(geometry.right)
  expect(geometry.words).toHaveLength(2)
  for (const word of geometry.words) {
    expect(word).toHaveLength(1)
    expect(word[0].left).toBeGreaterThanOrEqual(geometry.left)
    expect(word[0].right).toBeLessThanOrEqual(geometry.textRight)
    expect(word[0].top).toBeGreaterThanOrEqual(geometry.top)
    expect(word[0].bottom).toBeLessThanOrEqual(geometry.bottom)
  }
  return { wordTops: geometry.words.map(([word]) => word.top), checkWidth: geometry.checkWidth }
}

test.describe('Settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/settings')
    await page.waitForLoadState('networkidle')
  })

  test('shows one page of preferences instead of tab-swapped panels', async ({ page }) => {
    await expect(page.getByRole('tablist')).toHaveCount(0)
    for (const name of [
      'General',
      'Money',
      'Categories',
      'App & data',
      'Integrations & diagnostics',
    ]) {
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    }
    await expect(page.getByLabel('Language')).toBeVisible()
    await expect(page.getByRole('radiogroup', { name: 'Appearance', exact: true })).toBeVisible()
    await expect(page.getByLabel('Main currency')).toBeVisible()
    await expect(page.getByRole('button', { name: /Export Data/i })).toBeVisible()
  })

  test('native preview palettes stay fixed even when previewing a custom theme', async ({ page }) => {
    const appearance = page.getByRole('radiogroup', { name: 'Appearance', exact: true })
    const themes = [
      {
        name: 'Light',
        background: 'rgb(255, 255, 255)',
        sidebar: 'rgb(245, 245, 242)',
        card: 'rgb(255, 255, 255)',
        line: 'rgb(236, 236, 231)',
        active: 'rgb(111, 41, 174)',
        chart: 'rgb(32, 33, 36)',
      },
      {
        name: 'Dark',
        background: 'rgb(16, 16, 16)',
        sidebar: 'rgb(12, 12, 12)',
        card: 'rgb(28, 28, 28)',
        line: 'rgb(42, 42, 42)',
        active: 'rgb(148, 72, 216)',
        chart: 'rgb(244, 242, 236)',
      },
    ] as const

    const expectPalettes = async () => {
      for (const { name, background, sidebar, card, line, active, chart } of themes) {
        const preview = appearance
          .getByRole('radio', { name, exact: true })
          .locator('[data-appearance-preview]')
        await expect(preview).toBeVisible()
        await expect(preview).toHaveCSS('background-color', background)
        await expect(preview.locator('.appearance-preview-sidebar')).toHaveCSS(
          'background-color',
          sidebar
        )
        await expect(preview.locator('.appearance-preview-nav-active')).toHaveCSS(
          'background-color',
          active
        )
        const kpi = preview.locator('.appearance-preview-card')
        await expect(kpi).toHaveCSS('background-color', card)
        await expect(kpi).toHaveCSS('border-top-color', line)
        await expect(kpi.locator('polyline')).toHaveCSS('stroke', chart)
        const fills = await preview.evaluate((element) =>
          [element, ...element.querySelectorAll('*')].map((part) =>
            getComputedStyle(part).backgroundImage
          )
        )
        expect(fills.some((fill) => fill.includes('gradient('))).toBe(false)
      }
    }

    await expectPalettes()
    await page.getByText('Advanced custom appearance', { exact: true }).click()
    // A preset is applied as an unsaved draft, so this does not alter the shared test settings.
    await page
      .getByRole('region', { name: 'All custom themes', exact: true })
      .getByRole('button', { name: /^Harbor\b/ })
      .click()
    await expect(page.locator('html')).toHaveAttribute('data-appearance', 'custom')
    await expectPalettes()
  })

  test('the Saved custom label wraps whole words and leaves room for the check at 320px', async ({
    page,
  }) => {
    const appearance = page.getByRole('radiogroup', { name: 'Appearance', exact: true })
    const radios = appearance.getByRole('radio')
    await expect(radios).toHaveCount(3)

    for (const [width, rows] of [
      [640, 1],
      [320, 3],
    ]) {
      await page.setViewportSize({ width, height: 812 })
      const tops = await radios.evaluateAll((options) =>
        options.map((option) => option.getBoundingClientRect().top)
      )
      expect(new Set(tops).size).toBe(rows)
    }

    const custom = appearance.getByRole('radio', { name: 'Saved custom', exact: true })
    const label = custom.locator('[data-appearance-label]')
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const normal = await expectWholeWordsInOption(label)

    // Enlarge text enough to require a line break without changing the label or option width.
    await page.addStyleTag({ content: ':root { --text-xs: 2rem; }' })
    const enlarged = await expectWholeWordsInOption(label)
    expect(enlarged.wordTops[1]).toBeGreaterThan(enlarged.wordTops[0])
    expect(enlarged.checkWidth).toBeCloseTo(normal.checkWidth)
  })

  test('language selector offers English and Español', async ({ page }) => {
    const select = page.getByLabel('Language')
    await expect(select.locator('option', { hasText: 'English' })).toBeAttached()
    await expect(select.locator('option', { hasText: 'Español' })).toBeAttached()
  })

  test('manual rates open from a canonical link and keep an unsaved draft when closed', async ({
    page,
  }) => {
    await page.goto('/settings?section=money#manual-rates')
    await expect(page.locator('#manual-rates')).toHaveAttribute('open', '')
    await expect(page.locator('#manual-fx-form')).toBeVisible()
    await page.getByLabel('Exact decimal rate').fill('17.25')
    await page.locator('#manual-rates > summary').click()
    await expect(page.locator('#manual-rates')).not.toHaveAttribute('open', '')
    await page.locator('#manual-rates > summary').click()
    await expect(page.getByLabel('Exact decimal rate')).toHaveValue('17.25')
    await expect(page.getByRole('radiogroup', { name: 'Appearance', exact: true })).toBeVisible()
  })

  test('provider keys and diagnostics open via canonical links', async ({ page }) => {
    await page.goto('/settings?section=integrations#market-data')
    await expect(page.locator('#market-data')).toHaveAttribute('open', '')
    await expect(page.getByPlaceholder('Alpha Vantage API key')).toBeVisible()
    await expect(page.getByPlaceholder('Finnhub API key')).toBeVisible()
    await page.getByPlaceholder('Alpha Vantage API key').fill('unsaved')
    await page.locator('#market-data > summary').click()
    await page.locator('#market-data > summary').click()
    await expect(page.getByPlaceholder('Alpha Vantage API key')).toHaveValue('unsaved')

    await page.goto('/settings?section=integrations#data-identity')
    await expect(page.locator('#data-identity')).toHaveAttribute('open', '')
    await expect(page.getByRole('heading', { name: 'Data identity' }).last()).toBeVisible()
  })

  test('backup and main currency anchors remain accessible', async ({ page }) => {
    await page.goto('/settings?section=data#backups')
    await expect(page.getByRole('button', { name: /Import Data/i })).toBeVisible()
    await page.goto('/settings?section=money#main-currency')
    await expect(page.getByLabel('Main currency')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Save main currency' })).toBeVisible()
  })

  test('categories are managed in their own Settings section', async ({ page }) => {
    await page.goto('/settings?section=categories')
    const section = page.getByRole('region', { name: 'Categories', exact: true })
    await expect(section).toBeFocused()
    for (const name of ['Expense', 'Income', 'Transfer']) {
      await expect(section.getByRole('heading', { level: 3, name, exact: true })).toBeVisible()
    }
    await expect(section.getByRole('button', { name: 'Edit Food & Dining' })).toBeVisible()
    await expect(section.getByRole('button', { name: 'Delete Food & Dining' })).toBeVisible()

    await section.getByRole('button', { name: 'Add Category' }).click()
    const dialog = page.getByRole('dialog', { name: 'New Category' })
    await expect(dialog.getByLabel('Name')).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
  })
})
