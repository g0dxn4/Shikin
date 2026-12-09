import { describe, expect, it } from 'vitest'
import { getCurrentPlace, PRIMARY_PLACES, SETTINGS_PLACE } from '../navigation-model'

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

  it.each([
    '/investments',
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
    expect(getCurrentPlace(path).path).toBe('/')
  })

  it('matches the router’s case-insensitive URLs and optional trailing slash', () => {
    expect(getCurrentPlace('/Accounts/').path).toBe('/accounts')
  })
})
