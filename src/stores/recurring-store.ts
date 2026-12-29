import { create } from 'zustand'
import {
  query,
  withTransaction,
  materializeRecurringTransactionsBrowser,
  type TransactionClient,
} from '@/lib/database'
import { getErrorMessage } from '@/lib/errors'
import { invalidateTransactionPage } from '@/lib/transaction-query-events'
import { isTauri } from '@/lib/runtime'
import { generateId } from '@/lib/ulid'
import { toCentavos } from '@/lib/money'
import {
  APPLY_RECURRING_BALANCE_SQL,
  assertRecurringBalanceApplied,
  planRecurringOccurrence,
  RECORDED_RECURRING_OCCURRENCES_SQL,
  recurringOccurrenceFailureMessage,
  resolveRecurringRuleAnchor,
  UNSUPPORTED_RECURRING_TRANSFER,
  validateRecurringOccurrences,
  validateRecurringRuleWrite,
  type RecordedRecurringOccurrence,
  type RecurringOccurrenceRule,
} from '@shikin/finance-core'
import { useAccountStore } from './account-store'
import { useTransactionStore } from './transaction-store'
import type { RecurringRule } from '@/types/database'
import type { TransactionType, RecurringFrequency } from '@/types/common'
import dayjs from 'dayjs'

export interface RecurringRuleWithDetails extends RecurringRule {
  account_name?: string | null
  /** 0 active, 1 archived, null when the rule's account no longer exists. */
  account_is_archived?: number | null
  /** The rule's account mode; null when the account no longer exists. Only transactional accounts can post. */
  account_mode?: string | null
  category_name?: string
  category_color?: string
}

export interface RecurringRuleFormData {
  description: string
  amount: number
  type: TransactionType
  frequency: RecurringFrequency
  nextDate: string
  endDate: string | null
  accountId: string
  toAccountId: string | null
  categoryId: string | null
  subcategoryId: string | null
  tags: string
  notes: string | null
  anchorKind?: 'fixed_day' | 'end_of_month'
}

/** Every rule with its account and category labels; the store and the schedule read share it. */
export const RECURRING_RULES_SQL = `SELECT r.*, a.name as account_name,
        CASE WHEN a.id IS NULL THEN NULL ELSE COALESCE(a.is_archived, 0) END as account_is_archived,
        a.account_mode as account_mode,
        c.name as category_name, c.color as category_color
  FROM recurring_rules r
  LEFT JOIN accounts a ON r.account_id = a.id
  LEFT JOIN categories c ON r.category_id = c.id
 ORDER BY r.active DESC, r.next_date ASC`

interface RecurringState {
  rules: RecurringRuleWithDetails[]
  isLoading: boolean
  fetchError: string | null
  error: string | null
  refreshWarning: string | null
  /** Counts committed rule edits here, so schedules read elsewhere know to read again. */
  revision: number
  fetch: () => Promise<void>
  create: (data: RecurringRuleFormData) => Promise<void>
  update: (id: string, data: RecurringRuleFormData) => Promise<void>
  /**
   * Deletes a rule and unlinks (never deletes) the transactions it created. Only the exact
   * stored rule the user reviewed goes: one changed or removed elsewhere since is refused whole.
   */
  remove: (reviewed: RecurringRuleWithDetails) => Promise<void>
  toggleActive: (id: string) => Promise<void>
  getById: (id: string) => RecurringRuleWithDetails | undefined
  materializeTransactions: () => Promise<number>
}

/** A rule's deletion was refused because it is no longer the rule the user reviewed. */
export class RecurringRuleStaleError extends Error {
  constructor(
    readonly reason: 'changed' | 'missing',
    readonly ruleId: string
  ) {
    super(
      reason === 'missing'
        ? `Recurring rule ${ruleId} no longer exists.`
        : `Recurring rule ${ruleId} changed after it was reviewed. Nothing was deleted.`
    )
    this.name = 'RecurringRuleStaleError'
  }
}

function advanceShortRecurringDate(date: string, frequency: string): string | undefined {
  const d = dayjs(date)
  switch (frequency) {
    case 'daily':
      return d.add(1, 'day').format('YYYY-MM-DD')
    case 'weekly':
      return d.add(7, 'day').format('YYYY-MM-DD')
    case 'biweekly':
      return d.add(14, 'day').format('YYYY-MM-DD')
  }
}

