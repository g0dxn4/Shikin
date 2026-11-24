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
  link,
  className,
  children,
}: {
  headingId: string
  title: string
  subtitle: ReactNode
  link: { to: string; label: string }
  className?: string
  children: ReactNode
}) {
  return (
    <NativePanel
      aria-labelledby={headingId}
      className={cn('flex min-w-0 flex-col px-4 pt-3 pb-4 sm:px-5', className)}
    >
      <header className="border-border mb-3 border-b pb-2">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <h3 id={headingId} className="min-w-0 text-sm font-semibold wrap-anywhere">
            {title}
          </h3>
          <Link
            to={link.to}
            className="text-accent focus-visible:ring-ring inline-flex min-h-11 min-w-0 items-center rounded-sm text-right text-xs font-semibold wrap-anywhere underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none sm:min-h-8"
          >
            {link.label}
          </Link>
        </div>
        <p className="text-muted-foreground text-xs wrap-anywhere">{subtitle}</p>
      </header>
      {children}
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
