import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import dayjs from 'dayjs'
import { AlertTriangle, Check, CreditCard } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NativePanel } from '@/components/ui/native-layout'
import { Skeleton } from '@/components/ui/skeleton'
import {
  sumUpcomingByCurrency,
  type UpcomingCurrencyTotal,
  type UpcomingItem,
  type UpcomingSchedule,
} from '@shikin/finance-core'
import { cn } from '@/lib/utils'
import type { RecurringRuleWithDetails } from '@/stores/recurring-store'
import { UpcomingAmount } from './upcoming-amount'
import { formatScheduleDate } from './upcoming-date'
import { formatLocale, numberFormat } from '@/lib/format-locale'

const PAGE_SIZE = 10

function CounterTotals({ items, locale }: { items: readonly UpcomingItem[]; locale: string }) {
  const { t } = useTranslation('upcoming')
  const totals = sumUpcomingByCurrency(items)
  const line = (total: UpcomingCurrencyTotal, kind: 'expense' | 'income') => (
    <li key={`${kind}:${total.currency}`}>
      <UpcomingAmount
        item={{ amountCentavos: total.centavos, currency: total.currency, kind, settled: false }}
        locale={locale}
        unavailableLabel={t('due.totalUnavailable', { currency: total.currency })}
        className="text-xs"
      />
    </li>
  )
  if (items.length === 0) return null
  return (
    <dd className="col-start-2 row-span-2 row-start-1 self-center text-right sm:mt-1 sm:text-left">
      <ul className="space-y-0.5">
        {totals.due.map((total) => line(total, 'expense'))}
        {totals.expected.map((total) => line(total, 'income'))}
        {totals.unknownCurrency > 0 ? (
          <li className="text-warning text-xs">
            {t('due.unknownCurrency', { count: totals.unknownCurrency })}
          </li>
        ) : null}
      </ul>
    </dd>
  )
}

function DueRow({
  item,
  today,
  rule,
  locale,
}: {
  item: UpcomingItem
  today: string
  rule: RecurringRuleWithDetails | undefined
  locale: string
}) {
  const { t } = useTranslation('upcoming')
  const days = dayjs(item.date).diff(dayjs(today), 'day')
  const title =
    item.kind === 'statement'
      ? item.description
        ? t('item.statement', { account: item.description })
        : t('item.statementFallback')
      : item.description
  const status = item.settled
    ? t(item.kind === 'income' ? 'item.received' : 'item.paid')
    : t(
        item.source === 'statement'
          ? 'item.recordedStatement'
          : item.source === 'transaction'
            ? 'item.pending'
            : 'item.projected'
      )
  const when = item.settled
    ? null
    : days < 0
      ? t('item.overdueBy', { count: -days })
      : days === 0
        ? t('item.dueToday')
        : t('item.dueIn', { count: days })
  return (
    <li
      className="border-border grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-3 border-b py-2.5 last:border-b-0"
      data-settled={item.settled || undefined}
    >
      <span
        aria-hidden="true"
        className={cn(
          'native-inset grid size-12 place-content-center text-center leading-none',
          item.settled && 'opacity-60'
        )}
      >
        <span className="text-sm font-semibold tabular-nums">{Number(item.date.slice(8))}</span>
        <span className="text-muted-foreground mt-0.5 text-xs font-semibold uppercase">
          {formatScheduleDate(item.date, locale, { month: 'short' })}
        </span>
      </span>
      {/* Narrow: title on its own line, then meta and amount. Wider: amount beside both. */}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3">
        <p className="col-span-2 flex min-w-0 items-center gap-1.5 text-sm font-medium sm:col-span-1">
          {item.kind === 'statement' ? (
            <CreditCard aria-hidden="true" className="text-muted-foreground size-3.5 shrink-0" />
          ) : null}
          <span className="min-w-0 break-words">{title}</span>
        </p>
        <div className="col-start-2 row-start-2 self-end text-right sm:row-span-2 sm:row-start-1 sm:self-center">
          <UpcomingAmount
            item={item}
            locale={locale}
            unavailableLabel={t('item.amountUnavailable')}
          />
        </div>
        <p className="text-muted-foreground col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-x-1 text-xs">
          <time dateTime={item.date} className="sr-only">
            {formatScheduleDate(item.date, locale, {
              weekday: 'long',
              month: 'long',
              day: 'numeric',
              year: 'numeric',
            })}
          </time>
          {rule?.account_name ? (
            <>
              <span className="break-words">{rule.account_name}</span>
              <span aria-hidden="true">·</span>
            </>
          ) : null}
          <span className={cn('inline-flex items-center gap-1', item.settled && 'text-success')}>
            {item.settled ? <Check aria-hidden="true" className="size-3" /> : null}
            {status}
          </span>
          {when ? (
            <>
              <span aria-hidden="true">·</span>
              <span className={cn(days < 0 && 'text-warning font-medium')}>{when}</span>
            </>
          ) : null}
        </p>
      </div>
    </li>
  )
}

