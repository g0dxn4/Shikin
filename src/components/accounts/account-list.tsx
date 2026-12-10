import { Fragment, useId, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Landmark } from 'lucide-react'
import {
  ACCOUNT_TYPE_ICONS,
  accountIconAccentStyle,
  accountRowId,
} from '@/components/accounts/account-visuals'
import type { AccountGroupView } from '@/components/accounts/use-account-group-views'
import { Skeleton } from '@/components/ui/skeleton'
import { formatAmountWithLabel } from '@/components/accounts/amount-label'
import { cn } from '@/lib/utils'
import type { Account } from '@/types/database'
import { dateTimeFormat, formatLocale } from '@/lib/format-locale'

/**
 * Account, type, last recorded and balance on wide containers; account and balance on phones,
 * with the type and date under the name. The amount and date columns size to their content.
 */
const TABLE_COLUMNS =
  '[--table-columns:minmax(0,1fr)_max-content] @3xl:[--table-columns:minmax(0,2fr)_minmax(0,1fr)_max-content_max-content]'

export interface AccountTableGroup {
  key: string
  title: string
  accounts: readonly Account[]
  archived?: boolean
  /** The group's worth, as on its KPI tab; archived accounts have none. */
  view?: AccountGroupView
}

/** Hairline account table grouped by type. Each row selects the account into the pane. */
export function AccountTable({
  groups,
  selectedId,
  lastRecorded,
  historySettled,
  toolbar,
  footer,
  className,
}: {
  groups: readonly AccountTableGroup[]
  selectedId: string | null
  /** Latest recorded balance date per account id. */
  lastRecorded: ReadonlyMap<string, string>
  /** True when a missing date means "no record", not "still loading" or "unreadable". */
  historySettled: boolean
  toolbar?: ReactNode
  footer?: ReactNode
  className?: string
}) {
  const { t } = useTranslation('accounts')
  const headingId = useId()
  return (
    <section
      aria-labelledby={headingId}
      className={cn('native-panel @container flex min-w-0 flex-col', className)}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 pt-4 pb-3">
        <h2 id={headingId} className="text-base font-semibold">
          {t('list.active')}
        </h2>
        {toolbar}
      </div>
      {/* The column rule sits inside the container: a container query never matches itself. */}
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', TABLE_COLUMNS)}>
        <div className="native-table-head hidden @3xl:grid" aria-hidden="true">
          <span>{t('table.account')}</span>
          <span>{t('table.type')}</span>
          <span>{t('table.lastRecorded')}</span>
          <span className="text-right">{t('table.balance')}</span>
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          {groups.map((group) => (
            <AccountGroupRows
              key={group.key}
              group={group}
              selectedId={selectedId}
              lastRecorded={lastRecorded}
              historySettled={historySettled}
            />
          ))}
        </div>
      </div>
      {footer}
    </section>
  )
}

function AccountGroupRows({
  group,
  selectedId,
  lastRecorded,
  historySettled,
}: {
  group: AccountTableGroup
  selectedId: string | null
  lastRecorded: ReadonlyMap<string, string>
  historySettled: boolean
}) {
  const { t, i18n } = useTranslation('accounts')
  const locale = formatLocale(i18n)
  const titleId = `accounts-group-${group.key}`
  const figure = group.view?.figure
  const dateFormat = dateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  return (
    <section aria-labelledby={titleId} className="min-w-0">
      <div className="native-day flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <h3 id={titleId} className="text-foreground shrink-0 text-sm font-semibold">
            {group.title}
          </h3>
          <span className="min-w-0 font-normal">
            {[t('groups.count', { count: group.accounts.length }), group.view?.holdingsNote]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        {figure === undefined ? null : figure.status === 'loading' ? (
          <span className="block">
            <Skeleton className="inline-block h-[1em] w-24 rounded-md align-middle" />
            <span className="sr-only">{t('load.loading')}</span>
          </span>
        ) : figure.status === 'amounts' ? (
          <p className="tabular-nums">
            {figure.amounts.map((total, index) => {
              const { amount, label } = formatAmountWithLabel(
                total.centavos,
                total.currency,
                locale
              )
              // Each amount stays whole with its label; lines break only between totals.
              return (
                <Fragment key={total.currency}>
                  {index > 0 ? ' · ' : null}
                  <span className="whitespace-nowrap">
                    {amount} {label}
                  </span>
                </Fragment>
              )
            })}
          </p>
        ) : figure.status === 'unavailable' ? (
          <p>
            <span aria-hidden="true">— </span>
            {figure.reason}
          </p>
        ) : null}
      </div>
      <ul role="list" className="min-w-0">
        {group.accounts.map((account) => {
          const id = accountRowId(account.id)
          const nameId = `${id}-name`
          const typeId = `${id}-type`
          const recordedId = `${id}-recorded`
          const balanceId = `${id}-balance`
          const recorded = lastRecorded.get(account.id)
          const balance = formatAmountWithLabel(account.balance, account.currency, locale)
          const TypeIcon = ACCOUNT_TYPE_ICONS[account.type] ?? Landmark
          const iconStyle = accountIconAccentStyle(account.color)
          const recordedText = recorded ? (
            <time dateTime={recorded}>{dateFormat.format(new Date(`${recorded}T00:00:00Z`))}</time>
          ) : historySettled ? (
            t('pane.notRecorded')
          ) : (
            '—'
          )
          return (
            <li key={account.id} className="min-w-0">
              <Link
                id={id}
                to={`?account=${encodeURIComponent(account.id)}`}
                state={{ fromAccountList: true }}
                aria-labelledby={nameId}
                aria-describedby={`${typeId} ${recordedId} ${balanceId}`}
                aria-current={selectedId === account.id ? 'true' : undefined}
                className="native-row min-w-0 outline-none"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <span
                    className={cn(
                      'account-type-mark flex size-8 shrink-0 items-center justify-center rounded-md',
                      !iconStyle && 'bg-muted text-accent'
                    )}
                    style={iconStyle}
                    aria-hidden="true"
                  >
                    <TypeIcon size={16} />
                  </span>
                  <span className="min-w-0">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span id={nameId} className="truncate font-medium" title={account.name}>
                        {account.name}
                      </span>
                      {account.is_primary === 1 && !group.archived ? (
                        <span className="text-muted-foreground shrink-0 text-xs">
                          {t('actions.primaryBadge')}
                        </span>
                      ) : null}
                      {group.archived ? (
                        <span className="text-muted-foreground shrink-0 text-xs">
                          {t('archived.badge')}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className="text-muted-foreground block truncate text-sm @3xl:hidden"
                      aria-hidden="true"
                    >
                      {t(`types.${account.type}`)}
                      {' · '}
                      {recordedText}
                    </span>
                  </span>
                </span>
                <span
                  id={typeId}
                  className="text-muted-foreground hidden truncate text-sm @3xl:block"
                >
                  {t(`types.${account.type}`)}
                </span>
                <span
                  id={recordedId}
                  className="text-muted-foreground hidden text-sm whitespace-nowrap tabular-nums @3xl:block"
                >
                  {recordedText}
                </span>
                <span id={balanceId} className="text-right whitespace-nowrap tabular-nums">
                  <span data-account-balance="" className="font-medium">
                    {balance.amount}
                  </span>
                  <span className="text-muted-foreground ml-1.5 text-xs">{balance.label}</span>
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
