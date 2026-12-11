import { useEffect, useMemo, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { validationText } from '@/i18n/zod-error-map'
import { useTranslation } from 'react-i18next'
import { Input } from '@/components/ui/input'
import { AmountInput } from '@/components/ui/amount-input'
import { useAmountInputMessages } from '@/components/ui/use-amount-input-messages'
import {
  decimalField,
  formatDecimalInput,
  parseDecimalInput,
  type AmountInputMessages,
} from '@/lib/amount-input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorBanner } from '@/components/ui/error-banner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SUPPORTED_CURRENCIES } from '@/lib/constants'
import { useAccountStore } from '@/stores/account-store'
import type { InvestmentWithPrice, QuoteIntent } from '@/stores/investment-store'

const INVESTMENT_TYPES = [
  'stock',
  'etf',
  'crypto',
  'bond',
  'mutual_fund',
  'cetes',
  'other',
] as const
const PRICE_PROVIDERS = ['manual', 'alpha_vantage', 'finnhub', 'coingecko'] as const
/** The fields that describe a holding's price binding. Untouched, an edit keeps the binding. */
const QUOTE_FIELDS = [
  'priceProvider',
  'instrumentId',
  'exchange',
  'quoteCurrency',
  'manualPriceDecimal',
] as const
const investmentSchema = (amountMessages: AmountInputMessages) =>
  z
    .object({
      symbol: z
        .string()
        .min(1)
        .transform((value) => value.toUpperCase()),
      name: z.string().min(1),
      type: z.enum(INVESTMENT_TYPES),
      quantityDecimal: decimalField(amountMessages),
      costBasisKnown: z.boolean(),
      avgCostDecimal: z.string().trim(),
      currency: z.string().min(1),
      accountId: z.string().optional(),
      notes: z.string().optional(),
      priceProvider: z.enum(PRICE_PROVIDERS).optional(),
      instrumentId: z.string().trim().optional(),
      exchange: z.string().trim().optional(),
      quoteCurrency: z.string().optional(),
      manualPriceDecimal: z.string().trim().optional(),
    })
    .superRefine((value, context) => {
      const avgCost = parseDecimalInput(value.avgCostDecimal)
      if (value.costBasisKnown && !avgCost.ok) {
        context.addIssue({
          code: 'custom',
          path: ['avgCostDecimal'],
          message: amountMessages[avgCost.problem],
        })
      }
      if (value.priceProvider && !value.instrumentId?.trim()) {
        context.addIssue({
          code: 'custom',
          path: ['instrumentId'],
          message: validationText('instrumentRequired'),
        })
      }
      const manualPrice = parseDecimalInput(value.manualPriceDecimal ?? '')
      if (value.priceProvider === 'manual' && !manualPrice.ok) {
        context.addIssue({
          code: 'custom',
          path: ['manualPriceDecimal'],
          message: amountMessages[manualPrice.problem],
        })
      }
      if (
        value.priceProvider &&
        value.priceProvider !== 'manual' &&
        !value.exchange?.trim() &&
        value.priceProvider !== 'coingecko'
      ) {
        context.addIssue({
          code: 'custom',
          path: ['exchange'],
          message: validationText('exchangeRequired'),
        })
      }
    })
    // Typed decimals leave as plain decimals: "1,234.5" is stored as "1234.5".
    .transform((value) => ({
      ...value,
      avgCostDecimal: plainDecimal(value.avgCostDecimal),
      manualPriceDecimal:
        value.manualPriceDecimal === undefined ? undefined : plainDecimal(value.manualPriceDecimal),
    }))

function plainDecimal(text: string): string {
  const parsed = parseDecimalInput(text)
  return parsed.ok ? parsed.decimal : text.trim()
}

type InvestmentFormFields = z.input<ReturnType<typeof investmentSchema>>
export type InvestmentFormValues = z.output<ReturnType<typeof investmentSchema>>

interface InvestmentFormProps {
  investment?: InvestmentWithPrice
  /** A new holding's account; an edited holding keeps its own. */
  defaultAccountId?: string
  /** A new holding's cost currency. Without one the field starts empty; there is no fallback. */
  defaultCurrency?: string
  /** `quoteIntent` says what saving does to the holding's price: keep, clear or replace it. */
  onSubmit: (data: InvestmentFormValues, quoteIntent: QuoteIntent) => void
  isLoading?: boolean
  onDirtyChange?: (isDirty: boolean) => void
}

