import { useEffect, useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useTranslation } from 'react-i18next'
import { Input } from '@/components/ui/input'
import { AmountInput } from '@/components/ui/amount-input'
import { useAmountInputMessages } from '@/components/ui/use-amount-input-messages'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { ErrorBanner } from '@/components/ui/error-banner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useAccountStore } from '@/stores/account-store'
import { useCurrencyStore } from '@/stores/currency-store'
import type { GoalWithProgress } from '@/stores/goal-store'
import { amountField, formatAmountInput, type AmountInputMessages } from '@/lib/amount-input'
import { GoalIcon } from './goal-icon'
import { DEFAULT_GOAL_ICON, GOAL_ICON_LABEL_KEYS, GOAL_ICONS } from './goal-icons'

const GOAL_COLORS = [
  '#7C5CFF',
  '#22c55e',
  '#3b82f6',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#06b6d4',
  '#8b5cf6',
] as const

function withStoredOption(
  palette: readonly string[],
  stored: string | null | undefined
): readonly string[] {
  return stored && !palette.includes(stored) ? [stored, ...palette] : palette
}

const goalSchema = (amountMessages: AmountInputMessages) =>
  z.object({
    name: z.string().min(1),
    targetAmount: amountField(amountMessages),
    currentAmount: amountField(amountMessages, 'nonNegative'),
    deadline: z.string().optional().or(z.literal('')),
    accountId: z.string().optional().or(z.literal('')),
    icon: z.string().min(1),
    color: z.string().min(1),
    notes: z.string().optional().or(z.literal('')),
    currency: z.string().min(1),
  })

type GoalFormFields = z.input<ReturnType<typeof goalSchema>>
export type GoalFormValues = z.output<ReturnType<typeof goalSchema>>

interface GoalFormProps {
  goal?: GoalWithProgress
  editing?: boolean
  onSubmit: (
    data: GoalFormValues,
    opened: GoalWithProgress | undefined,
    onStale: () => void
  ) => void
  isLoading?: boolean
  onDirtyChange?: (isDirty: boolean) => void
}