export function UpcomingDue({
  schedule,
  loading,
  refreshing,
  error,
  onRetry,
  today,
  end,
  rulesById,
}: {
  schedule: UpcomingSchedule | null
  loading: boolean
  /** The schedule shown comes from an earlier read while a fresh one is in flight. */
  refreshing: boolean
  error: string | null
  onRetry: () => void
  today: string
  end: string
  rulesById: ReadonlyMap<string, RecurringRuleWithDetails>
}) {
  const { t, i18n } = useTranslation('upcoming')
  const locale = formatLocale(i18n)
  const headingId = useId()
  const overdueHeadingId = useId()
  const [visible, setVisible] = useState(PAGE_SIZE)
  const items = schedule?.items ?? []
  const overdue = items.filter((item) => !item.settled && item.date < today)
  const windowItems = items.filter((item) => item.date >= today && item.date <= end)
  const weekEnd = dayjs(today).add(6, 'day').format('YYYY-MM-DD')
  const due = windowItems.filter((item) => !item.settled)
  const counts = [
    { key: 'overdue', items: overdue, warn: overdue.length > 0 },
    { key: 'next7', items: due.filter((item) => item.date <= weekEnd), warn: false },
    { key: 'later', items: due.filter((item) => item.date > weekEnd), warn: false },
  ] as const
  const shown = windowItems.slice(0, visible)
  const remaining = windowItems.length - shown.length

  return (
    <NativePanel
      aria-labelledby={headingId}
      className="flex h-full min-w-0 flex-col p-4 sm:p-5 xl:min-h-0"
    >
      <header className="border-border flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b pb-3">
        <h2 id={headingId} className="text-base font-semibold">
          {t('due.title')}
        </h2>
        <p className="text-muted-foreground text-xs tabular-nums">
          {t('due.window', {
            start: formatScheduleDate(today, locale),
            end: formatScheduleDate(end, locale),
          })}
        </p>
      </header>
      {loading ? (
        <div role="status" className="space-y-3 pt-4">
          <span className="sr-only">{t('due.loading')}</span>
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} aria-hidden="true" className="flex items-center gap-3">
              <Skeleton className="size-11 rounded-lg" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <div role="alert" className="flex flex-col items-start gap-2 pt-4 text-sm">
          <p className="text-foreground font-medium">{t('due.error')}</p>
          <p className="text-muted-foreground text-xs wrap-anywhere">{error}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-9"
            onClick={onRetry}
          >
            {t('due.retry')}
          </Button>
        </div>
      ) : (
        <div
          aria-busy={refreshing || undefined}
          className="refresh-hold flex min-w-0 flex-1 flex-col xl:min-h-0"
        >
          <dl
            aria-label={t('due.counts')}
            className="border-border divide-border grid divide-y border-b py-1 sm:grid-cols-3 sm:divide-x sm:divide-y-0 sm:py-3"
          >
            {counts.map((count) => (
              <div
                key={count.key}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-2 sm:block sm:px-3 sm:py-0 sm:first:pl-0"
              >
                <dt className="text-muted-foreground text-xs">{t(`due.${count.key}`)}</dt>
                <dd
                  className={cn(
                    'text-panel-figure row-start-2 mt-0.5 tabular-nums max-sm:text-2xl',
                    count.warn && 'text-warning'
                  )}
                >
                  {numberFormat(locale).format(count.items.length)}
                </dd>
                <CounterTotals items={count.items} locale={locale} />
              </div>
            ))}
          </dl>
          {schedule?.unresolved ? (
            <p role="status" className="text-warning mt-3 flex gap-2 text-xs">
              <AlertTriangle aria-hidden="true" className="mt-px size-3.5 shrink-0" />
              <span>{t('due.incomplete')}</span>
            </p>
          ) : null}
          {/* From `xl` the panel fills the window and only its records scroll; the rows hold no
              controls, so the scroller takes focus itself for keyboard scrolling. */}
          <div
            role="group"
            aria-labelledby={headingId}
            tabIndex={0}
            data-upcoming-scroll=""
            className="focus-visible:ring-ring min-w-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-contain"
          >
            {overdue.length > 0 ? (
              <section aria-labelledby={overdueHeadingId} className="mt-3">
                <h3
                  id={overdueHeadingId}
                  className="text-warning flex items-center gap-1.5 text-xs font-semibold"
                >
                  <AlertTriangle aria-hidden="true" className="size-3.5" />
                  {t('due.overdueTitle')}
                </h3>
                <ul className="border-warning/40 mt-1 border-l-2 pl-3">
                  {overdue.map((item) => (
                    <DueRow
                      key={item.id}
                      item={item}
                      today={today}
                      rule={item.ruleId ? rulesById.get(item.ruleId) : undefined}
                      locale={locale}
                    />
                  ))}
                </ul>
              </section>
            ) : null}
            {windowItems.length > 0 ? (
              <ul aria-label={t('due.list')} className="mt-1 min-w-0">
                {shown.map((item) => (
                  <DueRow
                    key={item.id}
                    item={item}
                    today={today}
                    rule={item.ruleId ? rulesById.get(item.ruleId) : undefined}
                    locale={locale}
                  />
                ))}
              </ul>
            ) : (
              <div className="py-8">
                <p className="text-sm font-medium">{t('due.empty')}</p>
                <p className="text-muted-foreground mt-1 max-w-prose text-xs">
                  {t('due.emptyHint')}
                </p>
              </div>
            )}
          </div>
          {remaining > 0 ? (
            <footer className="border-border mt-auto flex flex-wrap items-center justify-between gap-2 border-t pt-2">
              <p className="text-muted-foreground text-xs tabular-nums">
                {t('due.shown', { shown: shown.length, total: windowItems.length })}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-accent min-h-11 sm:min-h-9"
                onClick={() => setVisible((count) => count + PAGE_SIZE)}
              >
                {t('due.showMore', { count: Math.min(PAGE_SIZE, remaining) })}
              </Button>
            </footer>
          ) : null}
        </div>
      )}
    </NativePanel>
  )
}
