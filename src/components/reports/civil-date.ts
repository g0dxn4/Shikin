import { isRealCalendarDate } from '@shikin/finance-core'
import { dateTimeFormat } from '@/lib/format-locale'

/** Stored dates are civil days: format them in UTC so no local offset shifts the day. */
function utcDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`)
}

/** Month and day of a civil `YYYY-MM-DD` day in the UI language ("Oct 1", "1 oct"). */
export function formatCivilMonthDay(day: string, locale: string): string {
  if (!isRealCalendarDate(day)) return day
  return dateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(utcDay(day))
}

/** Short month of a civil day in the UI language ("Oct", "oct"). */
export function formatCivilMonth(day: string, locale: string): string {
  if (!isRealCalendarDate(day)) return day
  return dateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(utcDay(day))
}

/** Monday-first weekday names in the UI language, capitalised to stand alone as labels. */
export function weekdayNames(locale: string, width: 'short' | 'long'): string[] {
  const format = dateTimeFormat(locale, { weekday: width, timeZone: 'UTC' })
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, index) => {
    const name = format.format(utcDay(`2024-01-0${index + 1}`))
    return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)
  })
}
