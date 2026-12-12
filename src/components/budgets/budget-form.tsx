import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslation } from 'react-i18next'
import {
  normalizeReportScope,
  inspectReportScope,
  type NormalizedReportScope,
} from '@shikin/finance-core'
import { Input } from '@/components/ui/input'
import { AmountInput } from '@/components/ui/amount-input'
import { useAmountInputMessages } from '@/components/ui/use-amount-input-messages'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { CurrencyControl, ScopeControls, scopedSelectClass } from './scoped-controls'
import { Disclosure } from './scoped-result'
import {
  readScopedSnapshot,
  storedBudgetScope,
  type ScopedSnapshot,
} from '@/lib/scoped-report-read'
import { useCurrencyStore } from '@/stores/currency-store'
import type { BudgetWithStatus, BudgetFormData } from '@/stores/budget-store'
import { amountField, formatAmountInput, type AmountInputMessages } from '@/lib/amount-input'
import { fromCentavos } from '@/lib/money'
import { getErrorMessage } from '@/lib/errors'

const budgetSchema = (amountMessages: AmountInputMessages) =>
  z.object({
    name: z.string().trim().min(1),
    amount: amountField(amountMessages),
    period: z.enum(['weekly', 'monthly', 'yearly']),
    currency: z.string().min(1),
    basis: z.enum(['gross_cashflow', 'net_consumption']),
    isActive: z.boolean(),
    applyToPastPeriods: z.boolean().optional(),
  })
