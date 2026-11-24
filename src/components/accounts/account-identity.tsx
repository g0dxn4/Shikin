import { useTranslation } from 'react-i18next'
import { Landmark } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { ACCOUNT_TYPE_ICONS, accountIconAccentStyle } from '@/components/accounts/account-visuals'
import type { Account } from '@/types/database'

export function AccountIdentity({
  account,
  archived,
  nameId,
  metadataId,
  heading = false,
}: {
  account: Account
  archived: boolean
  nameId: string
  metadataId?: string
  heading?: boolean
}) {
  const { t } = useTranslation('accounts')
  const TypeIcon = ACCOUNT_TYPE_ICONS[account.type] ?? Landmark
  const iconStyle = accountIconAccentStyle(account.color)
  const Name = heading ? 'h2' : 'span'

  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        className={`account-type-mark flex size-9 shrink-0 items-center justify-center rounded-md ${iconStyle ? '' : 'bg-muted text-accent'}`}
        style={iconStyle}
        aria-hidden="true"
      >
        <TypeIcon size={17} />
      </span>
      <div className="min-w-0">
        <Name
          id={nameId}
          className={`block font-semibold wrap-anywhere ${heading ? 'text-xl' : 'text-sm'}`}
        >
          {account.name}
        </Name>
        <div id={metadataId} className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-muted-foreground text-xs">{t(`types.${account.type}`)}</span>
          {account.is_primary === 1 && !archived ? (
            <Badge variant="outline" className="text-accent border-accent/40 text-xs">
              {t('actions.primaryBadge')}
            </Badge>
          ) : null}
          {archived ? (
            <Badge variant="outline" className="text-xs">
              {t('archived.badge')}
            </Badge>
          ) : null}
        </div>
      </div>
    </div>
  )
}
