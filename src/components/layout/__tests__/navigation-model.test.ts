import { describe, expect, it } from 'vitest'
import {
  getNavigationCurrent,
  getNavigationLocation,
  PRIMARY_PLACES,
  SECONDARY_SECTIONS,
  SETTINGS_PLACE,
} from '../navigation-model'

const EXPECTED_ROUTES = [
  '/',
  '/transactions',
  '/accounts',
  '/investments',
  '/receivables',
  '/budgets',
  '/goals',
  '/bills',
  '/bill-calendar',
  '/debt-payoff',
  '/forecast',
  '/reports',
  '/net-worth',
  '/spending-insights',
  '/spending-heatmap',
  '/settings',
  '/categories',
  '/extensions',
]

describe('navigation model', () => {
  it('lists every production route exactly once without promoting secondary pages', () => {
    expect(PRIMARY_PLACES.map((place) => place.path)).toEqual([
      '/',
      '/transactions',
      '/accounts',
      '/budgets',
      '/reports',
    ])
    expect(SETTINGS_PLACE.path).toBe('/settings')
    const visiblePaths = [
      ...PRIMARY_PLACES.map((place) => place.path),
      SETTINGS_PLACE.path,
      ...SECONDARY_SECTIONS.flatMap((place) => place.pages.map((page) => page.path)),
    ]
    expect(visiblePaths.sort()).toEqual([...EXPECTED_ROUTES].sort())
  })

  it.each([
    ['/investments', '/accounts', 'Investments'],
    ['/receivables', '/accounts', 'Receivables'],
    ['/bill-calendar', '/budgets', 'Bill calendar'],
    ['/forecast', '/budgets', 'Forecast'],
    ['/net-worth', '/reports', 'Net Worth'],
    ['/spending-heatmap', '/reports', 'Heatmap'],
    ['/categories', '/settings', 'Categories'],
    ['/extensions', '/settings', 'Extensions'],
  ])('resolves %s to its page and containing place', (path, placePath, label) => {
    const current = getNavigationLocation(path)
    expect(current).toMatchObject({ page: { path, fallbackLabel: label }, placePath })
    expect(getNavigationCurrent(path, current)).toBe('page')
    expect(getNavigationCurrent(placePath, current)).toBe('location')
    expect(getNavigationCurrent('/', current)).toBeUndefined()
  })

  it('matches the router’s case-insensitive URLs and optional trailing slash', () => {
    const current = getNavigationLocation('/Accounts/')
    expect(getNavigationCurrent('/accounts', current)).toBe('page')
  })
})
