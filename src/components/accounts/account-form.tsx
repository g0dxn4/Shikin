import { useEffect, useMemo, type BaseSyntheticEvent } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslation } from 'react-i18next'
import { Input } from '@/components/ui/input'
import { AmountInput } from '@/components/ui/amount-input'
import { useAmountInputMessages } from '@/components/ui/use-amount-input-messages'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SUPPORTED_CURRENCIES } from '@/lib/constants'
import { useCurrencyStore } from '@/stores/currency-store'
import type { Account } from '@/types/database'
import { accountValuationDeclaration } from '@shikin/finance-core/reconciliation'
import dayjs from 'dayjs'
import {
  amountField,
  formatAmountInput,
  optionalAmountField,
  type AmountInputMessages,
} from '@/lib/amount-input'
import { cn } from '@/lib/utils'
import {
  ACCOUNT_COLOR_SWATCHES,
  ACCOUNT_TYPE_ICONS,
  accountAccentColor,
  accountCardSurfaceStyle,
  toColorPickerValue,
} from './account-visuals'

const ACCOUNT_TYPES = [
  'checking',
  'savings',
  'credit_card',
  'cash',
  'investment',
  'crypto',
  'other',
] as const
const isAccountFormType = (type: Account['type']): type is (typeof ACCOUNT_TYPES)[number] =>
  ACCOUNT_TYPES.includes(type as (typeof ACCOUNT_TYPES)[number])

const accountSchema = (amountMessages: AmountInputMessages) =>
  z
    .object({
      name: z.string().min(1),
      type: z.enum(ACCOUNT_TYPES),
      currency: z.string().min(1),
      balance: amountField(amountMessages, 'any'),
      accountMode: z.enum(['transactional', 'snapshot_only']).optional(),
      valuationMode: z.enum(['cash_plus_holdings', 'portfolio_snapshot', 'unresolved']).optional(),
      observedDate: z.string().optional(),
      icon: z.string().nullable().optional(),
      color: z.string().nullable().optional(),
      creditLimit: optionalAmountField(amountMessages, 'nonNegative'),
      statementClosingDay: z.number().int().min(1).max(31).nullable().optional(),
      paymentDueDay: z.number().int().min(1).max(31).nullable().optional(),
    })
    .refine(
      (data) => !['investment', 'crypto'].includes(data.type) || data.valuationMode !== undefined,
      { path: ['valuationMode'], message: 'Choose balance ownership explicitly.' }
    )

type AccountFormFields = z.input<ReturnType<typeof accountSchema>>
export type AccountFormValues = z.output<ReturnType<typeof accountSchema>>

interface AccountFormProps {
  account?: Account
  onSubmit: (data: AccountFormValues, event?: BaseSyntheticEvent) => void
  isLoading?: boolean
  onDirtyChange?: (isDirty: boolean) => void
}