async function resolveWritableRuleCurrency(
  tx: TransactionClient,
  amountCentavos: number,
  data: Pick<RecurringRuleFormData, 'accountId' | 'type' | 'nextDate' | 'endDate' | 'categoryId'>
): Promise<string> {
  const [account] = await tx.query<{
    currency: string
    is_archived: number | null
    account_mode: string | null
    category_type: string | null
  }>(
    `SELECT a.currency, a.is_archived, a.account_mode, c.type AS category_type
     FROM accounts a LEFT JOIN categories c ON c.id = $1 WHERE a.id = $2`,
    [data.categoryId, data.accountId]
  )
  if (!account) throw new Error(`Account ${data.accountId} not found.`)
  const failure = validateRecurringRuleWrite({
    ...data,
    amountCentavos,
    account: { id: data.accountId, isArchived: account.is_archived, mode: account.account_mode },
    categoryType: account.category_type ?? undefined,
  })
  if (failure) throw new Error(failure.message)
  if (data.categoryId && account.category_type === null) throw new Error('Category not found.')
  const currency = normalizeRecurringCurrency(account.currency)
  if (currency === '') {
    throw new Error(
      `Account ${data.accountId} has no valid stored currency. Repair the account currency before creating or updating recurring rules.`
    )
  }
  return currency
}

async function countLinkedRecurringTransactions(tx: TransactionClient, ruleId: string) {
  const rows = await tx.query<{ count: number }>(
    'SELECT COUNT(*) as count FROM transactions WHERE recurring_rule_id = ?',
    [ruleId]
  )
  return rows[0]?.count ?? 0
}

function unknownRecurringRuleCurrencyMessage(rule: { id: string; description?: string | null }) {
  return `${rule.description ? `Recurring rule "${rule.description}"` : `Recurring rule ${rule.id}`} has no stored currency. Repair or recreate the rule before moving or materializing it.`
}

