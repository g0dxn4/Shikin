import { formatNativeMoney } from '@/lib/money'
import type { UpcomingItem } from '@shikin/finance-core'
import { cn } from '@/lib/utils'
import { AssistiveCurrencyCode } from './assistive-currency-code'

/**
 * Native signed amount: income green with +, outflows plain with −; unknown stays unknown. The
 * shared money formatter carries the one visible currency marker; a bare symbol gets its code as
 * screen-reader text.
 */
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
      <AssistiveCurrencyCode formatted={formatted} currency={item.currency} />
    </span>
  )
}
