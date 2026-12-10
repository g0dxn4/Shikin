import { dateTimeFormat } from '@/lib/format-locale'

/** Formats a stored local `YYYY-MM-DD` without a UTC shift. */
export function formatScheduleDate(
  isoDate: string,
  locale: string,
  options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!match) return isoDate
  return dateTimeFormat(locale, options).format(
    new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  )
}
