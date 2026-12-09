import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

/**
 * One hairline strip of equal sections. The 1px grid gap shows the border colour, so the
 * dividers stay hairlines whether the sections sit in three columns, two plus one, or a stack.
 */
export function SummarySupportGrid({ children }: { children: ReactNode }) {
  return (
    <div className="@container min-w-0">
      <div
        className="native-panel bg-border grid min-w-0 gap-px overflow-hidden @xl:grid-cols-2 @4xl:grid-cols-3"
        data-summary-strip=""
      >
        {children}
      </div>
    </div>
  )
}

export function SummarySupportPanel({
  headingId,
  title,
  subtitle,
  metric,
  metricDetail,
  link,
  footerAction,
  busy,
  refreshing = false,
  className,
  children,
}: {
  headingId: string
  title: string
  subtitle: ReactNode
  metric?: ReactNode
  metricDetail?: ReactNode
  link: { to: string; label: string }
  footerAction?: ReactNode
  /** The section's own read is still loading; its content and height are not final yet. */
  busy: boolean
  /** The content shown comes from an earlier read while a fresh one is in flight. */
  refreshing?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <section
      aria-labelledby={headingId}
      aria-busy={busy || refreshing}
      className={cn(
        'bg-surface flex min-w-0 flex-col px-4 pt-4 pb-1 sm:px-5',
        refreshing && 'refresh-hold',
        className
      )}
    >
      <header className="mb-2 space-y-1.5">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
          <h3 id={headingId} className="min-w-0 text-sm font-semibold wrap-anywhere">
            {title}
          </h3>
          <p className="text-muted-foreground text-xs">{subtitle}</p>
        </div>
        {metric ? (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <p className="metric-value whitespace-nowrap">{metric}</p>
            {metricDetail ? (
              <div className="text-muted-foreground text-xs">{metricDetail}</div>
            ) : null}
          </div>
        ) : null}
      </header>
      {children}
      <footer className="mt-auto pt-2">
        <div className="border-border flex min-w-0 flex-wrap items-center justify-between gap-x-3 border-t">
          <Link
            to={link.to}
            className="text-accent focus-visible:ring-ring inline-flex min-h-11 min-w-0 items-center rounded-sm text-xs font-semibold wrap-anywhere underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none sm:min-h-9"
          >
            {link.label}
          </Link>
          {footerAction}
        </div>
      </footer>
    </section>
  )
}

export function SummaryPanelLoading({ label }: { label: string }) {
  return (
    <div role="status" className="space-y-3 py-2">
      <span className="sr-only">{label}</span>
      <Skeleton aria-hidden="true" className="h-4 w-3/4" />
      <Skeleton aria-hidden="true" className="h-4 w-1/2" />
    </div>
  )
}
