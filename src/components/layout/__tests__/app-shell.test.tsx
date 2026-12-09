import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { AppShell } from '../app-shell'

let mockPathname = '/'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) =>
      fallback ?? (key === 'navigation.skipToContent' ? 'Skip to main content' : key),
  }),
}))

vi.mock('react-router', () => ({
  Outlet: () => <div data-testid="outlet">Outlet Content</div>,
  useLocation: () => ({ pathname: mockPathname }),
}))

vi.mock('../bottom-nav', () => ({
  BottomNav: () => <div data-testid="bottom-nav">Bottom Nav</div>,
  MobileHeader: () => <div data-testid="mobile-header">Mobile Header</div>,
}))
vi.mock('../sidebar', () => ({
  Sidebar: () => <div data-testid="sidebar">Sidebar</div>,
}))
vi.mock('@/components/ui/loading-spinner', () => ({
  LoadingSpinner: () => <div data-testid="loading-spinner">Loading...</div>,
}))

describe('AppShell', () => {
  beforeEach(() => {
    mockPathname = '/'
  })

  it('renders the shared shell, route heading, and outlet', () => {
    const { container } = render(<AppShell />)

    expect(container.firstElementChild).toHaveClass(
      'h-full',
      'min-h-0',
      'flex-1',
      'overflow-hidden'
    )
    expect(screen.getByTestId('sidebar')).toBeInTheDocument()
    expect(screen.getByTestId('bottom-nav')).toBeInTheDocument()
    expect(screen.getByTestId('mobile-header')).toBeInTheDocument()
    const heading = screen.getByRole('heading', { level: 1, name: 'Home' })
    expect(heading).toBeInTheDocument()
    expect(heading).toHaveClass('sr-only')
    expect(document.querySelector('.native-topbar')).not.toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveAccessibleName('Home')
    expect(screen.getByTestId('outlet')).toBeInTheDocument()
  })

  it('names the page without shell cross-page tabs on places and unlisted pages', () => {
    const { rerender } = render(<AppShell />)
    expect(document.querySelector('.native-topbar')).not.toBeInTheDocument()
    expect(document.querySelector('.native-subnav')).not.toBeInTheDocument()

    mockPathname = '/investments'
    rerender(<AppShell />)

    const heading = screen.getByRole('heading', { level: 1, name: 'Investments' })
    expect(heading).toHaveClass('sr-only')
    expect(document.querySelector('.native-subnav')).not.toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveAccessibleName('Investments')
  })

  it('keeps the skip link available before route focus moves to main', () => {
    render(<AppShell />)

    const skipLink = screen.getByRole('link', { name: 'Skip to main content' })
    expect(skipLink).toHaveAttribute('href', '#main-content')
    expect(screen.getByRole('main')).not.toHaveFocus()
    skipLink.click()
    expect(screen.getByRole('main')).toHaveFocus()
  })

  it('keeps the page scroller mounted, resetting and focusing it when the route changes', () => {
    const { rerender } = render(<AppShell />)
    const previousMain = document.getElementById('main-content')
    expect(previousMain).not.toBeNull()
    previousMain!.scrollTop = 480

    mockPathname = '/transactions'
    rerender(<AppShell />)

    const currentMain = document.getElementById('main-content')
    expect(currentMain).toBe(previousMain)
    expect(currentMain).toHaveProperty('scrollTop', 0)
    expect(currentMain).toHaveFocus()
  })
})
