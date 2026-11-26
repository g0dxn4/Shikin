import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readRelatedTransactions } from '@/lib/transaction-related'

const mocks = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('@/lib/database', () => ({ query: mocks.query }))

describe('readRelatedTransactions', () => {
  beforeEach(() => {
    mocks.query.mockReset()
  })

  it('reads at most twenty other records with the same description and account, newest first', async () => {
    const rows = [{ id: 'r1', date: '2026-02-01', amount: 999, currency: 'USD', type: 'expense' }]
    mocks.query.mockResolvedValue(rows)

    await expect(
      readRelatedTransactions({ id: 'tx-1', account_id: 'acct', description: "Joe's Café" })
    ).resolves.toEqual(rows)
    const [sql, values] = mocks.query.mock.calls[0]
    expect(sql).toMatch(/t\.account_id = \$1/)
    expect(sql).toMatch(/t\.description = \$2/)
    expect(sql).toMatch(/t\.id <> \$3/)
    expect(sql).toMatch(/LIMIT \$4/)
    expect(sql).toMatch(/is_archived/)
    expect(sql).toMatch(/archived_transfer_mirror/)
    expect(sql).toMatch(/ORDER BY t\.date DESC/)
    expect(sql).not.toContain('Café')
    expect(values).toEqual(['acct', "Joe's Café", 'tx-1', 20])
  })

  it('does not read anything for a blank description', async () => {
    await expect(
      readRelatedTransactions({ id: 'tx-1', account_id: 'acct', description: '  ' })
    ).resolves.toEqual([])
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('propagates read failures to the caller', async () => {
    mocks.query.mockRejectedValue(new Error('locked'))
    await expect(
      readRelatedTransactions({ id: 'tx-1', account_id: 'acct', description: 'Coffee' })
    ).rejects.toThrow('locked')
  })
})
