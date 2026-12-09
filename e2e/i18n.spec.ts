import { test, expect } from '@playwright/test'
import { executeE2eSql } from './fixtures/e2e-db'
import { mockTauri } from './fixtures/tauri-mock'
import {
  WORKSPACE_RULES,
  WS,
  cleanupWorkspace,
  filterControl,
  openMonthlyEstimate,
  showFilters,
  seedWorkspace,
  seedWorkspaceRules,
  totalsCount,
  totalsTab,
  transactionDetail,
  workspaceFigures,
} from './fixtures/transactions-workspace'

test.describe('i18n', () => {
  test.beforeEach(async ({ page }) => {
    await mockTauri(page)
  })

  test('default language is English', async ({ page }) => {
    await page.goto('/transactions')
    await page.waitForLoadState('networkidle')

    await expect(page.getByRole('heading', { level: 1, name: 'Transactions' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })

  test('switching to Spanish translates the frame and destinations', async ({ page, isMobile }) => {
    await page.goto('/settings')
    await page.waitForLoadState('networkidle')

    // Change language to Spanish
    await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('es')

    const nav = page.getByRole('navigation', {
      name: isMobile ? 'Navegación principal móvil' : 'Navegación principal',
    })
    await expect(nav.getByRole('link', { name: 'Inicio' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Configuración' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    await expect(page.getByRole('button', { name: 'Más páginas' })).toHaveCount(0)

    const accountId = 'e2e-i18n-investment-account'
    await executeE2eSql(
      `INSERT INTO accounts (id, name, type, currency, balance, valuation_mode)
       VALUES (?, ?, 'investment', 'USD', 0, 'cash_plus_holdings')`,
      [accountId, 'Cuenta de inversión']
    )
    try {
      await nav.getByRole('link', { name: 'Cuentas', exact: true }).click()
      await expect(page).toHaveURL('/accounts')
      await page.getByRole('link', { name: 'Cuenta de inversión', exact: true }).click()
      const holdings = page
        .getByRole('article', { name: 'Cuenta de inversión' })
        .getByRole('region', { name: 'Inversiones', exact: true })
      await expect(holdings.getByRole('button', { name: 'Agregar inversión' })).toBeVisible()
      await expect(holdings).toContainText('Esta cuenta aún no tiene inversiones.')
      await page.keyboard.press('Escape')
    } finally {
      await executeE2eSql('DELETE FROM account_balance_history WHERE account_id = ?', [accountId])
      await executeE2eSql('DELETE FROM accounts WHERE id = ?', [accountId])
    }

    await nav.getByRole('link', { name: 'Transacciones' }).click()
    await expect(page).toHaveURL('/transactions')
    await page.waitForLoadState('networkidle')

    await expect(page.getByRole('heading', { level: 1, name: 'Transacciones' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')
  })

  test('Spanish persists across navigation', async ({ page }) => {
    await page.goto('/settings')
    await page.waitForLoadState('networkidle')

    // Switch to Spanish
    await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('es')

    // Navigate to transactions page
    await page.goto('/transactions')
    await page.waitForLoadState('networkidle')

    // Page heading should be in Spanish
    await expect(page.getByRole('heading', { level: 1, name: 'Transacciones' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')
  })

  test('switching back to English works', async ({ page }) => {
    await page.goto('/settings')
    await page.waitForLoadState('networkidle')

    // Switch to Spanish first
    await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('es')
    await expect(page.getByRole('heading', { level: 1, name: 'Preferencias' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')

    // Switch back to English
    await page.getByRole('combobox', { name: 'Idioma', exact: true }).selectOption('en')
    await expect(page.getByRole('heading', { level: 1, name: 'Preferences' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  })

  test('Spanish html lang persists across reload', async ({ page }) => {
    await page.goto('/settings')
    await page.waitForLoadState('networkidle')

    await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('es')
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')

    await page.reload()
    await page.waitForLoadState('networkidle')

    await expect(page.locator('html')).toHaveAttribute('lang', 'es')
    await expect(page.getByRole('heading', { level: 1, name: 'Preferencias' })).toBeVisible()
    await expect(page.locator('#language-select')).toHaveValue('es')
  })

  test('regional Spanish cache resolves heading, html lang, and select', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('i18nextLng', 'es-MX')
    })
    await page.goto('/settings')
    await page.waitForLoadState('networkidle')

    await expect(page.getByRole('heading', { level: 1, name: 'Preferencias' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')
    await expect(page.locator('#language-select')).toHaveValue('es')
  })

  test('unsupported language cache falls back to English heading, html lang, and select', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('i18nextLng', 'fr')
    })
    await page.goto('/settings')
    await page.waitForLoadState('networkidle')

    await expect(page.getByRole('heading', { level: 1, name: 'Preferences' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('#language-select')).toHaveValue('en')
  })
})

const WORKSPACE_COPY = [
  {
    code: 'en',
    title: 'Transactions',
    tablist: 'Transactions workspace',
    tabs: ['All', 'Upcoming'],
    list: 'Transactions',
    count: (n: number) => `${n} transactions`,
    totals: ['Spending', 'Income', 'Matching'],
    pointer: (n: number) => `${n} transactions need classifying — ask the assistant.`,
    show: 'Show them',
    range: (from: number, to: number, total: number) => `${from}–${to} of ${total} transactions`,
    pager: 'Transaction pages',
    next: 'Next page',
    search: 'Search',
    filters: ['Type', 'Category', 'Account', 'Period'],
    moreFilters: 'More filters',
    sort: 'Sort',
    rows: 'Rows',
    moreActions: 'More actions',
    importFile: 'Import a bank file',
    detail: 'Transaction',
    corrections: 'Quick corrections',
    edit: 'Edit Transaction',
    due: 'Due schedule',
    counts: 'Unsettled items by due date',
    countLabels: ['Overdue', 'Next 7 days', '8–30 days'],
    dueList: 'Due in the next 30 days',
    showMore: 'Show 10 more',
    shown: '10 of 21',
    rules: 'Repeating',
    summary: '5 active · 0 paused',
    editRule: (name: string) => `Edit ${name}`,
    pauseRule: (name: string) => `Pause ${name}`,
    addRule: 'Add rule',
    estimate: 'Monthly cost estimate',
    phoneFilters: 'Filters',
    newTransaction: 'New transaction',
    newLabel: 'New',
    perMonth: /a month$/,
    basis: /^From 5 active repeating expenses/,
  },
  {
    code: 'es',
    title: 'Transacciones',
    tablist: 'Espacio de transacciones',
    tabs: ['Todas', 'Próximas'],
    list: 'Transacciones',
    count: (n: number) => `${n} transacciones`,
    totals: ['Gastos', 'Ingresos', 'Coincidentes'],
    pointer: (n: number) => `${n} transacciones necesitan clasificación: pídeselo al asistente.`,
    show: 'Mostrarlas',
    range: (from: number, to: number, total: number) => `${from}–${to} de ${total} transacciones`,
    pager: 'Páginas de transacciones',
    next: 'Página siguiente',
    search: 'Buscar',
    filters: ['Tipo', 'Categoría', 'Cuenta', 'Periodo'],
    moreFilters: 'Más filtros',
    sort: 'Ordenar',
    rows: 'Filas',
    moreActions: 'Más acciones',
    importFile: 'Importar un archivo bancario',
    detail: 'Transacción',
    corrections: 'Correcciones rápidas',
    edit: 'Editar Transaccion',
    due: 'Calendario de vencimientos',
    counts: 'Pendientes por fecha de vencimiento',
    countLabels: ['Vencidos', 'Próximos 7 días', '8–30 días'],
    dueList: 'Vencen en los próximos 30 días',
    showMore: 'Mostrar 10 más',
    shown: '10 de 21',
    rules: 'Recurrentes',
    summary: '5 activas · 0 en pausa',
    editRule: (name: string) => `Editar ${name}`,
    pauseRule: (name: string) => `Pausar ${name}`,
    addRule: 'Agregar regla',
    estimate: 'Costo mensual estimado',
    phoneFilters: 'Filtros',
    newTransaction: 'Nueva transacción',
    newLabel: 'Nueva',
    perMonth: /al mes$/,
    basis: /^A partir de 5 gastos recurrentes activos/,
  },
] as const

for (const copy of WORKSPACE_COPY) {
  test.describe(`Transactions workspace in ${copy.code}`, () => {
    test.beforeEach(async ({ page }) => {
      await mockTauri(page)
      await cleanupWorkspace()
      await seedWorkspace()
      await seedWorkspaceRules()
      await page.addInitScript((code) => {
        localStorage.setItem('i18nextLng', code)
      }, copy.code)
    })

    test.afterEach(async () => {
      await cleanupWorkspace()
    })

    test('the populated All list, totals, pager and detail are fully translated', async ({
      page,
    }) => {
      const figures = workspaceFigures()
      await page.goto(`/transactions?search=${encodeURIComponent(WS)}&pageSize=50`)
      await expect(page.locator('html')).toHaveAttribute('lang', copy.code)
      await expect(totalsCount(page)).toHaveText(copy.count(figures.count))
      await expect(page.getByRole('heading', { level: 1, name: copy.title })).toBeVisible()
      const add = page.getByRole('button', { name: copy.newTransaction, exact: true })
      await expect(add).toHaveText(copy.newLabel)

      const tabs = page.getByRole('tablist', { name: copy.tablist })
      await expect(tabs.getByRole('tab')).toHaveText([...copy.tabs])
      await expect(page.getByRole('region', { name: copy.list, exact: true })).toBeVisible()
      await expect(page.locator('[data-totals-modules]').getByRole('tab')).toHaveText(
        copy.totals.map((label) => new RegExp(`^${label}`))
      )
      for (const label of copy.totals) await expect(totalsTab(page, label)).toBeVisible()
      await expect(page.getByTestId('classification-pointer')).toContainText(
        copy.pointer(figures.unclassified)
      )
      await expect(page.getByTestId('classification-pointer')).toContainText(copy.show)
      await expect(page.getByText(copy.range(1, 50, figures.count))).toBeVisible()
      await expect(
        page.getByRole('navigation', { name: copy.pager }).getByRole('button', {
          name: copy.next,
        })
      ).toBeVisible()

      await expect(
        page.getByRole('searchbox', { name: new RegExp(`^${copy.search}`) })
      ).toHaveValue(WS)
      await showFilters(page, copy.phoneFilters)
      for (const label of [...copy.filters, copy.sort, copy.rows]) {
        await expect(filterControl(page, label)).toBeVisible()
      }
      await expect(page.getByRole('button', { name: copy.moreFilters })).toBeVisible()
      const more = page.getByRole('button', { name: copy.moreActions, exact: true })
      await more.click()
      await expect(
        more.locator('..').getByRole('button', { name: copy.importFile, exact: true })
      ).toBeVisible()
      await page.keyboard.press('Escape')

      await page.locator('[data-transaction-row]').first().click()
      const detail = transactionDetail(page, copy.detail)
      await expect(detail.getByRole('region', { name: copy.corrections })).toBeVisible()
      await expect(detail.getByRole('button', { name: copy.edit })).toBeVisible()
    })

    test('the populated Upcoming schedule and repeating rules are fully translated', async ({
      page,
    }) => {
      await page.goto('/transactions?tab=upcoming')
      const panel = page.locator('#transactions-upcoming-panel')
      await expect(panel.locator('dl')).toBeVisible()
      await expect(panel.getByRole('heading', { level: 2, name: copy.due })).toBeVisible()
      const counts = panel.getByLabel(copy.counts)
      await expect(counts.locator('dt')).toHaveText([...copy.countLabels])
      await expect(counts.locator('dd:first-of-type')).toHaveText(['0', '5', '16'])
      await expect(panel.getByRole('list', { name: copy.dueList }).locator('li')).toHaveCount(10)
      await expect(panel.getByRole('button', { name: copy.showMore })).toBeVisible()
      await expect(panel.getByText(copy.shown, { exact: true })).toBeVisible()

      await expect(panel.getByRole('heading', { level: 2, name: copy.rules })).toBeVisible()
      await expect(panel.getByText(copy.summary)).toBeVisible()
      const rule = WORKSPACE_RULES[0]!
      await expect(panel.getByRole('button', { name: copy.editRule(rule.name) })).toBeVisible()
      await expect(panel.getByRole('button', { name: copy.pauseRule(rule.name) })).toBeVisible()
      await expect(panel.getByRole('button', { name: copy.addRule })).toBeVisible()
      await openMonthlyEstimate(page, panel, copy.estimate)
      await expect(panel.getByText(copy.perMonth)).toBeVisible()
      await expect(panel.getByText(copy.basis)).toBeVisible()
    })
  })
}
