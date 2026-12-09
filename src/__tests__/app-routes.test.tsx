import { render, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { MemoryRouter, Outlet, useLocation, useNavigationType } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '../App'

function LocationProbe() {
  const location = useLocation()
  return (
    <p data-testid="location" data-navigation={useNavigationType()}>
      {`${location.pathname}${location.search}`}
    </p>
  )
}

vi.mock('@/components/layout/app-shell', () => ({ AppShell: () => <Outlet /> }))
vi.mock('@/pages/transactions', () => ({ Transactions: LocationProbe }))
vi.mock('@/pages/dashboard', () => ({ Dashboard: LocationProbe }))
vi.mock('@/pages/accounts', () => ({ Accounts: LocationProbe }))
vi.mock('@/pages/budgets', () => ({ Budgets: LocationProbe }))
vi.mock('@/pages/reports', () => ({ ReportsPage: LocationProbe }))
vi.mock('@/pages/settings', () => ({ SettingsPage: LocationProbe }))

describe('AppRoutes', () => {
  it.each([
    ['/bills', '/transactions?tab=upcoming'],
    ['/bill-calendar', '/transactions?tab=upcoming'],
    ['/insights', '/reports'],
    ['/goals', '/budgets?tab=goals'],
    ['/net-worth', '/reports?tab=net-worth'],
    ['/spending-heatmap', '/reports?tab=heatmap'],
    ['/categories', '/settings?section=categories'],
    ['/spending-insights', '/reports'],
    ['/forecast', '/'],
    ['/debt-payoff', '/budgets'],
    ['/receivables', '/accounts'],
    ['/investments', '/accounts'],
    ['/extensions', '/settings'],
  ])('replaces the old address %s with %s', async (path, destination) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <Suspense fallback={null}>
          <AppRoutes />
        </Suspense>
      </MemoryRouter>
    )
    const location = await screen.findByTestId('location')
    expect(location.textContent).toBe(destination)
    expect(location).toHaveAttribute('data-navigation', 'REPLACE')
  })
})
