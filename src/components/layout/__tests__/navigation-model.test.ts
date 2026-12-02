import { describe, expect, it } from 'vitest'
import {
  getNavigationCurrent,
  getNavigationLocation,
  PRIMARY_PLACES,
  SETTINGS_PLACE,
} from '../navigation-model'

describe('navigation model', () => {
  it('lists the five places and Settings, and nothing else', () => {
    expect(PRIMARY_PLACES.map((place) => place.path)).toEqual([
      '/',
      '/transactions',
      '/accounts',
      '/budgets',
      '/reports',
    ])
    expect(SETTINGS_PLACE.path).toBe('/settings')
  })

  it('keeps Investments unlisted but inside Accounts', () => {
    const current = getNavigationLocation('/investments')
    expect(current).toMatchObject({
      page: { path: '/investments', fallbackLabel: 'Investments' },
      placePath: '/accounts',
    })
    expect(getNavigationCurrent('/investments', current)).toBe('page')
    expect(getNavigationCurrent('/accounts', current)).toBe('location')
    expect(getNavigationCurrent('/', current)).toBeUndefined()
  })

  it.each([
    '/goals',
    '/net-worth',
    '/spending-heatmap',
    '/categories',
    '/spending-insights',
    '/forecast',
    '/debt-payoff',
    '/receivables',
    '/extensions',
  ])('no longer knows the retired page %s', (path) => {
    expect(getNavigationLocation(path).page.path).toBe('/')
  })

  it('matches the router’s case-insensitive URLs and optional trailing slash', () => {
    const current = getNavigationLocation('/Accounts/')
    expect(getNavigationCurrent('/accounts', current)).toBe('page')
  })
})
