import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface ShowMorePaginationProps {
  shown: number
  total: number
  summaryLabel: string
  showMoreLabel: string
  onShowMore: () => void
  className?: string
}

export function ShowMorePagination({
  shown,
  total,
  summaryLabel,
  showMoreLabel,
  onShowMore,
  className,
}: ShowMorePaginationProps) {
  if (shown >= total) return null

  return (
    <div
      className={cn(
        'flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2',
        className
      )}
    >
      <p className="text-muted-foreground text-xs">{summaryLabel}</p>
      <Button variant="outline" size="sm" onClick={onShowMore}>
        {showMoreLabel}
      </Button>
    </div>
  )
}
