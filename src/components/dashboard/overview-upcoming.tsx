import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import dayjs from 'dayjs'
import { buildBillSchedule } from '@/components/bill-calendar/schedule'
import { Button } from '@/components/ui/button'
import { formatMoney } from '@/lib/money'
import { useRecurringStore } from '@/stores/recurring-store'
import type { Account, Transaction } from '@/types/database'
import { SummaryPanelLoading, SummarySupportPanel } from './summary-support'

const HORIZON_DAYS = 14
const PREVIEW_COUNT = 4

export function OverviewUpcoming({
  accounts,
  transactions,
  today,
  sourceUnavailable,
}: {
  accounts: Account[]
  transactions: Transaction[]
  today: string
  sourceUnavailable: boolean
}) {
  const { t, i18n } = useTranslation('dashboard')
  const rules = useRecurringStore((state) => state.rules)
  const loading = useRecurringStore((state) => state.isLoading)
  const fetchError = useRecurringStore((state) => state.fetchError)
  const fetchRules = useRecurringStore((state) => state.fetch)
  const [attempt, setAttempt] = useState(0)
  const [settledAttempt, setSettledAttempt] = useState<number | null>(null)

  useEffect(() => {
    let active = true
    void fetchRules()
      .catch(() => {})
      .finally(() => {
        if (active) setSettledAttempt(attempt)
      })
    return () => {
      active = false
    }
  }, [attempt, fetchRules])

  const pending = loading || settledAttempt !== attempt
  const unavailable = sourceUnavailable || Boolean(fetchError)
  const schedule = useMemo(() => {
    if (pending || unavailable) return null
    const end = dayjs(today)
      .add(HORIZON_DAYS - 1, 'day')
      .format('YYYY-MM-DD')
    const firstMonth = today.slice(0, 7)
    const lastMonth = end.slice(0, 7)
    const activeAccountIds = new Set(accounts.map((account) => account.id))
    // Reuse the loaded ledger as settlement evidence. An account's current currency
    // is not evidence of the denomination of a rule whose stored currency is missing.
    const activeRules = rules
      .filter((rule) => activeAccountIds.has(rule.account_id))
      .map((rule) =>
        rule.currency == null && rule.account_currency != null
          ? { ...rule, account_currency: undefined }
          : rule
      )
    const recurringTransactions = transactions.filter(
      (transaction) =>
        transaction.type === 'expense' &&
        transaction.recurring_rule_id &&
        transaction.date >= today &&
        transaction.date <= end &&
        activeAccountIds.has(transaction.account_id)
    )
    const due = []
    let unresolved = false
    for (const month of firstMonth === lastMonth ? [firstMonth] : [firstMonth, lastMonth]) {
      const result = buildBillSchedule(activeRules, recurringTransactions, month)
      unresolved ||= result.unresolved
      for (const bill of result.bills) {
        if (!bill.paid && bill.date >= today && bill.date <= end) due.push(bill)
      }
    }
    return { due, unresolved }
  }, [accounts, pending, rules, today, transactions, unavailable])

  const locale = i18n.resolvedLanguage ?? i18n.language
  return (
    <SummarySupportPanel
      headingId="overview-upcoming-heading"
      title={t('summarySupport.upcoming.title')}
      subtitle={t('summarySupport.upcoming.horizon', { count: HORIZON_DAYS })}
      link={{ to: '/bill-calendar', label: t('summarySupport.upcoming.details') }}
      className="@xl:col-span-2 @4xl:col-span-1"
    >
      {sourceUnavailable ? (
        <p className="text-warning text-sm" role="status">
          {t('summarySupport.upcoming.sourceUnavailable')}
        </p>
      ) : pending ? (
        <SummaryPanelLoading label={t('summarySupport.upcoming.loading')} />
      ) : fetchError ? (
        <div>
          <p className="text-warning text-sm" role="status">
            {t('summarySupport.upcoming.readError')}
          </p>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="min-h-11 px-0 sm:min-h-8"
            onClick={() => setAttempt((current) => current + 1)}
          >
            {t('summarySupport.upcoming.retry')}
          </Button>
        </div>
      ) : schedule ? (
        <>
          {schedule.due.length > 0 ? (
            <ul className="grid gap-x-5 @xl:grid-cols-2 @4xl:grid-cols-1">
              {schedule.due.slice(0, PREVIEW_COUNT).map((bill) => {
                const currency = bill.currency?.trim().toUpperCase()
                const hasAmount =
                  currency &&
                  /^[A-Z]{3}$/.test(currency) &&
                  Number.isSafeInteger(bill.amount) &&
                  bill.amount >= 0
                return (
                  <li
                    key={bill.id}
                    className="border-border flex min-w-0 items-baseline justify-between gap-2 border-b py-2"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium wrap-anywhere">{bill.description}</p>
                      <time dateTime={bill.date} className="text-muted-foreground text-xs">
                        {dayjs(bill.date).toDate().toLocaleDateString(locale, {
                          month: 'short',
                          day: 'numeric',
                        })}
                      </time>
                    </div>
                    <div className="max-w-[55%] min-w-0 text-right wrap-anywhere">
                      {hasAmount ? (
                        <>
                          <span className="block text-sm font-medium tabular-nums">
                            {formatMoney(bill.amount, currency, locale)}
                          </span>
                          <span className="text-muted-foreground block text-xs">{currency}</span>
                        </>
                      ) : (
                        <span className="text-warning text-xs">
                          {t('summarySupport.upcoming.amountUnavailable')}
                        </span>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          ) : !schedule.unresolved ? (
            <p className="text-muted-foreground text-sm">{t('summarySupport.upcoming.empty')}</p>
          ) : null}
          {schedule.unresolved ? (
            <p className="text-warning mt-2 text-xs" role="status">
              {t('summarySupport.upcoming.incomplete')}
            </p>
          ) : null}
          {schedule.due.length > PREVIEW_COUNT ? (
            <p className="text-muted-foreground mt-2 text-xs">
              {t('summarySupport.upcoming.more', { count: schedule.due.length - PREVIEW_COUNT })}
            </p>
          ) : null}
        </>
      ) : null}
    </SummarySupportPanel>
  )
}
