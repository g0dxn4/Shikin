import { test, expect } from '@playwright/test'
import { mockTauri } from './fixtures/tauri-mock'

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
    await page.getByRole('button', { name: 'Más páginas' }).click()
    const more = page.getByRole('dialog', { name: 'Más páginas' })
    await expect(more.getByRole('link', { name: 'Inversiones' })).toBeVisible()
    await more.getByRole('button', { name: 'Cerrar' }).click()
    await expect(more).toHaveCount(0)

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
