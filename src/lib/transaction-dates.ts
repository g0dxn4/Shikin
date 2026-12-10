import { isRealCalendarDate } from '@shikin/finance-core'
import { dateTimeFormat } from '@/lib/format-locale'

/** The stored civil day of a date or timestamp; text without one is returned as stored. */
export function storedTransactionDate(date: string): string {
  return /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(date)?.[1] ?? date
}

function civilDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`)
}

/**
 * Stored dates are civil calendar days: format them in UTC so no local offset shifts the day.
 * An impossible stored date stays literal rather than being normalized.
 */
export function formatTransactionDate(
  date: string,
  locale: string,
  style: 'medium' | 'long'
): string {
  const day = storedTransactionDate(date)
  if (!isRealCalendarDate(day)) return date
  return dateTimeFormat(locale, { dateStyle: style, timeZone: 'UTC' }).format(civilDay(day))
}

/** A day heading in the UI language: Today, Yesterday, else weekday and long date. */
export function transactionDayHeading(
  day: string,
  {
    locale,
    today,
    labels,
  }: { locale: string; today: string; labels: { today: string; yesterday: string } }
): string {
  if (!isRealCalendarDate(day)) return day
  if (day === today) return labels.today
  if (isRealCalendarDate(today)) {
    const yesterday = civilDay(today)
    yesterday.setUTCDate(yesterday.getUTCDate() - 1)
    if (day === yesterday.toISOString().slice(0, 10)) return labels.yesterday
  }
  return dateTimeFormat(locale, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(civilDay(day))
}
