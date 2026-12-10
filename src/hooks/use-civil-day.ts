import { useSyncExternalStore } from 'react'
import dayjs from 'dayjs'

/** Just past midnight, so the timer never fires a hair before the clock's new day. */
const MIDNIGHT_MARGIN_MS = 50

function currentCivilDay(): string {
  return dayjs().format('YYYY-MM-DD')
}

function subscribe(onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    clearTimeout(timer)
    const untilMidnight = dayjs().add(1, 'day').startOf('day').diff(dayjs())
    timer = setTimeout(
      () => {
        onChange()
        arm()
      },
      Math.max(untilMidnight, 0) + MIDNIGHT_MARGIN_MS
    )
  }
  // A sleeping machine or a background tab can hold timers back past midnight, so every return
  // to the window checks the clock again and re-aims the timer.
  const resume = () => {
    if (document.visibilityState === 'hidden') return
    onChange()
    arm()
  }
  arm()
  document.addEventListener('visibilitychange', resume)
  window.addEventListener('focus', resume)
  window.addEventListener('pageshow', resume)
  return () => {
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', resume)
    window.removeEventListener('focus', resume)
    window.removeEventListener('pageshow', resume)
  }
}

/**
 * Today's local civil date (`YYYY-MM-DD`). It advances at local midnight and when the window
 * returns from sleep or the background, so a page left open overnight rebuilds its windows and
 * reads on the new day instead of keeping the day it mounted on.
 */
export function useCivilDay(): string {
  return useSyncExternalStore(subscribe, currentCivilDay, currentCivilDay)
}
