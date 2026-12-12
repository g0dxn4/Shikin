import { expect, test, type Locator, type Page } from '@playwright/test'

const APPEARANCES = ['native-light', 'native-dark'] as const
type Appearance = (typeof APPEARANCES)[number]

/** Apply appearance in the document only — never persist through settings/storage. */
async function applyAppearance(page: Page, appearance: Appearance) {
  await page.evaluate((next) => {
    const root = document.documentElement
    root.dataset.appearance = next
    root.style.colorScheme = next === 'native-dark' ? 'dark' : 'light'
    root.classList.toggle('dark', next === 'native-dark')
  }, appearance)
  await expect(page.locator('html')).toHaveAttribute('data-appearance', appearance)
}

async function expectTranslucentScrim(page: Page) {
  const scrim = await page.evaluate(() => {
    // The viewport corner is outside the centered form and should hit the actual backdrop.
    const element = document.elementFromPoint(2, 2)
    if (!element) throw new Error('Expected a backdrop at the viewport corner')
    const { width, height } = element.getBoundingClientRect()
    const color = getComputedStyle(element).backgroundColor
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2d canvas context unavailable')
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
    return { r, g, b, alpha: a / 255, width, height, vw: innerWidth, vh: innerHeight }
  })

  expect(scrim.width).toBeGreaterThan(scrim.vw * 0.9)
  expect(scrim.height).toBeGreaterThan(scrim.vh * 0.9)
  expect(scrim.alpha).toBeGreaterThan(0)
  expect(scrim.alpha).toBeLessThan(1)
  expect(scrim.alpha).toBeCloseTo(0.35, 1)
  expect(scrim.r).toBeLessThan(40)
  expect(scrim.g).toBeLessThan(40)
  expect(scrim.b).toBeLessThan(40)
}

/** Overlays share one raised surface: the popover fill and the dialog shadow. */
async function expectRaisedSurface(container: Locator) {
  const surface = await container.evaluate((el) => {
    const style = getComputedStyle(el)
    const probe = document.createElement('div')
    probe.style.backgroundColor = 'var(--color-popover)'
    document.body.append(probe)
    const popover = getComputedStyle(probe).backgroundColor
    probe.remove()
    return { background: style.backgroundColor, popover, shadow: style.boxShadow }
  })
  expect(surface.background).toBe(surface.popover)
  expect(surface.shadow).not.toBe('none')
}

test.describe('dialog overlay', () => {
  test.use({ hasTouch: true })

  for (const appearance of APPEARANCES) {
    test(`Add Account overlay is translucent and contains and returns focus in ${appearance}`, async ({
      page,
      isMobile,
    }) => {
      await page.goto('/accounts')
      await expect(page.locator('[data-startup-state]')).toHaveAttribute('data-startup-state', 'ready')
      await applyAppearance(page, appearance)

      const main = page.getByRole('main', { includeHidden: true })
      // The toolbar action is first; the empty state can offer a second Add Account button.
      const trigger = main.getByRole('button', { name: 'Add Account', exact: true }).first()
      if (isMobile) await trigger.tap()
      else await trigger.click()

      const dialog = page.getByRole('dialog', { name: 'Add Account', exact: true })
      const name = dialog.getByRole('textbox', { name: 'Account Name', exact: true })
      const close = dialog.getByRole('button', { name: 'Close', exact: true })
      await expect(dialog.getByRole('heading', { name: 'Add Account', exact: true })).toBeVisible()
      await expect(name).toBeFocused()
      await expectRaisedSurface(dialog)
      await expectTranslucentScrim(page)
      // A modal can hide the page from assistive technology without removing its layout.
      await expect(main).toBeVisible()

      await page.keyboard.press('Shift+Tab')
      await expect(close).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(name).toBeFocused()

      if (isMobile) await close.tap()
      else await close.click()
      await expect(dialog).toHaveCount(0)
      await expect(trigger).toBeFocused()

      if (isMobile) await trigger.tap()
      else await trigger.click()
      await expect(name).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(trigger).toBeFocused()
      await trigger.click({ trial: true })
    })
  }
})
