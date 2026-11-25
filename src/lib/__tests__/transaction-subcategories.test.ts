import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readTransactionSubcategories } from '@/lib/transaction-subcategories'

const mocks = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('@/lib/database', () => ({ query: mocks.query }))

describe('readTransactionSubcategories', () => {
  beforeEach(() => {
    mocks.query.mockReset()
  })

  it('filters by category in SQL with a positional parameter', async () => {
    mocks.query.mockResolvedValue([{ id: 'sub-1', name: 'Coffee shops' }])

    await expect(readTransactionSubcategories('food')).resolves.toEqual([
      { id: 'sub-1', name: 'Coffee shops' },
    ])
    const [sql, values] = mocks.query.mock.calls[0]
    expect(sql).toMatch(/WHERE category_id = \$1/)
    expect(sql).not.toContain('food')
    expect(values).toEqual(['food'])
  })

  it('propagates read failures to the caller', async () => {
    mocks.query.mockRejectedValue(new Error('locked'))
    await expect(readTransactionSubcategories('food')).rejects.toThrow('locked')
  })
})
