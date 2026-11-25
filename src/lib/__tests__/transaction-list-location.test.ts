import { describe, expect, it } from 'vitest'
import {
  CLEARED_TRANSACTION_FILTERS,
  DEFAULT_TRANSACTION_LIST_LOCATION,
  canonicalTransactionListSearch,
  countActiveTransactionFilters,
  parseTransactionListLocation,
  serializeTransactionListLocation,
  withTransactionScope,
} from '@/lib/transaction-list-location'

describe('transaction list location', () => {
  it('defaults to all time, newest first, page 1 of 50, nothing selected', () => {
    expect(parseTransactionListLocation('')).toEqual(DEFAULT_TRANSACTION_LIST_LOCATION)
    expect(serializeTransactionListLocation(DEFAULT_TRANSACTION_LIST_LOCATION)).toBe('')
  })

  it('round-trips every owned field', () => {
    const search =
      'tab=upcoming&search=caf%C3%A9&type=income&account=a1&category=c1&dateFrom=2026-01-01&dateTo=2026-02-28&datePreset=this-year&status=pending&currency=EUR&reviewReason=staged&sort=amount&direction=asc&page=3&pageSize=100&selected=tx-9'
    const location = parseTransactionListLocation(search)
    expect(location).toEqual({
      tab: 'upcoming',
      search: 'café',
      type: 'income',
      account: 'a1',
      category: 'c1',
      dateFrom: '2026-01-01',
      dateTo: '2026-02-28',
      datePreset: 'this-year',
      status: 'pending',
      currency: 'EUR',
      reviewReason: 'staged',
      sort: 'amount',
      direction: 'asc',
      page: 3,
      pageSize: 100,
      selected: 'tx-9',
    })
    expect(parseTransactionListLocation(serializeTransactionListLocation(location))).toEqual(
      location
    )
  })

  it('translates retired view links', () => {
    expect(parseTransactionListLocation('view=review').reviewReason).toBe('all')
    expect(parseTransactionListLocation('view=review&reviewReason=pending').reviewReason).toBe(
      'pending'
    )
    expect(canonicalTransactionListSearch(new URLSearchParams('view=ledger&type=expense'))).toBe(
      'type=expense'
    )
    expect(canonicalTransactionListSearch(new URLSearchParams('view=timeline'))).toBe('')
  })

  it('drops impossible values so the address can be canonicalized', () => {
    const location = parseTransactionListLocation(
      'type=refund&status=x&sort=payee&direction=up&page=-2&pageSize=30&dateFrom=2026-02-30&dateTo=26-1-1&datePreset=custom&reviewReason=nope'
    )
    expect(location).toEqual(DEFAULT_TRANSACTION_LIST_LOCATION)
    expect(parseTransactionListLocation('page=1.5').page).toBe(1)
  })

  it('keeps the import action beside the list scope and ignores unknown parameters', () => {
    expect(
      canonicalTransactionListSearch(new URLSearchParams('action=import&type=expense'))
    ).toBeNull()
    expect(canonicalTransactionListSearch(new URLSearchParams('type=expense&utm=x'))).toBe(
      'type=expense'
    )
  })

  it('treats parameter order as already canonical', () => {
    expect(canonicalTransactionListSearch(new URLSearchParams('page=2&type=income'))).toBeNull()
  })

  it('omits only the active screen default page size', () => {
    expect(parseTransactionListLocation('', 25).pageSize).toBe(25)
    expect(parseTransactionListLocation('pageSize=50', 25).pageSize).toBe(50)
    expect(
      serializeTransactionListLocation(
        { ...DEFAULT_TRANSACTION_LIST_LOCATION, pageSize: 25 },
        undefined,
        25
      )
    ).toBe('')
    expect(
      serializeTransactionListLocation(
        { ...DEFAULT_TRANSACTION_LIST_LOCATION, pageSize: 50 },
        undefined,
        25
      )
    ).toBe('pageSize=50')
    expect(canonicalTransactionListSearch(new URLSearchParams('pageSize=25'), 25)).toBe('')
    expect(canonicalTransactionListSearch(new URLSearchParams('pageSize=50'), 25)).toBeNull()
    expect(canonicalTransactionListSearch(new URLSearchParams('pageSize=25'))).toBeNull()
  })

  it('restarts paging and selection when the scope changes', () => {
    const location = { ...DEFAULT_TRANSACTION_LIST_LOCATION, page: 4, selected: 'tx-1' }
    expect(withTransactionScope(location, { type: 'expense' })).toMatchObject({
      type: 'expense',
      page: 1,
      selected: null,
    })
  })

  it('counts and clears every filter but keeps sort, size, and tab', () => {
    const location = parseTransactionListLocation(
      'search=a&type=income&account=x&category=y&dateFrom=2026-01-01&status=posted&currency=EUR&reviewReason=all&sort=amount&pageSize=25'
    )
    expect(countActiveTransactionFilters(location)).toBe(8)
    const cleared = withTransactionScope(location, CLEARED_TRANSACTION_FILTERS)
    expect(countActiveTransactionFilters(cleared)).toBe(0)
    expect(serializeTransactionListLocation(cleared)).toBe('sort=amount&pageSize=25')
  })
})
