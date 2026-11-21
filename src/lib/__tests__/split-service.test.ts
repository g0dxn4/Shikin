import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/database', () => {
  const query = vi.fn()
  const execute = vi.fn()
  return {
    query,
    execute,
    withTransaction: vi.fn(
      async (fn: (tx: { query: typeof query; execute: typeof execute }) => Promise<unknown>) =>
        fn({ query, execute })
    ),
  }
})

vi.mock('@/lib/ulid', () => ({
  generateId: vi.fn().mockReturnValue('01SPLIT00000000000000000000'),
}))

import { query, execute } from '@/lib/database'
import {
  createSplits,
  getSplits,
  deleteSplits,
  isSplit,
  getSplitCategoryMembership,
} from '../split-service'

const mockQuery = vi.mocked(query)
const mockExecute = vi.mocked(execute)

describe('split-service', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql === 'SELECT * FROM transactions')
        return [
          {
            id: 'tx1',
            type: 'expense',
            amount: 10000,
            currency: 'USD',
            description: 'Synthetic',
          },
        ]
      if (sql === 'SELECT * FROM transaction_splits') return []
      if (sql === 'SELECT * FROM transaction_consumption_classifications') return []
      if (sql.includes('COALESCE(SUM(amount)')) return [{ total: 0 }]
      if (sql.includes('FROM categories')) return [{ type: 'expense' }]
      if (sql.includes('FROM subcategories')) return [{ id: 'subcategory' }]
      return []
    })
  })

  describe('createSplits', () => {
    it('creates splits when amounts sum to total', async () => {
      mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 0 })

      await createSplits(
        'tx1',
        [
          { categoryId: 'cat1', amount: 3000 },
          { categoryId: 'cat2', amount: 7000 },
        ],
        10000
      )

      // First call: DELETE existing splits, then 2 INSERTs
      expect(mockExecute).toHaveBeenCalledWith(
        'DELETE FROM transaction_splits WHERE transaction_id = ?',
        ['tx1']
      )
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO transaction_splits'),
        expect.arrayContaining(['01SPLIT00000000000000000000', 'tx1', 'cat1', null, 3000, null])
      )
      expect(mockExecute).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO transaction_splits'),
        expect.arrayContaining(['01SPLIT00000000000000000000', 'tx1', 'cat2', null, 7000, null])
      )
    })

    it('throws when split amounts do not sum to total', async () => {
      await expect(
        createSplits(
          'tx1',
          [
            { categoryId: 'cat1', amount: 3000 },
            { categoryId: 'cat2', amount: 5000 },
          ],
          10000
        )
      ).rejects.toThrow('Positive safe split amounts must equal the transaction total.')
    })

    it('passes subcategoryId and notes when provided', async () => {
      mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 0 })

      await createSplits(
        'tx1',
        [
          { categoryId: 'cat1', subcategoryId: 'sub1', amount: 5000, notes: 'Half' },
          { categoryId: 'cat2', amount: 5000 },
        ],
        10000
      )

      const insertCalls = mockExecute.mock.calls.filter(
        (c) => typeof c[0] === 'string' && c[0].includes('INSERT')
      )
      expect(insertCalls[0][1]).toContain('sub1')
      expect(insertCalls[0][1]).toContain('Half')
    })

    it('deletes existing splits before creating new ones', async () => {
      mockExecute.mockResolvedValue({ rowsAffected: 1, lastInsertId: 0 })

      await createSplits(
        'tx1',
        [
          { categoryId: 'cat1', amount: 6000 },
          { categoryId: 'cat2', amount: 4000 },
        ],
        10000
      )

      // Delete should be called first
      expect(mockExecute.mock.calls[0][0]).toContain('DELETE FROM transaction_splits')
    })
  })

  describe('getSplits', () => {
    it('returns splits with joined category names', async () => {
      const mockSplits = [
        {
          id: 's1',
          transaction_id: 'tx1',
          category_id: 'cat1',
          subcategory_id: null,
          amount: 5000,
          notes: null,
          created_at: '',
          category_name: 'Food',
          category_color: '#f00',
          subcategory_name: null,
        },
      ]
      mockQuery.mockResolvedValueOnce(mockSplits)

      const result = await getSplits('tx1')
      expect(result).toEqual(mockSplits)
      expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('LEFT JOIN categories'), [
        'tx1',
      ])
    })

    it('returns empty array when no splits exist', async () => {
      mockQuery.mockResolvedValueOnce([])
      const result = await getSplits('tx-none')
      expect(result).toEqual([])
    })
  })

  describe('getSplitCategoryMembership', () => {
    it('groups category membership by transaction without losing duplicate rows', async () => {
      mockQuery.mockResolvedValueOnce([
        { transaction_id: 'tx1', category_id: 'cat1' },
        { transaction_id: 'tx1', category_id: 'cat2' },
        { transaction_id: 'tx1', category_id: 'cat1' },
        { transaction_id: 'tx2', category_id: null },
      ])

      const result = await getSplitCategoryMembership()

      expect(result.get('tx1')).toEqual(new Set(['cat1', 'cat2']))
      expect(result.get('tx2')).toEqual(new Set())
    })
  })

  describe('deleteSplits', () => {
    it('removes all splits for a transaction', async () => {
      mockExecute.mockResolvedValue({ rowsAffected: 2, lastInsertId: 0 })
      await deleteSplits('tx1')
      expect(mockExecute).toHaveBeenCalledWith(
        'DELETE FROM transaction_splits WHERE transaction_id = ?',
        ['tx1']
      )
    })
  })

  describe('isSplit', () => {
    it('returns true when splits exist', async () => {
      mockQuery.mockResolvedValueOnce([{ count: 3 }])
      const result = await isSplit('tx1')
      expect(result).toBe(true)
    })

    it('returns false when no splits exist', async () => {
      mockQuery.mockResolvedValueOnce([{ count: 0 }])
      const result = await isSplit('tx1')
      expect(result).toBe(false)
    })

    it('returns false when query returns empty', async () => {
      mockQuery.mockResolvedValueOnce([])
      const result = await isSplit('tx1')
      expect(result).toBe(false)
    })
  })
})