function normalizeRecurringCurrency(value: string | null | undefined) {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

function crossCurrencyRecurringRuleMoveMessage(from: string, to: string) {
  return `Cannot move this recurring rule from ${from} to ${to}. Cross-currency moves are not supported because they would change amount semantics without FX conversion.`
}

export const useRecurringStore = create<RecurringState>((set, get) => ({
  rules: [],
  isLoading: false,
  fetchError: null,
  error: null,
  refreshWarning: null,
  revision: 0,

  fetch: async () => {
    set({ isLoading: true, fetchError: null })
    try {
      const rules = await query<RecurringRuleWithDetails>(RECURRING_RULES_SQL)
      set({ rules, fetchError: null })
    } catch (error) {
      set({ fetchError: getErrorMessage(error) })
      throw error
    } finally {
      set({ isLoading: false })
    }
  },

  create: async (data) => {
    set({ error: null })
    try {
      if (data.type === 'transfer') throw new Error(UNSUPPORTED_RECURRING_TRANSFER)
      await withTransaction(async (tx) => {
        const amountCentavos = toCentavos(data.amount)
        const currency = await resolveWritableRuleCurrency(tx, amountCentavos, data)
        const anchor = resolveRecurringRuleAnchor(data)
        const id = generateId()
        const now = new Date().toISOString()
        await tx.execute(
          `INSERT INTO recurring_rules (id, description, amount, currency, type, frequency, next_date, end_date, account_id, to_account_id, category_id, subcategory_id, tags, notes, active, anchor_kind, anchor_day, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
          [
            id,
            data.description,
            amountCentavos,
            currency,
            data.type,
            data.frequency,
            data.nextDate,
            data.endDate,
            data.accountId,
            data.toAccountId,
            data.categoryId,
            data.subcategoryId,
            data.tags || '',
            data.notes,
            anchor.anchor_kind,
            anchor.anchor_day,
            now,
            now,
          ]
        )
      })
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
    set((state) => ({ revision: state.revision + 1 }))

    try {
      await get().fetch()
    } catch {
      // The write already committed; fetchError already captures the refresh problem.
    }
  },

  update: async (id, data) => {
    set({ error: null })
    try {
      if (data.type === 'transfer') throw new Error(UNSUPPORTED_RECURRING_TRANSFER)
      await withTransaction(async (tx) => {
        const [rule] = await tx.query<RecurringRule>(
          'SELECT * FROM recurring_rules WHERE id = ? LIMIT 1',
          [id]
        )
        if (!rule) throw new Error(`Recurring rule ${id} not found.`)
        if (rule.type === 'transfer') throw new Error(UNSUPPORTED_RECURRING_TRANSFER)
        const currency = normalizeRecurringCurrency(rule.currency)
        if (currency === '') throw new Error(unknownRecurringRuleCurrencyMessage(rule))

        const amountCentavos = toCentavos(data.amount)
        const isMovingAccounts = data.accountId !== rule.account_id
        const isChangingIdentity = isMovingAccounts || data.type !== rule.type
        if (isMovingAccounts) {
          const targetCurrency = await resolveWritableRuleCurrency(tx, amountCentavos, data)
          if (targetCurrency !== currency) {
            throw new Error(crossCurrencyRecurringRuleMoveMessage(currency, targetCurrency))
          }
        }
        if (isChangingIdentity) {
          const linkedTransactionCount = await countLinkedRecurringTransactions(tx, id)
          if (linkedTransactionCount > 0) {
            throw new Error(
              `Recurring rule ${id} has ${linkedTransactionCount} linked transaction${linkedTransactionCount === 1 ? '' : 's'}. Clear or migrate those links before changing the rule account or type.`
            )
          }
        }
        if (!isMovingAccounts) {
          const accountCurrency = await resolveWritableRuleCurrency(tx, amountCentavos, data)
          if (accountCurrency !== currency) {
            throw new Error(
              recurringOccurrenceFailureMessage({
                reason: 'rule_account_currency_mismatch',
                rule: { ...rule, account_currency: accountCurrency },
              })
            )
          }
        }

        const now = new Date().toISOString()
        const anchor = resolveRecurringRuleAnchor(data, rule)
        await tx.execute(
          `UPDATE recurring_rules SET description = ?, amount = ?, currency = ?, type = ?, frequency = ?, next_date = ?, end_date = ?, account_id = ?, to_account_id = ?, category_id = ?, subcategory_id = ?, tags = ?, notes = ?, anchor_kind = ?, anchor_day = ?, updated_at = ?
         WHERE id = ?`,
          [
            data.description,
            amountCentavos,
            currency,
            data.type,
            data.frequency,
            data.nextDate,
            data.endDate,
            data.accountId,
            data.toAccountId,
            data.categoryId,
            data.subcategoryId,
            data.tags || '',
            data.notes,
            anchor.anchor_kind,
            anchor.anchor_day,
            now,
            id,
          ]
        )
      })
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
    set((state) => ({ revision: state.revision + 1 }))

    try {
      await get().fetch()
    } catch {
      // The write already committed; fetchError already captures the refresh problem.
    }
  },

  remove: async (reviewed) => {
    const { id } = reviewed
    set({ error: null })
    try {
      await withTransaction(async (tx) => {
        // Every stored column, not a timestamp: same-second edits and rows with blank
        // timestamps must still be caught.
        const [stored] = await tx.query<Record<string, unknown>>(
          'SELECT * FROM recurring_rules WHERE id = ? LIMIT 1',
          [id]
        )
        if (!stored) throw new RecurringRuleStaleError('missing', id)
        const reviewedColumns = reviewed as unknown as Record<string, unknown>
        if (Object.entries(stored).some(([column, value]) => reviewedColumns[column] !== value)) {
          throw new RecurringRuleStaleError('changed', id)
        }
        await tx.execute(
          'UPDATE transactions SET recurring_rule_id = NULL WHERE recurring_rule_id = ?',
          [id]
        )
        const deleted = await tx.execute('DELETE FROM recurring_rules WHERE id = ?', [id])
        // Throwing rolls the unlink back: nothing is half-done.
        if (deleted.rowsAffected !== 1) throw new RecurringRuleStaleError('missing', id)
      })
    } catch (error) {
      set({ error: getErrorMessage(error) })
      if (error instanceof RecurringRuleStaleError) {
        // Show what the rule is now, or that it is gone.
        await get()
          .fetch()
          .catch(() => {})
      }
      throw error
    }
    // The row goes now, so a failed refresh below can't leave a deleted rule on screen.
    set((state) => ({
      revision: state.revision + 1,
      rules: state.rules.filter((rule) => rule.id !== id),
    }))

    try {
      await get().fetch()
    } catch {
      // The write already committed; fetchError already captures the refresh problem.
    }
  },

  toggleActive: async (id) => {
    set({ error: null })
    try {
      const changed = await withTransaction(async (tx) => {
        const [rule] = await tx.query<RecurringRule>(
          'SELECT * FROM recurring_rules WHERE id = ? LIMIT 1',
          [id]
        )
        if (!rule) return false
        const newActive = rule.active ? 0 : 1
        if (newActive) {
          const accountCurrency = await resolveWritableRuleCurrency(tx, rule.amount, {
            type: rule.type,
            accountId: rule.account_id,
            categoryId: rule.category_id,
            nextDate: rule.next_date,
            endDate: rule.end_date,
          })
          const currency = normalizeRecurringCurrency(rule.currency)
          if (currency === '') throw new Error(unknownRecurringRuleCurrencyMessage(rule))
          if (currency !== accountCurrency) {
            throw new Error(
              recurringOccurrenceFailureMessage({
                reason: 'rule_account_currency_mismatch',
                rule: { ...rule, account_currency: accountCurrency },
              })
            )
          }
        }
        await tx.execute('UPDATE recurring_rules SET active = ?, updated_at = ? WHERE id = ?', [
          newActive,
          new Date().toISOString(),
          id,
        ])
        return true
      })
      if (!changed) return
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }
    set((state) => ({ revision: state.revision + 1 }))

    try {
      await get().fetch()
    } catch {
      // The write already committed; fetchError already captures the refresh problem.
    }
  },

  getById: (id) => {
    return get().rules.find((r) => r.id === id)
  },

  materializeTransactions: async () => {
    set({ error: null, refreshWarning: null })
    let created: number
    let scheduleChanged = false
    try {
      if (!isTauri) {
        created = (await materializeRecurringTransactionsBrowser()).created
        // A zero count can still mean the hosted writer advanced already recorded occurrences.
        scheduleChanged = true
      } else {
        const today = dayjs().format('YYYY-MM-DD')
        created = await withTransaction(async (tx) => {
          const dueRules = await tx.query<RecurringOccurrenceRule>(
            `SELECT r.*, a.currency as account_currency, a.is_archived as account_is_archived,
                    a.account_mode
             FROM recurring_rules r
             LEFT JOIN accounts a ON r.account_id = a.id
             WHERE r.active = 1 AND r.next_date <= ?`,
            [today]
          )
          const failure = validateRecurringOccurrences(dueRules)
          if (failure) throw new Error(recurringOccurrenceFailureMessage(failure))

          let count = 0
          for (const rule of dueRules) {
            let date = rule.next_date
            while (date <= today) {
              const plan = planRecurringOccurrence(
                rule,
                date,
                today,
                advanceShortRecurringDate(date, rule.frequency),
                await tx.query<RecordedRecurringOccurrence>(RECORDED_RECURRING_OCCURRENCES_SQL, [
                  rule.id,
                  date,
                ])
              )
              if (!plan) break
              if (plan.kind === 'deactivate') {
                const deactivated = await tx.execute(
                  "UPDATE recurring_rules SET active = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND active = 1 AND next_date = ?",
                  [rule.id, plan.date]
                )
                scheduleChanged ||= deactivated.rowsAffected === 1
                break
              }
              const claimResult = await tx.execute(
                "UPDATE recurring_rules SET active = ?, next_date = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND active = 1 AND next_date = ?",
                [plan.active, plan.nextDate, rule.id, plan.date]
              )
              if (claimResult.rowsAffected !== 1) break
              scheduleChanged = true
              if (plan.kind === 'advance') {
                if (plan.active === 0) break
                date = plan.nextDate
                continue
              }

              const occurrence = plan.transaction
              await tx.execute(
                `INSERT INTO transactions (id, account_id, category_id, subcategory_id, type, amount, currency, description, notes, date, tags, is_recurring, transfer_to_account_id, status, recurring_rule_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'posted', ?)`,
                [
                  generateId(),
                  occurrence.account_id,
                  occurrence.category_id,
                  occurrence.subcategory_id,
                  occurrence.type,
                  occurrence.amount,
                  occurrence.currency,
                  occurrence.description,
                  occurrence.notes,
                  occurrence.date,
                  occurrence.tags,
                  occurrence.transfer_to_account_id,
                  occurrence.recurring_rule_id,
                ]
              )
              const balanceWrite = await tx.execute(APPLY_RECURRING_BALANCE_SQL, [
                plan.balanceDelta,
                occurrence.account_id,
                plan.balanceDelta,
              ])
              assertRecurringBalanceApplied(balanceWrite.rowsAffected)
              count += 1
              if (plan.active === 0) break
              date = plan.nextDate
            }
          }
          return count
        })
      }
    } catch (error) {
      set({ error: getErrorMessage(error) })
      throw error
    }

    if (scheduleChanged || created > 0) {
      set((state) => ({ revision: state.revision + 1 }))
      const warnings: string[] = []
      const refreshes = []
      if (created > 0) {
        invalidateTransactionPage('add')
        refreshes.push(
          () => useTransactionStore.getState().fetch(),
          () => useAccountStore.getState().fetch()
        )
      }
      refreshes.push(() => get().fetch())
      for (const refresh of refreshes) {
        try {
          await refresh()
        } catch (error) {
          warnings.push(getErrorMessage(error))
        }
      }
      set({ refreshWarning: warnings.length > 0 ? warnings.join('; ') : null })
    }
    return created
  },
}))
