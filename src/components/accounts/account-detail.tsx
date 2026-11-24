import { useMemo, useState, type Ref } from 'react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
import { EllipsisVertical } from 'lucide-react'
import { ActionDisclosure, type ActionDisclosureItem } from '@/components/ui/action-disclosure'
import { ProgressBar } from '@/components/ui/progress-bar'
import { AccountMaintenanceDialog } from '@/components/accounts/account-maintenance-dialog'
import { AccountRecordedHistory } from '@/components/accounts/account-recorded-history'
import { CardStatementsDialog } from '@/components/accounts/card-statements-dialog'
import { useAccountHistoryBatch } from '@/components/accounts/use-account-history-batch'
import type { AccountHistoryPoint } from '@/components/accounts/account-history-batch'
import { AccountIdentity } from '@/components/accounts/account-identity'
import { useAccountStore } from '@/stores/account-store'
import { formatNativeMoney } from '@/lib/money'
import type { Account } from '@/types/database'

const EMPTY_HISTORY: readonly AccountHistoryPoint[] = []

export function AccountDetail({
  account,
  archived,
  panelRef,
  onEdit,
  onSetPrimary,
  isSettingPrimary,
  onArchive,
  onDelete,
}: {
  account: Account
  archived: boolean
  panelRef: Ref<HTMLElement>
  onEdit: () => void
  onSetPrimary: () => void
  isSettingPrimary: boolean
  onArchive: () => void
  onDelete: () => void
}) {
  const navigate = useNavigate()
  const { t, i18n } = useTranslation('accounts')
  const { t: tHistory } = useTranslation('accountHistory')
  const { t: tStatements } = useTranslation('cardPayments')
  const refreshAccounts = useAccountStore((state) => state.fetch)
  const [maintenanceOpen, setMaintenanceOpen] = useState(false)
  const [statementsOpen, setStatementsOpen] = useState(false)
  const [showExact, setShowExact] = useState(false)
  const [showCreditDetails, setShowCreditDetails] = useState(false)

  const accountIds = useMemo(() => [account.id], [account.id])
  const history = useAccountHistoryBatch(
    accountIds,
    `${account.balance}:${account.updated_at}`,
    account.currency
  )
  const isCreditCard = account.type === 'credit_card'
  const canSetPrimary =
    !archived && !isCreditCard && account.type !== 'investment' && account.type !== 'crypto'
  const isPrimary = account.is_primary === 1
  const creditLimit = isCreditCard && account.credit_limit ? account.credit_limit : null
  const nameId = `account-${account.id}-name`
  const locatedId = `account-${account.id}-located`
  const actions: ActionDisclosureItem[] = [
    {
      label: t('viewTransactions'),
      onSelect: () => navigate(`/transactions?account=${encodeURIComponent(account.id)}`),
    },
  ]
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

  return (
    <article
      ref={panelRef}
      id={`account-${account.id}`}
      tabIndex={-1}
      aria-labelledby={nameId}
      aria-describedby={locatedId}
      aria-current="true"
      className="native-panel focus-visible:ring-ring flex min-w-0 scroll-mt-4 flex-col outline-none focus-visible:ring-2 lg:max-h-full lg:min-h-0 lg:self-start"
    >
      <span id={locatedId} className="sr-only">
        {t('link.located')}
      </span>
      <div className="flex min-w-0 shrink-0 items-start justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5">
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
      <div className="min-w-0 px-4 pt-5 pb-4 sm:px-5 sm:pb-5 lg:min-h-0 lg:overflow-auto lg:overscroll-contain">
        <div className="min-w-0">
          <p className="text-muted-foreground text-xs">{t('history.current')}</p>
          <div className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5">
            <p
              data-account-balance=""
              className="text-3xl font-semibold wrap-anywhere tabular-nums"
            >
              {formatNativeMoney(account.balance, account.currency, i18n.language, 'separate')}
            </p>
            <p className="text-muted-foreground text-xs tabular-nums">{account.currency}</p>
          </div>
        </div>
        {creditLimit !== null ? (
          <CreditDetails account={account} creditLimit={creditLimit} expanded={showCreditDetails} />
        ) : null}
        <AccountRecordedHistory
          accountName={account.name}
          points={history.series.get(account.id) ?? EMPTY_HISTORY}
          currency={account.currency}
          windowStart={history.windowStart}
          status={history.status}
          locale={i18n.language}
          showExact={showExact}
        />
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

function CreditDetails({
  account,
  creditLimit,
  expanded,
}: {
  account: Account
  creditLimit: number
  expanded: boolean
}) {
  const { t, i18n } = useTranslation('accounts')
  const available = creditLimit - Math.abs(account.balance)
  const utilization = Math.min(100, Math.round((Math.abs(account.balance) / creditLimit) * 100))
  const tone = utilization > 75 ? 'destructive' : utilization > 50 ? 'warning' : 'success'

  return (
    <div className="border-border mt-4 border-t pt-4">
      <dl className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="min-w-0">
          <dt className="text-muted-foreground text-xs">{t('credit.limit')}</dt>
          <dd className="mt-1 text-sm font-medium wrap-anywhere tabular-nums">
            {formatNativeMoney(creditLimit, account.currency, i18n.language)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground text-xs">{t('credit.available')}</dt>
          <dd
            className={`mt-1 text-sm font-medium wrap-anywhere tabular-nums ${available < 0 ? 'text-destructive' : 'text-success'}`}
          >
            {formatNativeMoney(available, account.currency, i18n.language)}
          </dd>
        </div>
        {expanded ? (
          <>
            <div className="min-w-0">
              <dt className="text-muted-foreground text-xs">{t('form.statementClosingDay')}</dt>
              <dd className="mt-1 text-sm font-medium tabular-nums">
                {account.statement_closing_day ?? '—'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-muted-foreground text-xs">{t('form.paymentDueDay')}</dt>
              <dd className="mt-1 text-sm font-medium tabular-nums">
                {account.payment_due_day ?? '—'}
              </dd>
            </div>
          </>
        ) : null}
      </dl>
      <div className="my-3 flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
        <span className="text-muted-foreground">{t('utilization.label')}</span>
        <span
          className={`font-medium tabular-nums ${tone === 'destructive' ? 'text-destructive' : tone === 'warning' ? 'text-warning' : 'text-success'}`}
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
