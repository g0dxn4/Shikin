import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { ChevronRight, CreditCard, Landmark } from 'lucide-react'
import { AccountIdentity } from '@/components/accounts/account-identity'
import { NativePanel } from '@/components/ui/native-layout'
import { formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import type { ConvertedTotal } from '@/lib/accounts-group-converted-totals'
import type { Account } from '@/types/database'

export function accountRowId(id: string) {
  return `account-row-${id}`
}

export function formatConverted(total: ConvertedTotal): string {
  return total.complete ? formatMoney(total.amountCentavos, total.preferredCurrency) : '—'
}

export function AccountGroup({
  kind,
  accounts,
  total,
  stacked,
}: {
  kind: 'bank' | 'cards'
  accounts: readonly Account[]
  total: ConvertedTotal
  stacked: boolean
}) {
  const { t } = useTranslation('accounts')
  const titleId = `accounts-group-${kind}`
  const Icon = kind === 'cards' ? CreditCard : Landmark
  return (
    <NativePanel aria-labelledby={titleId} className="min-w-0">
      <div className="border-border flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b px-4 py-3">
        <div className="min-w-0">
          <h3 id={titleId} className="flex items-center gap-2 text-sm font-semibold">
            <Icon size={16} className="text-muted-foreground shrink-0" aria-hidden="true" />
            {t(`groups.${kind}`)}
          </h3>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {t('groups.count', { count: accounts.length })}
          </p>
        </div>
        <div className="min-w-0 text-right">
          <p className="text-sm font-semibold wrap-anywhere tabular-nums">
            {formatConverted(total)}
          </p>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {total.complete
              ? `${t(kind === 'cards' ? 'mix.cardDebt' : 'groups.balance')} · ${total.preferredCurrency}`
              : t('currency.unavailable')}
          </p>
        </div>
      </div>
      <AccountRows accounts={accounts} columns={stacked && accounts.length >= 4} />
    </NativePanel>
  )
}

export function AccountRows({
  accounts,
  archived = false,
  columns = false,
}: {
  accounts: readonly Account[]
  archived?: boolean
  columns?: boolean
}) {
  return (
    <ul role="list" className={cn('grid min-w-0', columns && 'xl:grid-cols-2')}>
      {accounts.map((account) => {
        const id = accountRowId(account.id)
        const nameId = `${id}-name`
        const metadataId = `${id}-metadata`
        const balanceId = `${id}-balance`
        return (
          <li
            key={account.id}
            className={cn(
              'border-border min-w-0 border-b last:border-b-0',
              columns &&
                'xl:odd:not-last:border-r xl:last:odd:col-span-2 xl:nth-last-2:odd:border-b-0'
            )}
          >
            <Link
              id={id}
              to={`?account=${encodeURIComponent(account.id)}`}
              state={{ fromAccountList: true }}
              aria-labelledby={nameId}
              aria-describedby={`${metadataId} ${balanceId}`}
              className="hover:bg-muted/60 active:bg-muted focus-visible:ring-ring grid min-h-14 min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,auto)_auto] items-center gap-2 rounded-sm px-4 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset sm:gap-3"
            >
              <AccountIdentity
                account={account}
                archived={archived}
                nameId={nameId}
                metadataId={metadataId}
              />
              <span id={balanceId} className="min-w-0 text-right tabular-nums">
                <span data-account-balance="" className="block text-sm font-semibold wrap-anywhere">
                  {formatMoney(account.balance, account.currency)}
                </span>
                <span className="text-muted-foreground block text-xs">{account.currency}</span>
              </span>
              <ChevronRight size={16} aria-hidden="true" className="text-muted-foreground" />
            </Link>
          </li>
        )
      })}
    </ul>
  )
}
