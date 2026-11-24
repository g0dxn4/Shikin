import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import dayjs from 'dayjs'
import { buildBillSchedule } from '@/components/bill-calendar/schedule'
import { Button } from '@/components/ui/button'
import { formatBillAmount } from '@/components/bill-calendar/bill-amount'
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
    const activeRules = rules.filter((rule) => activeAccountIds.has(rule.account_id))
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
      metric={
        schedule && !schedule.unresolved
          ? t('summarySupport.upcoming.count', { count: schedule.due.length })
          : undefined
      }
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
                const currency = bill.currency
                const amount =
                  currency && Number.isSafeInteger(bill.amount) && bill.amount >= 0
                    ? formatBillAmount(bill.amount, currency, locale)
                    : null
                return (
                  <li
                    key={bill.id}
                    className="border-border flex min-w-0 items-baseline justify-between gap-2 border-b py-0.5"
                  >
                    <div className="min-w-0">
                      <p className="text-sm leading-4 font-medium wrap-anywhere">
                        {bill.description}
                      </p>
                      <div className="text-muted-foreground flex flex-wrap gap-x-1 text-xs leading-4">
                        <time dateTime={bill.date}>
                          {dayjs(bill.date).toDate().toLocaleDateString(locale, {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </time>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t(
                            bill.source === 'projection'
                              ? 'summarySupport.upcoming.projected'
                              : 'summarySupport.upcoming.pending'
                          )}
                        </span>
                      </div>
                    </div>
                    <div className="max-w-[55%] min-w-0 text-right wrap-anywhere">
                      {amount && currency ? (
                        <span className="text-sm leading-4 font-medium tabular-nums">
                          {amount}
                          {!amount.includes(currency) && (
                            <span className="text-muted-foreground text-xs"> {currency}</span>
                          )}
                        </span>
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
        </>
      ) : null}
    </SummarySupportPanel>
  )
}
