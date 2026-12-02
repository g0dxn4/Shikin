import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { BottomNav, MobileHeader } from '../bottom-nav'
import { getNavigationLocation } from '../navigation-model'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) =>
      fallback ??
      ({
        'navigation.mobile': 'Mobile primary navigation',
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
  it('renders five places and leaves only Settings in the header', () => {
    renderMobile()

    const nav = screen.getByRole('navigation', { name: 'Mobile primary navigation' })
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'))
    ).toEqual(['/', '/transactions', '/accounts', '/budgets', '/reports'])
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument()

    const header = screen.getByRole('banner')
    expect(
      within(header)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'))
    ).toEqual(['/settings'])
    expect(within(header).getByRole('link', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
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

  it('identifies Accounts as the containing place on Investments without claiming the page', () => {
    renderMobile('/investments')

    expect(screen.getByRole('link', { name: 'Accounts' })).toHaveAttribute(
      'aria-current',
      'location'
    )
    expect(screen.getByRole('link', { name: 'Transactions' })).not.toHaveAttribute('aria-current')
  })

  it('marks Settings as the current page in the header', () => {
    renderMobile('/settings')

    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'Settings' })
    ).toHaveAttribute('aria-current', 'page')
  })
})
