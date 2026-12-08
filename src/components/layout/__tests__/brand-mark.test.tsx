import { afterEach, describe, expect, it } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { applyNativeAppearance, applyTheme, defaultTheme } from '@/lib/theme'
import { BrandMark } from '../brand-mark'

const NEAR_BLACK = '#0E0D10'
const CREAM = '#FBF9F4'

function shownVersion() {
  const logo = screen.getByRole('img', { name: 'Shikin' })
  const paths = logo.querySelectorAll('path')
  return {
    tile: logo.querySelector(`rect[fill="${NEAR_BLACK}"]`) !== null,
    ribbon: paths[paths.length - 1].getAttribute('fill'),
  }
}

afterEach(() => applyNativeAppearance('native-light'))

describe('BrandMark', () => {
  it('shows the bare ring with a near-black ribbon on light themes and the dark tile on dark ones', async () => {
    applyNativeAppearance('native-light')
    render(<BrandMark label="Shikin" />)
    expect(shownVersion()).toEqual({ tile: false, ribbon: NEAR_BLACK })

    await act(async () => applyNativeAppearance('native-dark'))
    expect(shownVersion()).toEqual({ tile: true, ribbon: CREAM })

    // A custom theme's rail is its surface: a light page with a dark surface gets the dark tile.
    await act(async () =>
      applyTheme({ ...defaultTheme, background: '#FAFAF7', surface: '#18181C' })
    )
    expect(shownVersion()).toEqual({ tile: true, ribbon: CREAM })

    await act(async () =>
      applyTheme({ ...defaultTheme, background: '#0B0B0C', surface: '#F4F2EC' })
    )
    expect(shownVersion()).toEqual({ tile: false, ribbon: NEAR_BLACK })
  })
})
