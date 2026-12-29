import { test, expect, type Locator } from '@playwright/test'
import {
  assertGainLayoutHoldingFixtureAbsent,
  cleanupGainLayoutHoldingFixture,
  seedGainLayoutHoldingFixture,
} from './fixtures/gain-layout-holding'
import { executeE2eSql } from './fixtures/e2e-db'
import { totalsCount, transactionDetail } from './fixtures/transactions-workspace'

const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
  { width: 320, height: 480 },
] as const

async function expectInViewport(locator: Locator, viewport: { width: number; height: number }) {
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(-1)
  expect(box!.y).toBeGreaterThanOrEqual(-1)
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1)
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1)
}

async function expectNoHorizontalOverflow(locator: Locator) {
  const metrics = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return {
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      overflowX: getComputedStyle(element).overflowX,
      left: rect.left,
      right: rect.right,
    }
  })
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1)
  return metrics
}

test.describe('finance UI layout fixes', () => {
  for (const viewport of VIEWPORTS) {
    test(`holding dialog stays reachable at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      const fixture = await seedGainLayoutHoldingFixture()
      await page.setViewportSize(viewport)
      await page.goto(`/accounts?account=${encodeURIComponent(fixture.accountId)}`)
      await expect(page.locator('[data-startup-state]')).toHaveAttribute(
        'data-startup-state',
        'ready'
      )
      const holdings = page
        .getByRole('article', { name: fixture.accountName })
        .getByRole('region', { name: 'Holdings' })
      await holdings.getByRole('button', { name: 'Add holding' }).click()

      const dialog = page.getByRole('dialog', { name: 'Add holding' })
      await expect(dialog).toBeVisible()
      await expect
        .poll(async () =>
          dialog.evaluate((element) => {
            const style = getComputedStyle(element)
            return {
              overflowY: style.overflowY,
              focusInside: Boolean(element.contains(document.activeElement)),
            }
          })
        )
        .toMatchObject({
          overflowY: expect.stringMatching(/auto|scroll/),
          focusInside: true,
        })

      const geometry = await dialog.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return { top: rect.top, bottom: rect.bottom }
      })
      expect(geometry.top).toBeGreaterThanOrEqual(-1)
      expect(geometry.bottom).toBeLessThanOrEqual(viewport.height + 1)

      if (viewport.width === 320) {
        const currency = dialog.locator('#inv-currency')
        await currency.click()
        const list = page.getByRole('listbox')
        await expect(list).toBeVisible()
        await expectInViewport(list, viewport)
        await list.getByRole('option', { name: 'AUD', exact: true }).click()
        await expect(currency).toHaveText('AUD')
      }
      await expectInViewport(dialog.getByRole('button', { name: 'Close' }), viewport)
      await expectInViewport(dialog.getByRole('button', { name: 'Save' }), viewport)
    })

    test(`holding gain keeps full values inside the account pane at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      const fixture = await seedGainLayoutHoldingFixture()
      await page.setViewportSize(viewport)
      await page.goto(`/accounts?account=${encodeURIComponent(fixture.accountId)}`)
      await expect(page.locator('[data-startup-state]')).toHaveAttribute(
        'data-startup-state',
        'ready'
      )
      const pane = page.getByRole('article', { name: fixture.accountName })
      const holdings = pane.getByRole('region', { name: 'Holdings' })
      const row = holdings.getByTestId('holding-row')
      await expect(row).toHaveCount(1, { timeout: 15000 })

      for (const gain of [
        holdings.locator('[data-holdings-gain]'),
        row.locator('[data-holding-gain]'),
      ]) {
        await gain.scrollIntoViewIfNeeded()
        const gainText = (await gain.innerText()).replace(/\s+/g, '')
        expect(gainText).toContain(fixture.expectedGainText)
        expect(gainText).toContain(fixture.expectedPercentText)
        const [gainBox, sectionBox] = await Promise.all([
          gain.boundingBox(),
          holdings.boundingBox(),
        ])
        expect(gainBox).not.toBeNull()
        expect(sectionBox).not.toBeNull()
        expect(gainBox!.x + gainBox!.width).toBeLessThanOrEqual(
          sectionBox!.x + sectionBox!.width + 1
        )
      }
      await expect(holdings.locator('[data-holdings-gain]')).toHaveClass(/text-income/)
      await expectNoHorizontalOverflow(holdings)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
        )
      ).toBe(true)
    })
  }

  test.afterEach(async () => {
    await cleanupGainLayoutHoldingFixture()
  })

  test.afterAll(async () => {
    await cleanupGainLayoutHoldingFixture()
    await assertGainLayoutHoldingFixtureAbsent()
  })
})

