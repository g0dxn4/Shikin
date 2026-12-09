import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { getCurrentPlace } from '../navigation-model'
import { Sidebar } from '../sidebar'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) =>
      fallback ??
      ({
        'navigation.primary': 'Primary navigation',
        'navigation.main': 'Main navigation',
        'app.name': 'Shikin',
      }[key] ||
        key),
  }),
}))

function renderSidebar(pathname = '/') {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <Sidebar current={getCurrentPlace(pathname)} />
    </MemoryRouter>
  )
}

describe('Sidebar', () => {
  it('shows the five places and Settings, with no More pages menu', () => {
    renderSidebar()

    const sidebar = screen.getByRole('complementary', { name: 'Primary navigation' })
    expect(within(sidebar).getByRole('img', { name: 'Shikin' })).toBeInTheDocument()
    const mainNav = within(sidebar).getByRole('navigation', { name: 'Main navigation' })
    expect(
      within(mainNav)
        .getAllByRole('link')
        .map((link) => link.textContent)
    ).toEqual(['Home', 'Transactions', 'Accounts', 'Budgets', 'Reports'])
    expect(within(mainNav).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(within(mainNav).queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()
    expect(within(sidebar).getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/settings'
    )
    expect(within(sidebar).getAllByRole('link')).toHaveLength(6)
    expect(within(sidebar).queryByRole('button')).not.toBeInTheDocument()
  })

  it('marks only the place whose page is open as current', () => {
    renderSidebar('/accounts')

    expect(screen.getByRole('link', { name: 'Accounts' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current')
    expect(screen.queryByRole('link', { name: 'Investments' })).not.toBeInTheDocument()
  })
})