export function GoalForm({
  goal: initialGoal,
  editing,
  onSubmit,
  isLoading,
  onDirtyChange,
}: GoalFormProps) {
  // Keep the same snapshot as the form defaults through background refreshes.
  const [goal] = useState(initialGoal)
  const [stale, setStale] = useState(false)
  const { t } = useTranslation('goals')
  const { t: tCommon } = useTranslation('common')
  const amountMessages = useAmountInputMessages()
  const schema = useMemo(() => goalSchema(amountMessages), [amountMessages])
  const mainCurrency = useCurrencyStore((state) => state.mainCurrency)
  const [denomination] = useState(() => goal?.currency ?? useCurrencyStore.getState().mainCurrency)
  // A stored icon or colour outside the palette (e.g. the automation default) stays selectable, so
  // the picker always has a checked option to hold its tab stop.
  const [iconOptions] = useState(() => withStoredOption(GOAL_ICONS, goal?.icon))
  const [colorOptions] = useState(() => withStoredOption(GOAL_COLORS, goal?.color))
  const denominationMismatch = !goal && denomination !== mainCurrency
  const {
    accounts,
    isLoading: accountsLoading,
    fetchError: accountsFetchError,
    fetch: fetchAccounts,
  } = useAccountStore()

  useEffect(() => {
    void fetchAccounts().catch(() => {})
  }, [fetchAccounts])

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors, isDirty },
  } = useForm<GoalFormFields, unknown, GoalFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: goal?.name ?? '',
      targetAmount: goal ? formatAmountInput(goal.target_amount) : '',
      currentAmount: goal ? formatAmountInput(goal.current_amount) : '0.00',
      deadline: goal?.deadline ?? '',
      accountId: goal?.account_id ?? '',
      icon: goal?.icon ?? DEFAULT_GOAL_ICON,
      color: goal?.color ?? '#7C5CFF',
      notes: goal?.notes ?? '',
      currency: denomination ?? '',
    },
  })

  // eslint-disable-next-line react-hooks/incompatible-library -- react-hook-form watch
  const iconValue = watch('icon')
  const colorValue = watch('color')
  const accountValue = watch('accountId')
  const isAccountSelectDisabled = accountsLoading || !!accountsFetchError

  useEffect(() => {
    onDirtyChange?.(isDirty)
  }, [isDirty, onDirtyChange])

  const focusGoalOption = (
    values: readonly string[],
    nextIndex: number,
    setter: (value: string) => void,
    prefix: string
  ) => {
    const normalizedIndex = (nextIndex + values.length) % values.length
    const nextValue = values[normalizedIndex]
    setter(nextValue)
    setTimeout(() => {
      document.getElementById(`${prefix}-${normalizedIndex}`)?.focus()
    }, 0)
  }

  const handleGoalOptionKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    values: readonly string[],
    currentValue: string,
    setter: (value: string) => void,
    prefix: string
  ) => {
    const currentIndex = values.indexOf(currentValue)
    if (currentIndex === -1) return

    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault()
        focusGoalOption(values, currentIndex + 1, setter, prefix)
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault()
        focusGoalOption(values, currentIndex - 1, setter, prefix)
        break
      case ' ':
      case 'Enter':
        event.preventDefault()
        setter(currentValue)
        break
    }
  }

  if (editing && !goal) return <p role="alert">{t('error.unavailable')}</p>

  return (
    <form
      onSubmit={handleSubmit((data) => {
        if (!stale) return onSubmit(data, goal, () => setStale(true))
      })}
      className="space-y-5"
    >
      <input type="hidden" {...register('currency')} />
      <ErrorBanner title={t('form.accountsError')} message={accountsFetchError} />
      {!denomination ? (
        <p className="text-warning text-sm" role="alert">
          {t('currency.setupRequired')}
        </p>
      ) : denominationMismatch ? (
        <p className="text-warning text-sm" role="alert">
          {t('currency.changedWhileOpen')}
        </p>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="goal-name">{t('form.name')}</Label>
        <Input
          id="goal-name"
          placeholder={t('form.namePlaceholder')}
          autoFocus
          aria-invalid={!!errors.name}
          aria-describedby={errors.name ? 'goal-name-error' : undefined}
          {...register('name')}
        />
        {errors.name && (
          <p id="goal-name-error" className="text-destructive text-xs" role="alert">
            {errors.name.message}
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="goal-target-amount">
            {t('form.targetAmountWithCurrency', { currency: denomination ?? '—' })}
          </Label>
          <AmountInput
            id="goal-target-amount"
            aria-invalid={!!errors.targetAmount}
            aria-describedby={errors.targetAmount ? 'goal-target-error' : undefined}
            {...register('targetAmount')}
          />
          {errors.targetAmount && (
            <p id="goal-target-error" className="text-destructive text-xs" role="alert">
              {errors.targetAmount.message}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="goal-current-amount">
            {t('form.currentAmountWithCurrency', { currency: denomination ?? '—' })}
          </Label>
          <AmountInput
            id="goal-current-amount"
            aria-invalid={!!errors.currentAmount}
            aria-describedby={errors.currentAmount ? 'goal-current-error' : undefined}
            {...register('currentAmount')}
          />
          {errors.currentAmount && (
            <p id="goal-current-error" className="text-destructive text-xs" role="alert">
              {errors.currentAmount.message}
            </p>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="deadline">{t('form.deadline')}</Label>
        <Input id="deadline" type="date" {...register('deadline')} />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="goal-account">{t('form.account')}</Label>
        <Select
          value={accountValue || ''}
          onValueChange={(val) =>
            setValue('accountId', val === '__none__' ? '' : val, { shouldDirty: true })
          }
          disabled={isAccountSelectDisabled}
        >
          <SelectTrigger id="goal-account">
            <SelectValue placeholder={t('form.accountPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__none__">—</SelectItem>
            {accounts.map((acc) => (
              <SelectItem key={acc.id} value={acc.id}>
                {acc.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label id="goal-icon-label">{t('form.icon')}</Label>
          <div
            className="flex flex-wrap gap-1.5"
            role="radiogroup"
            aria-labelledby="goal-icon-label"
          >
            {iconOptions.map((ic, index) => (
              <button
                key={ic}
                id={`goal-icon-${index}`}
                type="button"
                onClick={() => setValue('icon', ic, { shouldDirty: true })}
                onKeyDown={(event) =>
                  handleGoalOptionKeyDown(
                    event,
                    iconOptions,
                    iconValue,
                    (value) => setValue('icon', value, { shouldDirty: true }),
                    'goal-icon'
                  )
                }
                role="radio"
                aria-label={t('form.selectIcon', {
                  icon: t(
                    `form.iconLabels.${
                      ic in GOAL_ICON_LABEL_KEYS
                        ? GOAL_ICON_LABEL_KEYS[ic as keyof typeof GOAL_ICON_LABEL_KEYS]
                        : 'custom'
                    }`
                  ),
                })}
                aria-checked={iconValue === ic}
                tabIndex={iconValue === ic ? 0 : -1}
                className={`focus-visible:ring-ring flex h-11 w-11 items-center justify-center rounded-lg transition-colors focus-visible:ring-2 focus-visible:outline-none ${
                  iconValue === ic
                    ? 'bg-row-selected text-foreground ring-ring ring-2'
                    : 'bg-surface-recessed text-muted-foreground hover:bg-row-selected hover:text-foreground'
                }`}
              >
                <GoalIcon icon={ic} size={18} />
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <Label id="goal-color-label">{t('form.color')}</Label>
          <div
            className="flex flex-wrap gap-1.5"
            role="radiogroup"
            aria-labelledby="goal-color-label"
          >
            {colorOptions.map((c, index) => (
              <button
                key={c}
                id={`goal-color-${index}`}
                type="button"
                onClick={() => setValue('color', c, { shouldDirty: true })}
                onKeyDown={(event) =>
                  handleGoalOptionKeyDown(
                    event,
                    colorOptions,
                    colorValue,
                    (value) => setValue('color', value, { shouldDirty: true }),
                    'goal-color'
                  )
                }
                role="radio"
                aria-label={t('form.selectColor', { color: c })}
                aria-checked={colorValue === c}
                tabIndex={colorValue === c ? 0 : -1}
                className={`h-11 w-11 rounded-lg transition-transform ${
                  colorValue === c ? 'ring-ring scale-110 ring-2' : 'hover:scale-105'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="notes">{t('form.notes')}</Label>
        <Input id="notes" placeholder={t('form.notesPlaceholder')} {...register('notes')} />
      </div>

      {stale && (
        <p className="text-warning text-sm" role="alert">
          {t('error.changed')}
        </p>
      )}
      <Button
        type="submit"
        className="w-full"
        disabled={stale || isLoading || !denomination || denominationMismatch}
        aria-busy={isLoading}
      >
        {isLoading ? (
          <>
            <span className="sr-only">{tCommon('actions.saving')}</span>
            ...
          </>
        ) : (
          tCommon('actions.save')
        )}
      </Button>
    </form>
  )
}