const FUI_ACCOUNT = 'qa-fui-account'
const FUI_TRANSACTION = 'qa-fui-transaction'
const FUI_DESCRIPTION =
  'QA FUI legacy transaction with deliberately verbose description that must wrap inside the selected record and both nested dialogs'

async function cleanupFinanceUiFixture() {
  await executeE2eSql('DELETE FROM transactions WHERE id = ?', [FUI_TRANSACTION])
  await executeE2eSql('DELETE FROM account_balance_history WHERE account_id = ?', [FUI_ACCOUNT])
  await executeE2eSql('DELETE FROM accounts WHERE id = ?', [FUI_ACCOUNT])
}

/** One posted manual expense with no import identity: eligible to classify and to bind. */
async function seedFinanceUiFixture() {
  await cleanupFinanceUiFixture()
  const now = '2026-03-01T12:00:00.000Z'
  await executeE2eSql(
    `INSERT INTO accounts (id, name, type, currency, balance, is_archived, is_primary, account_mode, created_at, updated_at)
     VALUES (?, 'QA FUI Checking', 'checking', 'USD', 100000, 0, 0, 'transactional', ?, ?)`,
    [FUI_ACCOUNT, now, now]
  )
  await executeE2eSql(
    `INSERT INTO transactions (
      id, account_id, category_id, type, amount, currency, description, notes, status, source,
      date, tags, is_recurring, is_archived, ledger_treatment, reporting_treatment,
      transaction_kind, created_at, updated_at
    ) VALUES (?, ?, NULL, 'expense', 4321, 'USD', ?, NULL, 'posted', 'manual',
      '2026-03-01', '[]', 0, 0, 'normal', 'normal', 'standard', ?, ?)`,
    [FUI_TRANSACTION, FUI_ACCOUNT, FUI_DESCRIPTION, now, now]
  )
}

test.describe('finance nested dialog wrapping', () => {
  test.beforeEach(async () => {
    await seedFinanceUiFixture()
  })

  test.afterEach(async () => {
    await cleanupFinanceUiFixture()
  })

  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 480 },
  ] as const) {
    test(`classification and identity dialogs fit at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport)
      await page.goto('/transactions?search=QA%20FUI')
      await expect(page.locator('[data-startup-state]')).toHaveAttribute(
        'data-startup-state',
        'ready'
      )
      await expect(totalsCount(page)).toHaveText('1 transaction')

      await page.locator(`[data-transaction-row="${FUI_TRANSACTION}"]`).click()
      const detail = transactionDetail(page)
      const record = detail.locator(`[data-transaction-detail="${FUI_TRANSACTION}"]`)
      await expect(record.getByRole('heading', { name: FUI_DESCRIPTION })).toBeVisible()
      await expectNoHorizontalOverflow(detail)

      await record.getByRole('button', { name: 'Classify consumption' }).click()
      const classification = page.getByRole('dialog', { name: 'Classify consumption' })
      await expect(classification).toBeVisible()
      await expectNoHorizontalOverflow(classification)
      await expectInViewport(classification.getByRole('button', { name: 'Close' }), viewport)
      await expectInViewport(classification.getByRole('button', { name: 'Done' }), viewport)
      await page.keyboard.press('Escape')
      await expect(classification).toHaveCount(0)

      // Closing the nested dialog returns to the same selected record.
      await expect(record).toBeVisible()
      await record.getByRole('button', { name: 'Bind verified ID' }).click()
      const identity = page.getByRole('dialog', { name: 'Bind legacy import identity' })
      await expect(identity).toBeVisible()
      await expectNoHorizontalOverflow(identity)
      const source = identity.getByLabel('Source namespace')
      const external = identity.getByLabel('Exact external ID')
      await source.fill('qa-verified-bank-unbroken-source-namespace-layout-stress')
      await external.fill('QA-EXT-UNBROKENLONGEXTERNALIDENTIFIERLAYOUTSTRESS')
      expect(await source.inputValue()).toContain('unbroken-source-namespace')
      expect(await external.inputValue()).toContain('UNBROKENLONGEXTERNALIDENTIFIER')
      await expect(identity.getByRole('checkbox')).toBeEnabled()
      await expectNoHorizontalOverflow(identity)
      await expectInViewport(identity.getByRole('button', { name: 'Close' }), viewport)
      await expectInViewport(identity.getByRole('button', { name: 'Cancel' }), viewport)
      await expectInViewport(
        identity.getByRole('button', { name: 'Review identity binding' }),
        viewport
      )
    })
  }
})