type Fields = z.input<ReturnType<typeof budgetSchema>>
type Values = z.output<ReturnType<typeof budgetSchema>>
export type BudgetFormValues = Partial<BudgetFormData>
interface BudgetFormProps {
  budget?: Pick<BudgetWithStatus, 'current'>
  initialSnapshot?: ScopedSnapshot
  stale?: boolean
  onSubmit: (data: BudgetFormValues) => void
  isLoading?: boolean
  onDirtyChange?: (isDirty: boolean) => void
}
export function BudgetForm({
  budget: inspection,
  initialSnapshot,
  stale,
  onSubmit,
  isLoading,
  onDirtyChange,
}: BudgetFormProps) {
  const budget = inspection?.current
  const historyId = useId()
  const { t } = useTranslation('budgets')
  const { t: tCommon } = useTranslation('common')
  const amountMessages = useAmountInputMessages()
  const schema = useMemo(
    () =>
      budgetSchema({
        ...amountMessages,
        empty: t('scoped.amountRequired'),
        zero: t('scoped.amountRequired'),
      }),
    [amountMessages, t]
  )
  const authorityMain = useCurrencyStore((state) => state.mainCurrency)
  const [initialAuthority] = useState(authorityMain)
  const [snapshot, setSnapshot] = useState<ScopedSnapshot | null>(initialSnapshot ?? null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [explicitCurrency, setExplicitCurrency] = useState(Boolean(budget))
  // The database default may arrive after the user chose a currency; it never replaces a choice.
  const currencyChosen = useRef(Boolean(budget))
  const [scope, setScope] = useState<NormalizedReportScope | null>(() => {
    try {
      return normalizeReportScope(budget ? storedBudgetScope(budget) : undefined)
    } catch {
      return null
    }
  })
  const [scopeDirty, setScopeDirty] = useState(false)
  const {
    register,
    getValues,
    handleSubmit,
    setValue,
    watch,
    formState: { errors, isDirty },
  } = useForm<Fields, unknown, Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: budget?.name ?? '',
      amount: budget ? formatAmountInput(budget.amount) : '',
      period: budget?.period ?? 'monthly',
      currency: budget?.currency ?? '',
      basis: budget?.basis ?? 'gross_cashflow',
      isActive: budget ? budget.is_active === 1 : true,
      ...(budget ? { applyToPastPeriods: false } : {}),
    },
  })
  // eslint-disable-next-line react-hooks/incompatible-library -- react-hook-form watch
  const currency = watch('currency')
  const basis = watch('basis')
  const period = watch('period')
  useEffect(() => {
    if (initialSnapshot) return
    let cancelled = false
    void readScopedSnapshot()
      .then((data) => {
        if (cancelled) return
        setSnapshot(data)
        setLoadError(null)
        if (!currencyChosen.current) setValue('currency', data.mainCurrency ?? '')
      })
      .catch((error) => {
        if (!cancelled) setLoadError(getErrorMessage(error))
      })
    return () => {
      cancelled = true
    }
  }, [initialSnapshot, retry, setValue])
  useEffect(() => {
    onDirtyChange?.(isDirty || scopeDirty || (explicitCurrency && !budget))
  }, [isDirty, scopeDirty, explicitCurrency, budget, onDirtyChange])
  const mismatch =
    !budget &&
    !explicitCurrency &&
    snapshot?.mainCurrency &&
    authorityMain !== initialAuthority &&
    snapshot.mainCurrency !== authorityMain
  const scopeIssues = scope && snapshot ? inspectReportScope(scope, snapshot).issues : []
  const changeScope = (next: NormalizedReportScope) => {
    setScope(next)
    setScopeDirty(true)
  }
  const categoryValue =
    scope?.categoryIds.length === 1
      ? (scope.categoryIds[0] ?? '__uncategorized')
      : scope?.categoryIds.length
        ? '__multiple'
        : '__all'
  return (
    <form
      className="min-w-0 space-y-5"
      onSubmit={handleSubmit((data) => {
        if (!scope || !snapshot || mismatch || stale) return
        if (budget) {
          const nextScope = normalizeReportScope(scope)
          let scopeChanged = scopeDirty
          if (scopeDirty) {
            try {
              scopeChanged =
                JSON.stringify(nextScope) !==
                JSON.stringify(normalizeReportScope(storedBudgetScope(budget)))
            } catch {
              // An explicitly replaced invalid original is necessarily changed.
            }
          }
          onSubmit({
            ...(getValues('name') !== budget.name ? { name: data.name } : {}),
            ...(data.currency !== budget.currency ? { currency: data.currency } : {}),
            ...(data.amount !== fromCentavos(budget.amount) || data.currency !== budget.currency
              ? { amount: data.amount }
              : {}),
            ...(data.period !== budget.period ? { period: data.period } : {}),
            ...(data.basis !== budget.basis ? { basis: data.basis } : {}),
            ...(data.isActive !== (budget.is_active === 1) ? { isActive: data.isActive } : {}),
            ...(data.applyToPastPeriods ? { applyToPastPeriods: true } : {}),
            ...(scopeChanged
              ? {
                  scope: Object.values(nextScope).every((values) => values.length === 0)
                    ? {}
                    : nextScope,
                }
              : {}),
          })
          return
        }
        onSubmit({
          ...data,
          amount: data.amount,
          scope: normalizeReportScope(scope),
          ...(!budget && !explicitCurrency && snapshot.mainCurrency
            ? { expectedMainCurrency: snapshot.mainCurrency }
            : {}),
        })
      })}
    >
      {!snapshot && !loadError && <p role="status">{t('scoped.loading')}</p>}
      {loadError && (
        <div role="alert">
          <p>{loadError}</p>
          <Button type="button" variant="outline" onClick={() => setRetry((n) => n + 1)}>
            {t('scoped.refresh')}
          </Button>
        </div>
      )}
      {mismatch && (
        <p role="alert" className="text-warning text-sm">
          {t('currency.changedWhileOpen')}
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="budget-name">{t('form.name')}</Label>
        <Input
          autoFocus
          id="budget-name"
          aria-invalid={!!errors.name}
          aria-describedby={errors.name ? 'budget-name-error' : undefined}
          {...register('name')}
        />
        {errors.name && (
          <p id="budget-name-error" role="alert" className="text-destructive text-xs">
            {t('scoped.nameRequired')}
          </p>
        )}
      </div>
      <label className="grid gap-1.5 text-sm">
        {t('form.category')}
        <select
          className={scopedSelectClass}
          value={categoryValue}
          disabled={!scope || !snapshot}
          onChange={(e) => {
            if (scope)
              changeScope({
                ...scope,
                categoryIds:
                  e.target.value === '__all'
                    ? []
                    : [e.target.value === '__uncategorized' ? null : e.target.value],
              })
          }}
        >
          <option value="__all">{t('scoped.allCategories')}</option>
          <option value="__uncategorized">{t('scoped.uncategorized')}</option>
          {categoryValue === '__multiple' && (
            <option value="__multiple">{t('scoped.multipleCategories')}</option>
          )}
          {scope?.categoryIds
            .filter((id) => id !== null && !snapshot?.categories.some((c) => c.id === id))
            .map((id) => (
              <option key={id!} value={id!}>
                {t('scoped.missingReference')}: {id}
              </option>
            ))}
          {snapshot?.categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="budget-amount">
            {t('form.amountWithCurrency', { currency: currency || '—' })}
          </Label>
          <AmountInput
            id="budget-amount"
            aria-invalid={!!errors.amount}
            aria-describedby="budget-amount-help"
            {...register('amount')}
          />
          <p id="budget-amount-help" className="text-muted-foreground text-xs">
            {t('scoped.currencyReentry')}
          </p>
          {errors.amount && (
            <p role="alert" className="text-destructive text-xs">
              {errors.amount.message}
            </p>
          )}
        </div>
        <label className="grid content-start gap-1.5 text-sm">
          {t('form.period')}
          <select
            className={scopedSelectClass}
            value={period}
            onChange={(e) =>
              setValue('period', e.target.value as Fields['period'], { shouldDirty: true })
            }
          >
            {(['weekly', 'monthly', 'yearly'] as const).map((p) => (
              <option key={p} value={p}>
                {t(`periods.${p}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Disclosure summary={t('scoped.definition')}>
        <div className="space-y-3">
          <CurrencyControl
            value={currency}
            onChange={(value) => {
              currencyChosen.current = true
              setExplicitCurrency(true)
              if (value !== currency) {
                setValue('currency', value, { shouldDirty: true })
                setValue('amount', '', { shouldDirty: true })
              }
            }}
          />
          <label className="grid gap-1 text-sm">
            {t('scoped.basis')}
            <select
              className={scopedSelectClass}
              value={basis}
              onChange={(e) =>
                setValue('basis', e.target.value as Fields['basis'], { shouldDirty: true })
              }
            >
              {(['gross_cashflow', 'net_consumption'] as const).map((b) => (
                <option key={b} value={b}>
                  {t(`scoped.${b}`)}
                </option>
              ))}
            </select>
          </label>
          {budget && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" {...register('isActive')} />
              {t('scoped.active')}
            </label>
          )}
        </div>
      </Disclosure>
      {scope && snapshot ? (
        <ScopeControls
          scope={scope}
          onChange={changeScope}
          accounts={snapshot.accounts}
          categories={snapshot.categories}
        />
      ) : !scope ? (
        <div role="alert">
          <p className="text-warning text-sm">{t('scoped.invalidScope')}</p>
          <Button
            type="button"
            variant="outline"
            onClick={() => changeScope(normalizeReportScope())}
          >
            {t('scoped.clearScope')}
          </Button>
        </div>
      ) : null}
      {scopeIssues.length > 0 && (
        <p role="alert" className="text-warning text-xs [overflow-wrap:anywhere]">
          {t('scoped.resolveReferences')}: {scopeIssues.map((i) => i.id).join(', ')}
        </p>
      )}
      {budget && (
        <div className="border-border border-t pt-2">
          <label
            htmlFor={historyId}
            className="flex min-h-12 cursor-pointer items-center gap-2 text-sm font-medium"
          >
            <input
              id={historyId}
              type="checkbox"
              className="accent-primary focus-visible:outline-ring size-5 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2"
              aria-describedby={`${historyId}-help`}
              {...register('applyToPastPeriods')}
            />
            {t('form.applyToPastPeriods')}
          </label>
          <p id={`${historyId}-help`} className="text-muted-foreground ms-7 mt-1 text-xs">
            {t('form.historyImpact')}
          </p>
        </div>
      )}
      {stale && (
        <p role="alert" className="text-warning text-sm">
          {t('scoped.planChanged')}
        </p>
      )}
      <Button
        type="submit"
        className="w-full"
        disabled={
          stale ||
          isLoading ||
          !snapshot ||
          !currency ||
          !scope ||
          !!mismatch ||
          scopeIssues.length > 0
        }
        aria-busy={isLoading}
      >
        {isLoading ? tCommon('actions.saving') : tCommon('actions.save')}
      </Button>
    </form>
  )
}
