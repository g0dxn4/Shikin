import { describe, expect, it } from 'vitest'
import { formatCompactChartMoney } from '@/components/dashboard/chart-money'

describe('formatCompactChartMoney', () => {
  it('converts centavos before applying compact currency notation', () => {
    expect(formatCompactChartMoney(123_456, 'USD', 'en-US')).toBe('$1.2K')
    expect(formatCompactChartMoney(12_345, 'USD', 'en-US')).toBe('$123.5')
  })

  it('writes Spanish axis labels Mexican style with the ISO code after the figure', () => {
    expect(formatCompactChartMoney(-1_250_000, 'EUR', 'es-ES')).toBe('-12.5\u00a0k\u00a0EUR')
    expect(formatCompactChartMoney(16_500_000, 'MXN', 'es')).toBe('165\u00a0k\u00a0MXN')
    expect(formatCompactChartMoney(16_500_000, 'USD', 'es-MX')).not.toContain('$')
  })

  it('does not round a centavo value as though it were a major-currency value', () => {
    expect(formatCompactChartMoney(100_000_000, 'USD', 'en-US')).toBe('$1M')
  })
})
