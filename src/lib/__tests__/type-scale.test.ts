import { afterEach, describe, expect, it } from 'vitest'
import { axisLabelWidth, readAxisFontSize } from '../type-scale'

describe('type scale runtime reads', () => {
  afterEach(() => {
    document.documentElement.style.cssText = ''
  })

  it('falls back to the 13px axis floor when no stylesheet defines the token', () => {
    expect(readAxisFontSize()).toBe(13)
  })

  it('resolves rem tokens against the root font size, including a zoomed root', () => {
    const root = document.documentElement
    root.style.setProperty('--text-axis', '0.875rem')
    root.style.fontSize = '16px'
    expect(readAxisFontSize()).toBe(14)

    root.style.setProperty('--text-axis', '0.8125rem')
    root.style.fontSize = '20px'
    expect(readAxisFontSize()).toBeCloseTo(16.25, 5)
  })

  it('accepts pixel tokens and ignores unusable values', () => {
    const root = document.documentElement
    root.style.setProperty('--text-axis', '14px')
    expect(readAxisFontSize()).toBe(14)

    root.style.setProperty('--text-axis', 'clamp(12px, 1vw, 14px)')
    expect(readAxisFontSize()).toBe(13)
  })

  it('sizes axis labels from the longest label at the given font size', () => {
    expect(axisLabelWidth([], 13)).toBe(0)
    expect(axisLabelWidth(['$0', 'MX$1,250,000'], 13)).toBe(Math.ceil(12 * 13 * 0.6))
    expect(axisLabelWidth(['MX$1,250,000'], 12)).toBeLessThan(axisLabelWidth(['MX$1,250,000'], 13))
  })
})
