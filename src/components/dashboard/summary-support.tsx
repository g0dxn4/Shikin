import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { NativePanel } from '@/components/ui/native-layout'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

export function SummarySupportGrid({ children }: { children: ReactNode }) {
  return (
    <div className="@container min-w-0">
      <div className="grid min-w-0 gap-3.5 @xl:grid-cols-2 @4xl:grid-cols-3">{children}</div>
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
  className?: string
  children: ReactNode
}) {
  return (
    <NativePanel
      aria-labelledby={headingId}
      className={cn('flex min-w-0 flex-col px-4 pt-3 pb-2 sm:px-5', className)}
    >
      <header className="border-border mb-1 space-y-1 border-b pb-2">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2">
          <h3 id={headingId} className="min-w-0 text-sm font-semibold wrap-anywhere">
            {title}
          </h3>
          <p className="text-muted-foreground text-xs">{subtitle}</p>
        </div>
        {metric ? (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <p className="text-lg font-semibold whitespace-nowrap tabular-nums">{metric}</p>
            {metricDetail ? (
              <div className="text-muted-foreground text-xs">{metricDetail}</div>
            ) : null}
          </div>
        ) : null}
      </header>
      {children}
      <footer className="mt-auto pt-1">
        <div className="border-border flex min-w-0 flex-wrap items-center justify-between gap-x-2 border-t">
          <Link
            to={link.to}
            className="text-accent focus-visible:ring-ring inline-flex min-h-11 min-w-0 items-center rounded-sm text-xs font-semibold wrap-anywhere underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none sm:min-h-8"
          >
            {link.label}
          </Link>
          {footerAction}
        </div>
      </footer>
    </NativePanel>
  )
}

export function SummaryPanelLoading({ label }: { label: string }) {
  return (
    <div role="status" className="space-y-3 py-2">
      <span className="sr-only">{label}</span>
      <Skeleton aria-hidden="true" className="h-4 w-3/4 motion-reduce:animate-none" />
      <Skeleton aria-hidden="true" className="h-4 w-1/2 motion-reduce:animate-none" />
    </div>
  )
}
