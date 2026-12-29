import { useState, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { EllipsisVertical } from 'lucide-react'
import { owedBalanceCentavos } from '@shikin/finance-core/valuation'
import { ActionDisclosure, type ActionDisclosureItem } from '@/components/ui/action-disclosure'
import { ProgressBar } from '@/components/ui/progress-bar'
import { AccountHoldings } from '@/components/accounts/account-holdings'
import { AccountMaintenanceDialog } from '@/components/accounts/account-maintenance-dialog'
import { useAccountPaneHold } from '@/components/accounts/account-pane-hold'
import { AccountRecentActivity } from '@/components/accounts/account-recent-activity'
import { AccountRecordedHistory } from '@/components/accounts/account-recorded-history'
import { CardStatementsDialog } from '@/components/accounts/card-statements-dialog'
import type { AccountHistoryBatch } from '@/components/accounts/use-account-history-batch'
import {
  accountHistoryInWindow,
  type AccountHistoryPoint,
} from '@/components/accounts/account-history-batch'
import { AccountIdentity } from '@/components/accounts/account-identity'
import { useAccountStore } from '@/stores/account-store'
import { formatAmountText, formatAmountWithLabel } from '@/components/accounts/amount-label'
import { cn } from '@/lib/utils'
import type { Account } from '@/types/database'
import { dateTimeFormat, formatLocale } from '@/lib/format-locale'

const EMPTY_HISTORY: readonly AccountHistoryPoint[] = []

/** The selected-account pane: balance, recorded history, holdings, facts, recent activity and actions. */
export function AccountDetail({
  account,
  archived,
  history,
  lastRecorded,
  panelRef,
  onEdit,
  onSetPrimary,
  isSettingPrimary,
  onArchive,
  onDelete,
}: {
  account: Account
  archived: boolean
  /** The page's shared batch; this pane plots only the records inside its window. */
  history: AccountHistoryBatch
  /** Latest recorded balance date, or null when there is none or history is not settled. */
  lastRecorded: string | null
  panelRef: Ref<HTMLElement>
  onEdit: () => void
  onSetPrimary: () => void
  isSettingPrimary: boolean
  onArchive: () => void
  onDelete: () => void
}) {
  const { t, i18n } = useTranslation('accounts')
  const { t: tHistory } = useTranslation('accountHistory')
  const { t: tStatements } = useTranslation('cardPayments')
  const locale = formatLocale(i18n)
  const refreshAccounts = useAccountStore((state) => state.fetch)
  const [maintenanceOpen, setMaintenanceOpen] = useState(false)
  const [statementsOpen, setStatementsOpen] = useState(false)
  const [showExact, setShowExact] = useState(false)
  const [showCreditDetails, setShowCreditDetails] = useState(false)
  useAccountPaneHold(maintenanceOpen || statementsOpen)

  const isCreditCard = account.type === 'credit_card'
  const canSetPrimary =
    !archived && !isCreditCard && account.type !== 'investment' && account.type !== 'crypto'
  const isPrimary = account.is_primary === 1
  const creditLimit = isCreditCard && account.credit_limit ? account.credit_limit : null
  const nameId = `account-${account.id}-name`
  const locatedId = `account-${account.id}-located`
  const points = accountHistoryInWindow(
    history.series.get(account.id) ?? EMPTY_HISTORY,
    history.windowStart
  )
  const dateFormat = dateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })

  const actions: ActionDisclosureItem[] = []
  if (isCreditCard) {
    actions.push({ label: tStatements('action'), onSelect: () => setStatementsOpen(true) })
  }
  actions.push({
    label: showExact ? t('history.hide') : t('history.show'),
    onSelect: () => setShowExact((current) => !current),
    expanded: showExact,
  })
  if (creditLimit !== null) {
    actions.push({
      label: showCreditDetails ? t('credit.hideDetails') : t('credit.showDetails'),
      onSelect: () => setShowCreditDetails((current) => !current),
      expanded: showCreditDetails,
    })
  }
  actions.push({ label: t('actions.edit'), onSelect: onEdit })
  if (account.account_mode !== 'snapshot_only') {
    actions.push({ label: tHistory('action'), onSelect: () => setMaintenanceOpen(true) })
  }
  if (canSetPrimary) {
    actions.push({
      label: isPrimary ? t('actions.primary') : t('actions.setPrimary'),
      onSelect: onSetPrimary,
      disabled: isPrimary || isSettingPrimary,
    })
  }
  actions.push(
    { label: t(archived ? 'unarchiveAccount' : 'archiveAccount'), onSelect: onArchive },
    { label: t('actions.delete'), onSelect: onDelete, destructive: true }
  )
  const balance = formatAmountWithLabel(account.balance, account.currency, locale)

  return (
    <article
      ref={panelRef}
      id={`account-${account.id}`}
      tabIndex={-1}
      aria-labelledby={nameId}
      aria-describedby={locatedId}
      aria-current="true"
      // Focused by script to move the reading position; no ring on a whole container.
      className="flex min-w-0 flex-col outline-none"
    >
      <span id={locatedId} className="sr-only">
        {t('link.located')}
      </span>
      <div className="flex min-w-0 items-start justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
        <AccountIdentity account={account} archived={archived} nameId={nameId} heading />
        <ActionDisclosure
          label={t('actions.more')}
          ariaLabel={`${t('actions.more')} — ${account.name}`}
          trigger={<EllipsisVertical aria-hidden="true" />}
          actions={actions}
          className="shrink-0"
          triggerClassName="min-h-11 min-w-11 px-2"
        />
      </div>

      <div className="min-w-0 px-4 pt-5 pb-6 sm:px-5">
        <p className="text-muted-foreground text-sm">{t('history.current')}</p>
        <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2">
          <p
            data-account-balance=""
            className="text-panel-figure sm:text-hero max-w-full overflow-x-auto whitespace-nowrap tabular-nums"
          >
            {balance.amount}
          </p>
          <p className="text-muted-foreground text-sm whitespace-nowrap">{balance.label}</p>
        </div>

        <AccountRecordedHistory
          accountName={account.name}
          points={points}
          currency={account.currency}
          windowStart={history.windowStart}
          status={history.status}
          locale={locale}
          showExact={showExact}
        />

        <AccountHoldings account={account} archived={archived} onEditAccount={onEdit} />

        <dl className="border-border mt-5 grid min-w-0 grid-cols-2 gap-x-4 gap-y-3 border-t pt-4">
          <Fact label={t('pane.type')}>{t(`types.${account.type}`)}</Fact>
          <Fact label={t('pane.currency')}>{account.currency}</Fact>
          <Fact label={t('pane.lastRecorded')}>
            {lastRecorded ? (
              <time dateTime={lastRecorded}>
                {dateFormat.format(new Date(`${lastRecorded}T00:00:00Z`))}
              </time>
            ) : history.status === 'ready' ? (
              t('pane.notRecorded')
            ) : (
              '—'
            )}
          </Fact>
          {creditLimit !== null ? (
            <CreditFacts account={account} creditLimit={creditLimit} expanded={showCreditDetails} />
          ) : null}
        </dl>
        {creditLimit !== null ? (
          <Utilization account={account} creditLimit={creditLimit} expanded={showCreditDetails} />
        ) : null}

        <div className="border-border mt-5 border-t pt-4">
          <AccountRecentActivity account={account.id} currency={account.currency} />
        </div>
      </div>

      {account.account_mode !== 'snapshot_only' ? (
        <AccountMaintenanceDialog
          account={account}
          open={maintenanceOpen}
          onOpenChange={setMaintenanceOpen}
        />
      ) : null}
      {isCreditCard ? (
        <CardStatementsDialog
          account={account}
          open={statementsOpen}
          onOpenChange={setStatementsOpen}
          onChanged={refreshAccounts}
        />
      ) : null}
    </article>
  )
}

