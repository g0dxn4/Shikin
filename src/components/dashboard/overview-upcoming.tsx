import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { UpcomingAmount } from '@/components/transactions/upcoming-amount'
import { formatScheduleDate } from '@/components/transactions/upcoming-date'
import type { UpcomingScheduleState } from '@/hooks/use-upcoming-schedule'
import { SummaryPanelLoading, SummarySupportPanel } from './summary-support'
import { UPCOMING_PREVIEW_DAYS } from './upcoming-preview'
import { formatLocale } from '@/lib/format-locale'

const PREVIEW_COUNT = 4

/**
 * Home reads the schedule itself (`useUpcomingSchedule(today, upcomingPreviewEnd(today))`) with
 * its other first reads, so this preview arrives with the rest of the page.
 */
export function OverviewUpcoming({
  today,
  schedule,
}: {
  today: string
  schedule: UpcomingScheduleState
}) {
  const { t, i18n } = useTranslation('dashboard')
  const { data, loading, refreshing, error, retry } = schedule
  const due = data?.items.filter((item) => !item.settled && item.date >= today) ?? []
  const overdue = data?.items.filter((item) => !item.settled && item.date < today).length ?? 0
  const locale = formatLocale(i18n)

  return (
    <SummarySupportPanel
      headingId="overview-upcoming-heading"
      title={t('summarySupport.upcoming.title')}
      metric={
        data && !data.unresolved
          ? t('summarySupport.upcoming.count', { count: due.length })
          : undefined
      }
      subtitle={t('summarySupport.upcoming.horizon', { count: UPCOMING_PREVIEW_DAYS })}
      link={{ to: '/transactions?tab=upcoming', label: t('summarySupport.upcoming.details') }}
      busy={loading}
      refreshing={refreshing}
      className="@xl:col-span-2 @4xl:col-span-1"
    >
      {loading ? (
        <SummaryPanelLoading label={t('summarySupport.upcoming.loading')} />
      ) : error ? (
        <div>
          <p className="text-warning text-sm" role="status">
            {t('summarySupport.upcoming.readError')}
          </p>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="min-h-11 px-0 sm:min-h-8"
            onClick={retry}
          >
            {t('summarySupport.upcoming.retry')}
          </Button>
        </div>
      ) : data ? (
        <>
          {due.length > 0 ? (
            <ul className="grid gap-x-5 @xl:grid-cols-2 @4xl:grid-cols-1">
              {due.slice(0, PREVIEW_COUNT).map((item) => (
                <li
                  key={item.id}
                  className="border-border flex min-w-0 items-baseline justify-between gap-2 border-b py-0.5"
                >
                  <div className="min-w-0">
                    <p className="text-sm leading-4 font-medium break-words">
                      {item.kind === 'statement'
                        ? t('summarySupport.upcoming.statementName', { account: item.description })
                        : item.description}
                    </p>
                    <div className="text-muted-foreground flex flex-wrap gap-x-1 text-xs leading-4">
                      <time dateTime={item.date}>{formatScheduleDate(item.date, locale)}</time>
                      <span aria-hidden="true">·</span>
                      <span>
                        {t(
                          item.source === 'projection'
                            ? 'summarySupport.upcoming.projected'
                            : item.source === 'statement'
                              ? 'summarySupport.upcoming.statement'
                              : 'summarySupport.upcoming.pending'
                        )}
                      </span>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <UpcomingAmount
                      item={item}
                      locale={locale}
                      unavailableLabel={t('summarySupport.upcoming.amountUnavailable')}
                      className="leading-4"
                    />
                  </div>
                </li>
              ))}
            </ul>
          ) : !data.unresolved ? (
            <p className="text-muted-foreground text-sm">{t('summarySupport.upcoming.empty')}</p>
          ) : null}
          {overdue > 0 ? (
            <p className="text-warning mt-2 text-xs" role="status">
              {t('summarySupport.upcoming.overdue', { count: overdue })}
            </p>
          ) : null}
          {data.unresolved ? (
            <p className="text-warning mt-2 text-xs" role="status">
              {t('summarySupport.upcoming.incomplete')}
            </p>
          ) : null}
        </>
      ) : null}
    </SummarySupportPanel>
  )
}