export function AccountForm({ account, onSubmit, isLoading, onDirtyChange }: AccountFormProps) {
  const { t } = useTranslation('accounts')
  const { t: tCommon } = useTranslation('common')
  const amountMessages = useAmountInputMessages()
  const schema = useMemo(() => accountSchema(amountMessages), [amountMessages])

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors, isDirty, dirtyFields },
  } = useForm<AccountFormFields, unknown, AccountFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: account?.name ?? '',
      type: account && isAccountFormType(account.type) ? account.type : 'checking',
      // A new account is denominated in the ledger's main currency; when none is configured the
      // owner must choose one. There is no USD fallback.
      currency: account?.currency ?? useCurrencyStore.getState().mainCurrency ?? '',
      balance: account ? formatAmountInput(account.balance) : '0.00',
      accountMode: account?.account_mode ?? 'transactional',
      valuationMode: account
        ? accountValuationDeclaration({
            type: account.type,
            accountMode: account.account_mode,
            valuationMode: account.valuation_mode,
          })
        : undefined,
      observedDate: dayjs().format('YYYY-MM-DD'),
      icon: account?.icon ?? null,
      color: account?.color ?? null,
      creditLimit:
        account?.credit_limit !== null && account?.credit_limit !== undefined
          ? formatAmountInput(account.credit_limit)
          : '',
      statementClosingDay: account?.statement_closing_day ?? null,
      paymentDueDay: account?.payment_due_day ?? null,
    },
  })

  // eslint-disable-next-line react-hooks/incompatible-library -- react-hook-form watch is inherently mutable
  const typeValue = watch('type')
  const currencyValue = watch('currency')
  const valuationMode = watch('valuationMode')
  const accountMode = watch('accountMode')
  const nameValue = watch('name')
  const colorValue = watch('color')

  useEffect(() => {
    onDirtyChange?.(isDirty)
  }, [isDirty, onDirtyChange])

  const PreviewIcon = ACCOUNT_TYPE_ICONS[typeValue]

  return (
    <form
      onSubmit={handleSubmit((values, event) =>
        onSubmit(
          {
            ...values,
            observedDate:
              !account || dirtyFields.balance || dirtyFields.observedDate
                ? values.observedDate
                : undefined,
          },
          event
        )
      )}
      className="space-y-5"
    >
      <div className="space-y-1.5">
        <Label htmlFor="name">{t('form.name')}</Label>
        <Input
          id="name"
          placeholder={t('form.namePlaceholder')}
          autoFocus
          aria-invalid={!!errors.name}
          aria-describedby={errors.name ? 'name-error' : undefined}
          {...register('name')}
        />
        {errors.name && (
          <p id="name-error" className="text-destructive text-xs" role="alert">
            {errors.name.message}
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="account-type">{t('form.type')}</Label>
        <Select
          value={typeValue}
          onValueChange={(val) =>
            setValue('type', val as AccountFormValues['type'], { shouldDirty: true })
          }
        >
          <SelectTrigger id="account-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACCOUNT_TYPES.map((type) => (
              <SelectItem key={type} value={type}>
                {t(`types.${type}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="account-currency">{t('form.currency')}</Label>
          <Select
            value={currencyValue}
            onValueChange={(val) =>
              setValue('currency', val, { shouldDirty: true, shouldValidate: true })
            }
          >
            <SelectTrigger
              id="account-currency"
              aria-invalid={!!errors.currency}
              aria-describedby={errors.currency ? 'account-currency-error' : undefined}
            >
              <SelectValue placeholder={t('form.chooseCurrency')} />
            </SelectTrigger>
            <SelectContent>
              {SUPPORTED_CURRENCIES.map((cur) => (
                <SelectItem key={cur} value={cur}>
                  {cur}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {errors.currency && (
            <p id="account-currency-error" className="text-destructive text-xs" role="alert">
              {t('form.currencyRequired')}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="balance">{t('form.balance')}</Label>
          <AmountInput
            id="balance"
            aria-invalid={!!errors.balance}
            aria-describedby={errors.balance ? 'balance-error' : undefined}
            {...register('balance')}
          />
          {errors.balance && (
            <p id="balance-error" className="text-destructive text-xs" role="alert">
              {errors.balance.message}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="account-mode">{t('form.accountMode')}</Label>
        <Select
          value={accountMode}
          onValueChange={(value) =>
            setValue('accountMode', value as AccountFormValues['accountMode'], {
              shouldDirty: true,
            })
          }
        >
          <SelectTrigger id="account-mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="transactional">{t('form.transactional')}</SelectItem>
            <SelectItem value="snapshot_only">{t('form.snapshotOnly')}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="valuation-mode">{t('form.valuationMode')}</Label>
        <Select
          value={valuationMode ?? ''}
          onValueChange={(value) =>
            setValue('valuationMode', value as AccountFormValues['valuationMode'], {
              shouldDirty: true,
              shouldValidate: true,
            })
          }
        >
          <SelectTrigger
            id="valuation-mode"
            aria-describedby="valuation-help"
            aria-invalid={!!errors.valuationMode}
          >
            <SelectValue placeholder={t('form.chooseValuationMode')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="cash_plus_holdings">{t('form.cashPlusHoldings')}</SelectItem>
            <SelectItem value="portfolio_snapshot">{t('form.portfolioSnapshot')}</SelectItem>
            <SelectItem value="unresolved">{t('form.unresolved')}</SelectItem>
          </SelectContent>
        </Select>
        <p id="valuation-help" className="text-muted-foreground text-xs">
          {t('form.valuationHelp')}
        </p>
        {errors.valuationMode && (
          <p className="text-destructive text-xs" role="alert">
            {t('form.chooseValuationMode')}
          </p>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="observed-date">{t('form.observedDate')}</Label>
        <Input
          id="observed-date"
          type="date"
          max={dayjs().format('YYYY-MM-DD')}
          aria-describedby="observed-date-help"
          {...register('observedDate')}
        />
        <p id="observed-date-help" className="text-muted-foreground text-xs">
          {t('form.observedDateHelp')}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="account-icon">{t('form.icon')}</Label>
        <Input
          id="account-icon"
          {...register('icon', { setValueAs: (value) => (value === '' ? null : value) })}
        />
      </div>

      <div className="space-y-2">
        <div className="space-y-1.5">
          <Label htmlFor="account-color">{t('form.color')}</Label>
          <p id="account-color-help" className="text-muted-foreground text-xs">
            {t('form.colorHelp')}
          </p>
        </div>
        <figure
          className="border-border min-w-0 rounded-xl border px-3 py-3"
          style={accountCardSurfaceStyle(colorValue)}
          aria-label={t('form.colorPreview')}
        >
          <div className="flex items-start gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
              style={{
                backgroundColor: `color-mix(in srgb, ${accountAccentColor(colorValue)} 18%, var(--color-surface))`,
                color: accountAccentColor(colorValue),
              }}
              aria-hidden="true"
            >
              <PreviewIcon size={18} />
            </div>
            <div className="min-w-0">
              <p className="text-foreground text-sm font-semibold break-words">
                {(nameValue ?? '').trim() ? nameValue : t('form.namePlaceholder')}
              </p>
              <p className="text-muted-foreground mt-1 text-xs">{t(`types.${typeValue}`)}</p>
            </div>
          </div>
        </figure>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('form.colorSwatches')}>
          {ACCOUNT_COLOR_SWATCHES.map((swatch) => {
            const selected = (colorValue ?? '').trim().toLowerCase() === swatch.value
            return (
              <button
                key={swatch.value}
                type="button"
                aria-label={t(`form.colors.${swatch.key}`)}
                aria-pressed={selected}
                onClick={() => setValue('color', swatch.value, { shouldDirty: true })}
                className={cn(
                  'focus-visible:ring-ring border-border h-11 w-11 rounded-full border focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none',
                  selected ? 'ring-ring ring-2 ring-offset-2' : ''
                )}
                style={{ backgroundColor: swatch.value }}
              />
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="account-color-picker"
            type="color"
            value={toColorPickerValue(colorValue)}
            onChange={(event) => setValue('color', event.target.value, { shouldDirty: true })}
            aria-label={t('form.colorPicker')}
            className="h-11 w-11 cursor-pointer p-1"
          />
          <Input
            id="account-color"
            aria-describedby="account-color-help"
            placeholder="#3d6ea8"
            className="min-w-0 flex-1"
            {...register('color', { setValueAs: (value) => (value === '' ? null : value) })}
          />
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => setValue('color', null, { shouldDirty: true })}
          >
            {t('form.colorClear')}
          </Button>
        </div>
      </div>

      {typeValue === 'credit_card' && (
        <div className="border-border bg-muted/40 rounded-lg border p-4">
          <div className="mb-3">
            <p className="text-sm font-semibold">{t('form.creditDetails')}</p>
            <p className="text-muted-foreground text-xs">{t('form.creditDetailsDescription')}</p>
          </div>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="credit-limit">{t('form.creditLimit')}</Label>
              <AmountInput
                id="credit-limit"
                aria-invalid={!!errors.creditLimit}
                aria-describedby={errors.creditLimit ? 'credit-limit-error' : undefined}
                {...register('creditLimit')}
              />
              {errors.creditLimit && (
                <p id="credit-limit-error" className="text-destructive text-xs" role="alert">
                  {errors.creditLimit.message}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="statement-closing-day">{t('form.statementClosingDay')}</Label>
                <Input
                  id="statement-closing-day"
                  type="number"
                  min="1"
                  max="31"
                  step="1"
                  aria-invalid={!!errors.statementClosingDay}
                  aria-describedby={
                    errors.statementClosingDay ? 'statement-closing-day-error' : undefined
                  }
                  {...register('statementClosingDay', {
                    setValueAs: (value) => (value === '' ? null : Number(value)),
                  })}
                />
                {errors.statementClosingDay && (
                  <p
                    id="statement-closing-day-error"
                    className="text-destructive text-xs"
                    role="alert"
                  >
                    {errors.statementClosingDay.message}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="payment-due-day">{t('form.paymentDueDay')}</Label>
                <Input
                  id="payment-due-day"
                  type="number"
                  min="1"
                  max="31"
                  step="1"
                  aria-invalid={!!errors.paymentDueDay}
                  aria-describedby={errors.paymentDueDay ? 'payment-due-day-error' : undefined}
                  {...register('paymentDueDay', {
                    setValueAs: (value) => (value === '' ? null : Number(value)),
                  })}
                />
                {errors.paymentDueDay && (
                  <p id="payment-due-day-error" className="text-destructive text-xs" role="alert">
                    {errors.paymentDueDay.message}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <Button type="submit" className="w-full" disabled={isLoading}>
        {isLoading ? '...' : tCommon('actions.save')}
      </Button>
    </form>
  )
}
