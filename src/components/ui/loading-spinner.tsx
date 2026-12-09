import { cn } from '@/lib/utils'

export function LoadingSpinner({ className }: { className?: string }) {
  return (
    <div
      className={cn('bg-background flex h-screen items-center justify-center', className)}
      role="status"
    >
      {/* Waits like every placeholder, so a load that settles quickly never flashes a spinner. */}
      <div className="animate-placeholder-in" aria-hidden="true">
        <div className="border-muted-foreground border-t-primary h-8 w-8 animate-spin rounded-full border-2" />
      </div>
      <span className="sr-only">Loading</span>
    </div>
  )
}