function Fact({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className={cn('mt-0.5 font-medium break-words tabular-nums', className)}>{children}</dd>
    </div>
  )
}

function CreditFacts({
  account,
  creditLimit,
  expanded,
}: {
  account: Account
  creditLimit: number
  expanded: boolean
}) {
  const { t, i18n } = useTranslation('accounts')
  const locale = formatLocale(i18n)
  const available = creditLimit - owedBalanceCentavos(account.balance)
  return (
    <>
      <Fact label={t('credit.limit')}>
        {formatAmountText(creditLimit, account.currency, locale)}
      </Fact>
      <Fact
        label={t('credit.available')}
        className={available < 0 ? 'text-destructive' : undefined}
      >
        {formatAmountText(available, account.currency, locale)}
      </Fact>
      {expanded ? (
        <>
          <Fact label={t('form.statementClosingDay')}>{account.statement_closing_day ?? '—'}</Fact>
          <Fact label={t('form.paymentDueDay')}>{account.payment_due_day ?? '—'}</Fact>
        </>
      ) : null}
    </>
  )
}

function Utilization({
  account,
  creditLimit,
  expanded,
}: {
  account: Account
  creditLimit: number
  expanded: boolean
}) {
  const { t } = useTranslation('accounts')
  const owed = owedBalanceCentavos(account.balance)
  const utilization = Math.min(100, Math.round((owed / creditLimit) * 100))
  const tone = utilization > 75 ? 'destructive' : utilization > 50 ? 'warning' : 'success'
  return (
    <div className="mt-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="text-muted-foreground">{t('utilization.label')}</span>
        <span
          className={cn(
            'font-medium tabular-nums',
            tone === 'destructive' && 'text-destructive',
            tone === 'warning' && 'text-warning'
          )}
        >
          {expanded
            ? `${t(`utilization.${tone === 'destructive' ? 'high' : tone === 'warning' ? 'moderate' : 'low'}`)} · `
            : null}
          {utilization}%
        </span>
      </div>
      <ProgressBar value={utilization} size="sm" color={tone} ariaLabel={t('utilization.label')} />
    </div>
  )
}