export function InvestmentForm({
  investment,
  defaultAccountId,
  defaultCurrency,
  onSubmit,
  isLoading,
  onDirtyChange,
}: InvestmentFormProps) {
  const { t } = useTranslation('investments')
  const { t: tCommon } = useTranslation('common')
  const amountMessages = useAmountInputMessages()
  const schema = useMemo(() => investmentSchema(amountMessages), [amountMessages])
  const {
    accounts,
    archivedAccounts,
    isLoading: accountsLoading,
    fetchError: accountsFetchError,
  } = useAccountStore()
  const initialAccountId = investment ? (investment.account_id ?? undefined) : defaultAccountId
  const initialCurrency = investment?.currency ?? defaultCurrency ?? ''
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors, isDirty, dirtyFields },
  } = useForm<InvestmentFormFields, unknown, InvestmentFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      symbol: investment?.symbol ?? '',
      name: investment?.name ?? '',
      type: investment?.type ?? 'stock',
      quantityDecimal: formatDecimalInput(investment?.quantityDecimal ?? '0'),
      costBasisKnown: investment?.costBasisKnown ?? false,
      avgCostDecimal: formatDecimalInput(investment?.avgCostBasisDecimal ?? '0'),
      currency: initialCurrency,
      accountId: initialAccountId,
      notes: investment?.notes ?? '',
      priceProvider: investment?.priceProvider ?? undefined,
      instrumentId: investment?.priceInstrumentId ?? investment?.symbol ?? '',
      exchange: investment?.priceExchange ?? '',
      quoteCurrency: investment?.currentPriceCurrency ?? initialCurrency,
      manualPriceDecimal:
        investment?.priceProvider === 'manual'
          ? formatDecimalInput(investment.currentPriceDecimal ?? '')
          : '',
    },
  })
  // eslint-disable-next-line react-hooks/incompatible-library -- react-hook-form watch
  const typeValue = watch('type')
  const currencyValue = watch('currency')
  const accountValue = watch('accountId')
  const costBasisKnown = watch('costBasisKnown')
  const provider = watch('priceProvider')
  const quoteCurrency = watch('quoteCurrency')

  useEffect(() => onDirtyChange?.(isDirty), [isDirty, onDirtyChange])

  // Investment and crypto accounts, plus whichever account the holding already belongs to.
  const accountOptions = accounts.filter(
    (account) =>
      account.type === 'investment' || account.type === 'crypto' || account.id === accountValue
  )
  const archivedChoice = archivedAccounts.find((account) => account.id === accountValue)
  if (archivedChoice) accountOptions.push(archivedChoice)

  return (
    <form
      onSubmit={handleSubmit((values) => {
        const touched = QUOTE_FIELDS.some((field) => dirtyFields[field])
        onSubmit(values, !touched ? 'keep' : values.priceProvider ? 'replace' : 'clear')
      })}
      className="space-y-5"
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label={t('form.symbol')} error={errors.symbol?.message} id="inv-symbol">
          <Input
            id="inv-symbol"
            autoFocus
            className="uppercase"
            aria-invalid={!!errors.symbol}
            aria-describedby={errors.symbol ? 'inv-symbol-error' : undefined}
            {...register('symbol')}
          />
        </Field>
        <Field label={t('form.name')} error={errors.name?.message} id="inv-name">
          <Input
            id="inv-name"
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? 'inv-name-error' : undefined}
            {...register('name')}
          />
        </Field>
      </div>

      <Field label={t('form.type')} id="inv-type">
        <Select
          value={typeValue}
          onValueChange={(value) =>
            setValue('type', value as InvestmentFormValues['type'], { shouldDirty: true })
          }
        >
          <SelectTrigger id="inv-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {INVESTMENT_TYPES.map((type) => (
              <SelectItem key={type} value={type}>
                {t(`types.${type}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <div className="grid grid-cols-2 gap-4">
        <Field label={t('form.shares')} error={errors.quantityDecimal?.message} id="inv-shares">
          <AmountInput
            id="inv-shares"
            aria-invalid={!!errors.quantityDecimal}
            aria-describedby={errors.quantityDecimal ? 'inv-shares-error' : undefined}
            {...register('quantityDecimal')}
          />
        </Field>
        <Field
          label={t('form.currency')}
          error={errors.currency ? t('form.currencyRequired') : undefined}
          id="inv-currency"
        >
          <Select
            value={currencyValue}
            onValueChange={(value) =>
              setValue('currency', value, { shouldDirty: true, shouldValidate: true })
            }
          >
            <SelectTrigger
              id="inv-currency"
              aria-invalid={!!errors.currency}
              aria-describedby={errors.currency ? 'inv-currency-error' : undefined}
            >
              <SelectValue placeholder={t('form.currencyPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {SUPPORTED_CURRENCIES.map((currency) => (
                <SelectItem key={currency} value={currency}>
                  {currency}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>

      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" {...register('costBasisKnown')} />
        {t('form.costBasisKnown')}
      </label>
      <Field label={t('form.avgCost')} error={errors.avgCostDecimal?.message} id="inv-avg-cost">
        <AmountInput
          id="inv-avg-cost"
          disabled={!costBasisKnown}
          aria-invalid={!!errors.avgCostDecimal}
          aria-describedby={errors.avgCostDecimal ? 'inv-avg-cost-error' : undefined}
          {...register('avgCostDecimal')}
        />
      </Field>

      <ErrorBanner title={t('form.accountsError')} message={accountsFetchError} />
      <Field label={t('form.account')} id="inv-account">
        {accountsLoading ? (
          <Skeleton className="h-10 w-full" />
        ) : (
          <Select
            value={accountValue ?? 'none'}
            onValueChange={(value) =>
              setValue('accountId', value === 'none' ? undefined : value, { shouldDirty: true })
            }
            disabled={!!accountsFetchError}
          >
            <SelectTrigger id="inv-account">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t('form.noAccount')}</SelectItem>
              {accountOptions.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </Field>

      <div className="border-border space-y-4 rounded-lg border p-4">
        <div>
          <p className="text-sm font-semibold">{t('form.valuationIdentity')}</p>
          <p className="text-muted-foreground text-xs">{t('form.valuationIdentityHelp')}</p>
        </div>
        <Field label={t('form.priceProvider')} id="inv-provider">
          <Select
            value={provider ?? 'none'}
            onValueChange={(value) =>
              setValue(
                'priceProvider',
                value === 'none' ? undefined : (value as InvestmentFormValues['priceProvider']),
                { shouldDirty: true }
              )
            }
          >
            <SelectTrigger id="inv-provider">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t('form.noPrice')}</SelectItem>
              {PRICE_PROVIDERS.map((item) => (
                <SelectItem key={item} value={item}>
                  {t(`providers.${item}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {provider ? (
          <>
            <Field
              label={t('form.instrumentId')}
              error={errors.instrumentId?.message}
              id="inv-instrument-id"
            >
              <Input id="inv-instrument-id" {...register('instrumentId')} />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label={t('form.exchange')} error={errors.exchange?.message} id="inv-exchange">
                <Input id="inv-exchange" {...register('exchange')} />
              </Field>
              <Field label={t('form.quoteCurrency')} id="inv-quote-currency">
                <Select
                  value={quoteCurrency}
                  onValueChange={(value) => setValue('quoteCurrency', value, { shouldDirty: true })}
                >
                  <SelectTrigger id="inv-quote-currency">
                    <SelectValue placeholder={currencyValue} />
                  </SelectTrigger>
                  <SelectContent>
                    {SUPPORTED_CURRENCIES.map((currency) => (
                      <SelectItem key={currency} value={currency}>
                        {currency}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            {provider === 'manual' ? (
              <Field
                label={t('form.manualPrice')}
                error={errors.manualPriceDecimal?.message}
                id="inv-manual-price"
              >
                <AmountInput id="inv-manual-price" {...register('manualPriceDecimal')} />
              </Field>
            ) : null}
          </>
        ) : null}
      </div>

      <Field label={t('form.notes')} id="notes">
        <textarea
          id="notes"
          className="border-input bg-surface min-h-[80px] w-full resize-none rounded-lg border px-3 py-2 text-sm"
          {...register('notes')}
        />
      </Field>
      <Button type="submit" className="w-full" disabled={isLoading}>
        {isLoading ? '...' : tCommon('actions.save')}
      </Button>
    </form>
  )
}

function Field({
  label,
  error,
  id,
  children,
}: {
  label: string
  error?: string
  id: string
  children: ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-destructive text-xs" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
