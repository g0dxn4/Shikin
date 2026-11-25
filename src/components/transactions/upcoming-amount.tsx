import { formatNativeMoney } from '@/lib/money'
import type { UpcomingItem } from '@/lib/upcoming-schedule'
import { cn } from '@/lib/utils'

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
        'text-sm font-medium whitespace-nowrap tabular-nums',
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
