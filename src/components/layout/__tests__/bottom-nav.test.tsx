import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { BottomNav, MobileHeader } from '../bottom-nav'
import { getNavigationLocation } from '../navigation-model'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) =>
      fallback ??
      ({
        'navigation.mobile': 'Mobile primary navigation',
        'navigation.more': 'More pages',
        'actions.close': 'Close',
        'app.name': 'Shikin',
      }[key] ||
        key),
  }),
}))

function renderMobile(pathname = '/') {
  const current = getNavigationLocation(pathname)
  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <MobileHeader current={current} />
      <BottomNav current={current} />
    </MemoryRouter>
  )
}

describe('BottomNav', () => {
  it('renders five navigable places and keeps utility controls in the header', () => {
    renderMobile()

    const nav = screen.getByRole('navigation', { name: 'Mobile primary navigation' })
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'))
    ).toEqual(['/', '/transactions', '/accounts', '/budgets', '/reports'])
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()
    expect(within(nav).queryByRole('button', { name: 'More pages' })).not.toBeInTheDocument()

    const header = screen.getByRole('banner')
    expect(within(header).getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/settings'
    )
    expect(within(header).getByRole('button', { name: 'More pages' })).toBeInTheDocument()
    expect(header).toHaveTextContent('Shikin')
    expect(within(header).queryByRole('img')).not.toBeInTheDocument()
  })

  it('keeps every place label whole on one line', () => {
    renderMobile()

    const nav = screen.getByRole('navigation', { name: 'Mobile primary navigation' })
    expect(nav).toHaveClass('!grid-cols-[repeat(5,minmax(max-content,1fr))]')
    for (const link of within(nav).getAllByRole('link')) {
      expect(link).toHaveClass(
        '[&>span]:!whitespace-nowrap',
        '[&>span]:![overflow-wrap:normal]',
        '[&>span]:!hyphens-none'
      )
    }
  })

  it.each([
    ['/investments', 'Accounts'],
    ['/receivables', 'Accounts'],
    ['/forecast', 'Budgets'],
    ['/spending-insights', 'Reports'],
    ['/categories', 'Settings'],
  ])(
    'identifies the containing place on %s without claiming it is the current page',
    (path, name) => {
      renderMobile(path)

      expect(screen.getByRole('link', { name })).toHaveAttribute('aria-current', 'location')
      expect(screen.getByRole('link', { name: 'Transactions' })).not.toHaveAttribute('aria-current')
    }
  )

  it('exposes every secondary route without duplicating the five primary places or Settings', async () => {
    const user = userEvent.setup()
    renderMobile('/debt-payoff')
    await user.click(screen.getByRole('button', { name: 'More pages' }))

    const dialog = screen.getByRole('dialog', { name: 'More pages' })
    expect(
      within(dialog)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'))
    ).toEqual([
      '/investments',
      '/receivables',
      '/goals',
      '/debt-payoff',
      '/forecast',
      '/net-worth',
      '/spending-insights',
      '/spending-heatmap',
      '/categories',
      '/extensions',
    ])
    const debtPayoff = within(dialog).getByRole('link', { name: 'Debt Payoff' })
    expect(debtPayoff).toHaveAttribute('aria-current', 'page')
    expect(within(dialog).getByRole('region', { name: 'Settings' })).toContainElement(
      within(dialog).getByRole('link', { name: 'Extensions' })
    )
  })
})
