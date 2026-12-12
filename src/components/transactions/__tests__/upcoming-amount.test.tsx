import { cleanup, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { UpcomingAmount } from '@/components/transactions/upcoming-amount'

function amount(locale: string, currency: string, kind: 'income' | 'expense', centavos = 21_900) {
  const { container } = render(
    <UpcomingAmount
      item={{ amountCentavos: centavos, currency, kind, settled: false }}
      locale={locale}
      unavailableLabel="Unavailable"
    />
  )
  const visible = container.cloneNode(true) as HTMLElement
  visible.querySelectorAll('.sr-only').forEach((node) => node.remove())
  return visible.textContent
}

describe('UpcomingAmount', () => {
  it('writes one currency marker and a true minus in English', () => {
    expect(amount('en', 'MXN', 'expense')).toBe('\u2212MX$219.00')
    expect(amount('en', 'EUR', 'expense', 6_500)).toBe('\u2212€65.00')
  })

  it('writes the Spanish code once, after the figure', () => {
    expect(amount('es', 'MXN', 'expense')).toBe('\u2212219.00\u00a0MXN')
  })

  it('keeps the code for screen readers behind a bare symbol, never in Spanish', () => {
    amount('en', 'USD', 'expense')
    expect(document.querySelector('.sr-only')).toHaveTextContent('USD')
    expect(document.body).toHaveTextContent('\u2212$219.00USD')
    cleanup()
    amount('es', 'USD', 'expense')
    expect(document.querySelector('.sr-only')).toBeNull()
  })

  it('signs income with a plus and keeps an asset code single', () => {
    expect(amount('en', 'MXN', 'income')).toBe('+MX$219.00')
    expect(amount('en', 'USDT', 'expense', 1_234)).toBe('\u221212.34 USDT')
  })
})
