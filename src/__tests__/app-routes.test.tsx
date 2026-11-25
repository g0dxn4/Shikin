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

describe('AppRoutes', () => {
  it.each(['/bills', '/bill-calendar'])(
    'replaces %s with the Transactions Upcoming tab',
    async (path) => {
      render(
        <MemoryRouter initialEntries={[path]}>
          <Suspense fallback={null}>
            <AppRoutes />
          </Suspense>
        </MemoryRouter>
      )
      const location = await screen.findByTestId('location')
      expect(location).toHaveTextContent('/transactions?tab=upcoming')
      expect(location).toHaveAttribute('data-navigation', 'REPLACE')
    }
  )
})
