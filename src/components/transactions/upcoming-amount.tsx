import { formatNativeMoney } from '@/lib/money'
import type { UpcomingItem } from '@/lib/upcoming-schedule'
import { cn } from '@/lib/utils'

/** Formats a stored local `YYYY-MM-DD` without a UTC shift. */
export function formatScheduleDate(
  isoDate: string,
  locale: string,
  options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!match) return isoDate
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString(
    locale,
    options
  )
}

/** Native signed amount: income green with +, outflows plain with −; unknown stays unknown. */
export function UpcomingAmount({
  item,
  locale,
  unavailableLabel,
  className,
}: {
  item: Pick<UpcomingItem, 'amountCentavos' | 'currency' | 'kind' | 'settled'>
  locale: string
  unavailableLabel: string
  className?: string
}) {
  if (item.amountCentavos === null || item.currency === null)
    return <span className={cn('text-warning text-xs', className)}>{unavailableLabel}</span>
  const income = item.kind === 'income'
  const formatted = formatNativeMoney(item.amountCentavos, item.currency, locale)
  return (
    <span
      className={cn(
        'text-sm font-medium tabular-nums',
        income && 'text-success',
        item.settled && 'text-muted-foreground',
        className
      )}
    >
      {income ? '+' : '−'}
      {formatted}
      {/* A symbol alone ($, kr) does not identify the denomination. */}
      {formatted.includes(item.currency) ? null : (
        <span className="text-muted-foreground text-xs font-normal"> {item.currency}</span>
      )}
    </span>
  )
}
