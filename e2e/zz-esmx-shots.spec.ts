// TEMPORARY screenshot harness for the es-MX number change. Not part of the suite; deleted after use.
import { expect, type Page } from '@playwright/test'
import { executeE2eSql } from './fixtures/e2e-db'
import { test } from './fixtures/route-read-settlement'
import { mockTauri } from './fixtures/tauri-mock'

const OUT = process.env.ESMX_SHOTS_DIR ?? '/tmp/shikin-esmx/after'
const ID = 'qa-esmx'
const now = '2026-11-01T12:00:00.000Z'

function day(offset: number) {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

async function seed() {
  await clean()
  await executeE2eSql(
    `INSERT INTO accounts (id, name, type, currency, balance, icon, color, is_archived, is_primary, account_mode, created_at, updated_at)
     VALUES (?, 'Banorte Nómina', 'checking', 'MXN', 15846918, NULL, '#276fd6', 0, 0, 'transactional', ?, ?),
            (?, 'Cuenta dólares', 'savings', 'USD', 940960, NULL, '#18783c', 0, 0, 'transactional', ?, ?),
            (?, 'Tarjeta Oro', 'credit_card', 'MXN', -1697605, NULL, '#b4372f', 0, 0, 'transactional', ?, ?)`,
    [`${ID}-mxn`, now, now, `${ID}-usd`, now, now, `${ID}-card`, now, now]
  )
  await executeE2eSql(
    `INSERT INTO categories (id, name, icon, color, type, sort_order, created_at)
     VALUES (?, 'Súper', 'shopping-cart', '#f97316', 'expense', 921, ?),
            (?, 'Sueldo', 'banknote', '#22c55e', 'income', 922, ?)`,
    [`${ID}-food`, now, `${ID}-pay`, now]
  )
  const rows: unknown[][] = []
  for (let index = 0; index < 40; index += 1) {
    const income = index % 8 === 0
    rows.push([
      `${ID}-tx-${String(index).padStart(3, '0')}`,
      index % 3 === 0 ? `${ID}-usd` : `${ID}-mxn`,
      income ? `${ID}-pay` : `${ID}-food`,
      income ? 'income' : 'expense',
      income ? 2450000 + index * 1013 : 18731 + index * 4127,
      index % 3 === 0 ? 'USD' : 'MXN',
      income ? `QA ES Nómina ${index}` : `QA ES Compra ${index}`,
      day(-index * 3),
      now,
      now,
    ])
  }
  await executeE2eSql(
    `INSERT INTO transactions (
       id, account_id, category_id, type, amount, currency, description,
       status, source, date, tags, is_recurring, is_archived, ledger_treatment,
       reporting_treatment, transaction_kind, created_at, updated_at
     ) VALUES ${rows
       .map(
         () =>
           "(?, ?, ?, ?, ?, ?, ?, 'posted', 'manual', ?, '[]', 0, 0, 'normal', 'normal', 'standard', ?, ?)"
       )
       .join(', ')}`,
    rows.flat()
  )
  await executeE2eSql(
    `INSERT INTO manual_exchange_rates (id, from_currency, to_currency, rate_decimal, effective_from, created_at)
     SELECT ?, 'MXN', 'USD', '0.0581', '2020-01-01', ?
     WHERE NOT EXISTS (SELECT 1 FROM manual_exchange_rates WHERE from_currency = 'MXN' AND to_currency = 'USD')`,
    [`${ID}-fx`, now]
  )
  await executeE2eSql(
    `INSERT INTO budgets (id, name, category_id, amount, currency, period)
     VALUES (?, 'QA ES Súper', ?, 1250000, 'MXN', 'monthly'),
            (?, 'QA ES Viajes', NULL, 940960, 'USD', 'monthly')`,
    [`${ID}-budget`, `${ID}-food`, `${ID}-budget-usd`]
  )
}

async function clean() {
  const owned = `${ID}%`
  await executeE2eSql('DELETE FROM budgets WHERE id LIKE ?', [owned])
  await executeE2eSql('DELETE FROM transaction_splits WHERE transaction_id LIKE ?', [owned])
  await executeE2eSql('DELETE FROM transactions WHERE id LIKE ? OR account_id LIKE ?', [
    owned,
    owned,
  ])
  await executeE2eSql('DELETE FROM account_balance_history WHERE account_id LIKE ?', [owned])
  await executeE2eSql('DELETE FROM accounts WHERE id LIKE ?', [owned])
  await executeE2eSql('DELETE FROM categories WHERE id LIKE ?', [owned])
}

async function appearance(page: Page, dark: boolean) {
  await page.evaluate((isDark) => {
    const root = document.documentElement
    root.dataset.appearance = isDark ? 'native-dark' : 'native-light'
    root.style.colorScheme = isDark ? 'dark' : 'light'
    root.classList.toggle('dark', isDark)
  }, dark)
  await page.waitForTimeout(400)
}

test.describe('esmx shots', () => {
  test.skip(({ isMobile }) => isMobile, 'desktop project only')
  test.beforeAll(seed)
  test.afterAll(clean)

  const views = [
    { name: 'accounts-320-dark', path: '/accounts', width: 320, height: 900, dark: true },
    { name: 'home-320-dark', path: '/', width: 320, height: 1400, dark: true },
    { name: 'budgets-320-dark', path: '/budgets', width: 320, height: 1200, dark: true },
    {
      name: 'transactions-1920-light',
      path: '/transactions',
      width: 1920,
      height: 1080,
      dark: false,
    },
  ]
  for (const view of views) {
    test(`esmx ${view.name}`, async ({ page, routeReads }) => {
      await mockTauri(page)
      await page.addInitScript(() => localStorage.setItem('i18nextLng', 'es'))
      await page.setViewportSize({ width: view.width, height: view.height })
      await page.goto(view.path)
      await routeReads.wait()
      await appearance(page, view.dark)
      await page.waitForTimeout(1200)
      await page.screenshot({ path: `${OUT}/${view.name}.png`, fullPage: true })
    })
  }

  test('esmx add transaction dialog', async ({ page, routeReads }) => {
    test.skip(!process.env.ESMX_DIALOG, 'after only')
    await mockTauri(page)
    await page.addInitScript(() => localStorage.setItem('i18nextLng', 'es'))
    await page.setViewportSize({ width: 1366, height: 900 })
    await page.goto('/transactions')
    await routeReads.wait()
    await appearance(page, false)
    await page
      .getByRole('button', { name: /Agregar transacción|Nueva transacción/i })
      .first()
      .click()
    const dialog = page.getByRole('dialog')
    const amount = dialog.getByRole('textbox', { name: /Monto/i }).first()
    await amount.pressSequentially('9,409.60', { delay: 30 })
    await page.screenshot({ path: `${OUT}/add-transaction-typing.png` })
    await amount.fill('12,5')
    await dialog.getByRole('textbox', { name: /Descripción/i }).fill('QA ES Prueba')
    await dialog
      .getByRole('button', { name: /Guardar|Agregar/i })
      .last()
      .click()
    await expect(dialog.getByRole('alert').first()).toBeVisible()
    await page.screenshot({ path: `${OUT}/add-transaction-rejected.png` })
  })
})
