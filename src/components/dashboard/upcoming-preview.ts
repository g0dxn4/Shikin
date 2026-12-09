import dayjs from 'dayjs'

/** Home previews the schedule for this many days, today included. */
export const UPCOMING_PREVIEW_DAYS = 14

/** Last day of Home's preview window, which starts `today`. */
export function upcomingPreviewEnd(today: string): string {
  return dayjs(today)
    .add(UPCOMING_PREVIEW_DAYS - 1, 'day')
    .format('YYYY-MM-DD')
}
