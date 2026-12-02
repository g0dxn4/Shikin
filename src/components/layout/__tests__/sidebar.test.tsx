import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { getNavigationLocation } from '../navigation-model'
import { Sidebar } from '../sidebar'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) =>
      fallback ??
      ({
        'navigation.primary': 'Primary navigation',
        'navigation.main': 'Main navigation',
        'navigation.more': 'More pages',
        'app.name': 'Shikin',
      }[key] ||
        key),
  }),
}))

function renderSidebar(pathname = '/') {
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <Sidebar current={getNavigationLocation(pathname)} />
    </MemoryRouter>
  )
}

describe('Sidebar', () => {
  it('shows only the five direct places in main navigation and keeps Settings separate', () => {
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
    expect(within(sidebar).queryByRole('link', { name: 'Investments' })).not.toBeInTheDocument()
    expect(within(sidebar).queryByRole('button', { name: /appearance/i })).not.toBeInTheDocument()
  })

  it('marks the containing place as a location and the secondary page as current', async () => {
    const user = userEvent.setup()
    renderSidebar('/categories')

    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'aria-current',
      'location'
    )
    expect(screen.getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current')

    const more = screen.getByRole('button', { name: 'More pages' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    more.focus()
    await user.keyboard('{Enter}')

    const dialog = screen.getByRole('dialog', { name: 'More pages' })
    const settings = within(dialog).getByRole('region', { name: 'Settings' })
    expect(within(settings).getByRole('link', { name: 'Categories' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(more).toHaveFocus())
  })
})
