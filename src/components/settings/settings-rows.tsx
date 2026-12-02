import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

/**
 * Settings rows share one two-column grid from `lg`: titles in a fixed label column, controls in
 * the rest. Summary rows and their opened bodies use the same tracks, so every control column in a
 * section starts at the same x.
 */
const ROW_GRID =
  'grid min-w-0 gap-x-10 gap-y-3 lg:grid-cols-[15rem_minmax(0,1fr)] 2xl:grid-cols-[18rem_minmax(0,1fr)]'
const ROW_PADDING = 'px-4 sm:px-6'
const ROW_FOCUS =
  'focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset'

/**
 * One settings section: a route-level `h2` above one hairline panel of rows. The panel fills the
 * section, so sections sharing a grid row end on the same line. `action` sits at the heading's
 * end for a section-wide command such as adding a record.
 */
export function SettingsSection({
  id,
  title,
  action,
  className,
  children,
}: {
  id: string
  title: string
  action?: ReactNode
  className?: string
  children: ReactNode
}) {
  const heading = (
    <h2 id={`${id}-title`} className="px-1 text-base font-semibold break-words">
      {title}
    </h2>
  )
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      className={cn('flex min-w-0 scroll-mt-4 flex-col gap-3 focus:outline-none', className)}
    >
      {action ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {heading}
          {action}
        </div>
      ) : (
        heading
      )}
      <div className="native-panel divide-border min-w-0 flex-1 divide-y">{children}</div>
    </section>
  )
}

/** A static row. `titleFor` turns the title into the label of the row's single field. */
export function SettingsRow({
  id,
  title,
  titleFor,
  aside,
  children,
  className,
}: {
  id?: string
  title: string
  titleFor?: string
  /** Quiet material under the title, such as a method note. */
  aside?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <div
      id={id}
      tabIndex={id ? -1 : undefined}
      className={cn(ROW_GRID, ROW_PADDING, ROW_FOCUS, 'scroll-mt-4 py-5', className)}
    >
      <div className="min-w-0">
        {titleFor ? (
          <Label htmlFor={titleFor} className="block text-sm leading-6 font-semibold break-words">
            {title}
          </Label>
        ) : (
          <h3 className="text-sm leading-6 font-semibold break-words">{title}</h3>
        )}
        {aside}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

/**
 * A row that opens in place. The summary is the whole row (title, then a one-line state in the
 * control column); the body opens under the control column.
 */
export function SettingsDisclosureRow({
  id,
  title,
  summary,
  open,
  onOpenChange,
  children,
}: {
  id: string
  title: string
  summary?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  return (
    <details
      id={id}
      tabIndex={-1}
      open={open}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return
        onOpenChange(event.currentTarget.open)
      }}
      className={cn('group/row min-w-0 scroll-mt-4', ROW_FOCUS)}
    >
      <summary
        className={cn(
          ROW_PADDING,
          ROW_FOCUS,
          'flex min-h-[var(--row-height)] cursor-pointer list-none items-center gap-3 py-4 [&::-webkit-details-marker]:hidden'
        )}
      >
        <span className={cn(ROW_GRID, 'flex-1 items-baseline gap-y-1')}>
          <span className="text-sm leading-6 font-semibold break-words">{title}</span>
          {summary ? (
            <span className="text-muted-foreground text-sm break-words">{summary}</span>
          ) : null}
        </span>
        <ChevronRight
          size={18}
          className="text-muted-foreground shrink-0 transition-transform group-open/row:rotate-90 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </summary>
      <div className={cn(ROW_GRID, ROW_PADDING, 'pb-6')}>
        <div className="min-w-0 space-y-5 lg:col-start-2">{children}</div>
      </div>
    </details>
  )
}
