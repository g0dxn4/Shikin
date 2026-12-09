import { Component, createRef, type ReactNode } from 'react'
import { PageReadinessContext, type PageReadiness } from '@/hooks/use-page-ready'

/** The longest the previous page stays up while the next one reads its first data. */
const HOLD_CAP_MS = 400

interface PageHoldProps {
  /** Which page is showing; a change starts a hold until the new page reports ready. */
  holdKey: string
  children: ReactNode
}

interface HeldPage {
  clone: HTMLElement
  offset: number
  scrolls: Array<[index: number, top: number, left: number]>
  values: Array<[index: number, value: string]>
}

/**
 * Keeps a still picture of the previous page on screen while the next page reads its first data,
 * then swaps both in one frame. The new page renders underneath at full size (hidden), so its
 * layout is final the moment it appears. Parts of a page opt in with `usePageReady`; a page with
 * nothing to read appears at once.
 */
export class PageHold extends Component<PageHoldProps> {
  private readonly live = createRef<HTMLDivElement>()
  private held: HTMLElement | null = null
  private timer = 0
  private readonly waiting = new Set<string>()
  private readonly readiness: PageReadiness = {
    report: (id, ready) => {
      if (ready) this.waiting.delete(id)
      else this.waiting.add(id)
      // StrictMode replays a new page's effects (ready on cleanup, then not ready again) in one
      // task, so the hold releases only if nothing is waiting once that task has finished.
      if (this.waiting.size === 0) {
        queueMicrotask(() => {
          if (this.waiting.size === 0) this.release()
        })
      }
    },
  }

  getSnapshotBeforeUpdate(previous: PageHoldProps): HeldPage | null {
    const live = this.live.current
    if (previous.holdKey === this.props.holdKey || !live) return null
    this.release()
    const scrolls: HeldPage['scrolls'] = []
    const values: HeldPage['values'] = []
    live.querySelectorAll<HTMLElement>('*').forEach((element, index) => {
      if (element.scrollTop || element.scrollLeft) {
        scrolls.push([index, element.scrollTop, element.scrollLeft])
      }
      if (
        (element instanceof HTMLInputElement && element.type !== 'file') ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
      ) {
        // A file input's value can only be cleared, never set, so its copy keeps its default.
        values.push([index, element.value])
      }
    })
    return {
      clone: live.cloneNode(true) as HTMLElement,
      offset: live.closest('main')?.scrollTop ?? 0,
      scrolls,
      values,
    }
  }

  componentDidUpdate(_previous: PageHoldProps, _state: unknown, held: HeldPage | null) {
    const live = this.live.current
    // Nothing waits to load, or focus stayed inside the page (a tab switched in place, whose
    // button must not disappear under the keyboard): show the new screen at once.
    if (
      !held ||
      !live?.parentElement ||
      this.waiting.size === 0 ||
      live.contains(document.activeElement)
    ) {
      return
    }
    const { clone } = held
    clone.inert = true
    clone.setAttribute('aria-hidden', 'true')
    clone.style.cssText = `position:absolute;inset-inline:0;top:${-held.offset}px;pointer-events:none`
    live.style.visibility = 'hidden'
    live.parentElement.append(clone)
    const copies = clone.querySelectorAll<HTMLElement>('*')
    for (const [index, value] of held.values) {
      const copy = copies[index]
      if (
        copy instanceof HTMLInputElement ||
        copy instanceof HTMLSelectElement ||
        copy instanceof HTMLTextAreaElement
      ) {
        copy.value = value
      }
    }
    for (const [index, top, left] of held.scrolls) copies[index]?.scrollTo(left, top)
    this.held = clone
    this.timer = window.setTimeout(() => this.release(), HOLD_CAP_MS)
  }

  componentWillUnmount() {
    this.release()
  }

  private release() {
    window.clearTimeout(this.timer)
    this.held?.remove()
    this.held = null
    if (this.live.current) this.live.current.style.visibility = ''
  }

  render() {
    return (
      <PageReadinessContext.Provider value={this.readiness}>
        <div className="relative">
          <div ref={this.live}>{this.props.children}</div>
        </div>
      </PageReadinessContext.Provider>
    )
  }
}
