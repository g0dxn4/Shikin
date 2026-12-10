import { describe, it, expect } from 'vitest'
import {
  toCentavos,
  fromCentavos,
  formatMoney,
  formatNativeMoney,
  addMoney,
  subtractMoney,
} from '../money'

describe('money utilities', () => {
  describe('toCentavos', () => {
    it('converts whole numbers', () => {
      expect(toCentavos(10)).toBe(1000)
    })

    it('converts decimals', () => {
      expect(toCentavos(12.5)).toBe(1250)
    })

    it('rounds to nearest centavo', () => {
      expect(toCentavos(10.999)).toBe(1100)
    })

    it('handles zero', () => {
      expect(toCentavos(0)).toBe(0)
    })

    it('handles negative amounts', () => {
      expect(toCentavos(-5.5)).toBe(-550)
    })
  })

  describe('fromCentavos', () => {
    it('converts to decimal', () => {
      expect(fromCentavos(1250)).toBe(12.5)
    })

    it('handles zero', () => {
      expect(fromCentavos(0)).toBe(0)
    })

    it('handles negative', () => {
      expect(fromCentavos(-550)).toBe(-5.5)
    })
  })

  describe('formatMoney', () => {
    it('formats USD', () => {
      expect(formatMoney(1250, 'USD', 'en-US')).toBe('$12.50')
    })

    it('formats negative amounts', () => {
      expect(formatMoney(-1250, 'USD', 'en-US')).toBe('-$12.50')
    })

    it('formats zero', () => {
      expect(formatMoney(0, 'USD', 'en-US')).toBe('$0.00')
    })

    it('formats EUR', () => {
      const result = formatMoney(1250, 'EUR', 'en-US')
      expect(result).toContain('12.50')
    })

    it('writes Spanish amounts Mexican style with the ISO code after the figure', () => {
      for (const spanish of ['es', 'es-ES', 'es-MX']) {
        expect(formatMoney(940960, 'USD', spanish)).toBe('9,409.60\u00a0USD')
        expect(formatMoney(15846918, 'MXN', spanish)).toBe('158,469.18\u00a0MXN')
        expect(formatMoney(-1697605, 'MXN', spanish)).toBe('-16,976.05\u00a0MXN')
      }
    })

    it('keeps stored fractions in zero-decimal currencies', () => {
      expect(formatMoney(1234, 'JPY', 'en-US')).toBe('¥12.34')
      expect(formatMoney(49, 'JPY', 'en-US')).toBe('¥0.49')
      expect(formatMoney(-1234, 'JPY', 'en-US')).toBe('-¥12.34')
      expect(formatMoney(123400, 'JPY', 'en-US')).toBe('¥1,234')
      expect(formatMoney(1234, 'JPY', 'es-MX')).toBe('12.34\u00a0JPY')
    })

    it('renders asset codes without Intl currency style instead of throwing', () => {
      expect(formatMoney(1201, 'USDT', 'en-US')).toBe('12.01 USDT')
      expect(formatMoney(-1201, 'USDT', 'es-ES')).toBe('-12.01 USDT')
      expect(formatMoney(1200, 'USDT', 'en-US')).toBe('12.00 USDT')
    })

    it('keeps English amounts as they were', () => {
      expect(formatMoney(940960, 'USD', 'en')).toBe('$9,409.60')
      expect(formatMoney(15846918, 'MXN', 'en')).toBe('MX$158,469.18')
    })
  })

  describe('formatNativeMoney', () => {
    it('keeps standard formatting and only adds precision when currency defaults lose cents', () => {
      expect(formatNativeMoney(1200, 'JPY', 'en-US')).toBe('¥12')
      expect(formatNativeMoney(1201, 'JPY', 'en-US')).toBe('¥12.01')
      expect(formatNativeMoney(1201, 'KWD', 'en-US')).toBe(formatMoney(1201, 'KWD', 'en-US'))
      expect(formatNativeMoney(1201, 'EUR', 'es-MX')).toBe(formatMoney(1201, 'EUR', 'es-MX'))
    })

    it('preserves asset codes and exact safe-integer centavos', () => {
      expect(formatNativeMoney(-1201, 'USDT', 'en-US')).toBe('-12.01 USDT')
      expect(formatNativeMoney(1201, 'USDT', 'es-ES')).toBe('12.01 USDT')
      expect(formatNativeMoney(Number.MAX_SAFE_INTEGER, 'USDT', 'en-US')).toBe(
        '90,071,992,547,409.91 USDT'
      )
    })
  })

  describe('addMoney', () => {
    it('adds two amounts', () => {
      expect(addMoney(1000, 250)).toBe(1250)
    })
  })

  describe('subtractMoney', () => {
    it('subtracts two amounts', () => {
      expect(subtractMoney(1250, 250)).toBe(1000)
    })
  })
})
