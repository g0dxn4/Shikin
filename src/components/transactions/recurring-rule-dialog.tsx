import { useEffect, useMemo, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { validationText } from '@/i18n/zod-error-map'
import dayjs from 'dayjs'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Input } from '@/components/ui/input'
import { AmountInput } from '@/components/ui/amount-input'
import { useAmountInputMessages } from '@/components/ui/use-amount-input-messages'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useUIStore } from '@/stores/ui-store'
import { useRecurringStore, type RecurringRuleFormData } from '@/stores/recurring-store'
import { useAccountStore } from '@/stores/account-store'
import { useCategoryStore } from '@/stores/category-store'
import { amountField, formatAmountInput, type AmountInputMessages } from '@/lib/amount-input'
import { getErrorMessage } from '@/lib/errors'
import type { RecurringFrequency, TransactionType } from '@/types/common'

const RECURRING_TYPES = ['expense', 'income'] as const
const FREQUENCIES = ['daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'] as const

const recurringRuleSchema = (amountMessages: AmountInputMessages) =>
  z.object({
    type: z.enum(RECURRING_TYPES),
    amount: amountField(amountMessages),
    description: z.string().min(1),
    accountId: z.string().min(1, { error: () => validationText('chooseAccount') }),
    categoryId: z.string().nullable(),
    frequency: z.enum(FREQUENCIES),
    anchorKind: z.enum(['fixed_day', 'end_of_month']),
    nextDate: z.string().min(1),
    endDate: z.string(),
    tags: z.string(),
    notes: z.string(),
  })

type RecurringRuleFields = z.input<ReturnType<typeof recurringRuleSchema>>
type RecurringRuleValues = z.output<ReturnType<typeof recurringRuleSchema>>

function emptyToNull(value: string): string | null {
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

// eslint-disable-next-line react-refresh/only-export-components -- form mapping covered by dialog tests
export function toRecurringRuleFormData(
  values: RecurringRuleValues,
  existing?: { category_id: string | null; subcategory_id: string | null } | null
): RecurringRuleFormData {
  const categoryId = values.categoryId
  const subcategoryId =
    !categoryId || !existing || categoryId !== existing.category_id
      ? null
      : (existing.subcategory_id ?? null)
  return {
    ...values,
    endDate: emptyToNull(values.endDate),
    notes: emptyToNull(values.notes),
    toAccountId: null,
    subcategoryId,
  }
}

export function RecurringRuleDialog() {
  const { t } = useTranslation('transactions')
  const { t: tCommon } = useTranslation('common')
  const { t: tUp } = useTranslation('upcoming')
  const amountMessages = useAmountInputMessages()
  const schema = useMemo(() => recurringRuleSchema(amountMessages), [amountMessages])
  const { recurringDialogOpen, editingRecurringId, closeRecurringDialog } = useUIStore()
  // Openers list rules from this store already; re-reading them here gave `rule` a new identity.
  const { create, update, getById } = useRecurringStore()
  const { accounts, fetch: fetchAccounts } = useAccountStore()
  const { categories, fetch: fetchCategories } = useCategoryStore()
  const [isLoading, setIsLoading] = useState(false)
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const sessionRef = useRef(0)

  const rule = editingRecurringId ? getById(editingRecurringId) : undefined
  const isEditing = !!editingRecurringId

  const {
    register,
    handleSubmit,
    reset,
    setError,
    setValue,
    watch,
    formState: { errors, isDirty },
  } = useForm<RecurringRuleFields, unknown, RecurringRuleValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      type: 'expense',
      amount: '',
      description: '',
      accountId: '',
      categoryId: null,
      frequency: 'monthly',
      anchorKind: 'fixed_day',
      nextDate: dayjs().format('YYYY-MM-DD'),
      endDate: '',
      tags: '',
      notes: '',
    },
  })

  const typeValue = watch('type')
  const accountValue = watch('accountId')
  const categoryValue = watch('categoryId')
  const frequencyValue = watch('frequency')
  const anchorKindValue = watch('anchorKind')

  const filteredCategories = useMemo(
    () => categories.filter((category) => category.type === typeValue),
    [categories, typeValue]
  )

  // A rule can only post from an account that takes transactions. The store lists active accounts;
  // snapshot-only ones are tracked by balance and have no ledger to post into.
  const eligibleAccounts = useMemo(
    () =>
      accounts.filter(
        (account) =>
          account.is_archived !== 1 && (account.account_mode ?? 'transactional') === 'transactional'
      ),
    [accounts]
  )
  const accountListed = eligibleAccounts.some((account) => account.id === accountValue)
  const selectedAccountId = accountListed ? accountValue : ''
  // Only judge once accounts have loaded; an empty list means "not read yet".
  const accountUnavailable = accounts.length > 0 && accountValue !== '' && !accountListed
  const transferRule = rule?.type === 'transfer'

  useEffect(() => {
    if (!recurringDialogOpen) return

    void fetchAccounts().catch(() => {})
    void fetchCategories().catch(() => {})
  }, [fetchAccounts, fetchCategories, recurringDialogOpen])

  // Fill the form when the dialog opens or targets another rule; an equal rule re-read while
  // open must never wipe what the user has typed.
  const resetKey = recurringDialogOpen
    ? `${editingRecurringId ?? ''}:${rule ? 'found' : 'none'}`
    : null
  const appliedResetKey = useRef<string | null>(null)
  useEffect(() => {
    if (resetKey === appliedResetKey.current) return
    appliedResetKey.current = resetKey
    sessionRef.current += 1
    if (resetKey === null) return

    reset({
      type:
        rule && rule.type !== 'transfer' ? (rule.type as TransactionType & 'expense') : 'expense',
      amount: rule ? formatAmountInput(rule.amount) : '',
      description: rule?.description ?? '',
      accountId: rule?.account_id ?? '',
      categoryId: rule?.category_id ?? null,
      frequency: (rule?.frequency as RecurringFrequency | undefined) ?? 'monthly',
      anchorKind: rule?.anchor_kind ?? 'fixed_day',
      nextDate: rule?.next_date ?? dayjs().format('YYYY-MM-DD'),
      endDate: rule?.end_date ?? '',
      tags: rule?.tags ?? '',
      notes: rule?.notes ?? '',
    })
  }, [resetKey, reset, rule])

  const onSubmit = async (values: RecurringRuleValues) => {
    if (transferRule) return
    if (!eligibleAccounts.some((account) => account.id === values.accountId)) {
      setError('accountId', { type: 'validate', message: tUp('dialog.accountUnavailable') })
      return
    }
    // A save that outlives the dialog it started in must not close whatever is open now.
    const session = sessionRef.current
    setIsLoading(true)
    try {
      if (isEditing && editingRecurringId) {
        await update(editingRecurringId, toRecurringRuleFormData(values, rule))
        toast.success(t('recurring.toast.updated'))
      } else {
        await create(toRecurringRuleFormData(values))
        toast.success(t('recurring.toast.created'))
      }
      if (sessionRef.current === session) closeRecurringDialog()
    } catch (error) {
      toast.error(getErrorMessage(error, t('recurring.toast.error')))
    } finally {
      setIsLoading(false)
    }
  }

  // Escape, the close button and a click outside all end up here: never mid-save, and never
  // silently dropping what was typed.
  const requestClose = () => {
    if (isLoading) return
    if (isDirty) {
      setConfirmDiscardOpen(true)
      return
    }
    closeRecurringDialog()
  }

  return (
    <>
      <Dialog open={recurringDialogOpen} onOpenChange={(open) => !open && requestClose()}>
        <DialogContent className="border-border bg-surface max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {isEditing ? t('recurring.editRule') : t('recurring.addRule')}
            </DialogTitle>
            <DialogDescription>{t('recurring.empty.description')}</DialogDescription>
          </DialogHeader>

          {transferRule ? (
            <p role="alert" className="text-warning text-sm">
              {tUp('dialog.transferReadOnly')}
            </p>
          ) : null}

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="rec-type">{t('form.type')}</Label>
              <Select
                value={typeValue}
                onValueChange={(value) => {
                  setValue('type', value as RecurringRuleValues['type'], { shouldDirty: true })
                  setValue('categoryId', null, { shouldDirty: true })
                }}
              >
                <SelectTrigger id="rec-type" aria-invalid={!!errors.type}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RECURRING_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {t(`types.${type}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="rec-amount">{t('recurring.form.amount')}</Label>
              <AmountInput
                id="rec-amount"
                aria-invalid={!!errors.amount}
                aria-describedby={errors.amount ? 'rec-amount-error' : undefined}
                {...register('amount')}
              />
              {errors.amount && (
                <p id="rec-amount-error" className="text-destructive text-xs" role="alert">
                  {errors.amount.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="rec-description">{t('recurring.form.description')}</Label>
              <Input
                id="rec-description"
                placeholder={t('recurring.form.descriptionPlaceholder')}
                aria-invalid={!!errors.description}
                aria-describedby={errors.description ? 'rec-description-error' : undefined}
                {...register('description')}
              />
              {errors.description && (
                <p id="rec-description-error" className="text-destructive text-xs" role="alert">
                  {errors.description.message}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="rec-account">{t('form.account')}</Label>
                <Select
                  value={selectedAccountId}
                  onValueChange={(value) =>
                    setValue('accountId', value, { shouldDirty: true, shouldValidate: true })
                  }
                >
                  <SelectTrigger
                    id="rec-account"
                    aria-invalid={!!errors.accountId || accountUnavailable}
                    aria-describedby={
                      errors.accountId
                        ? 'rec-account-error'
                        : accountUnavailable
                          ? 'rec-account-unavailable'
                          : undefined
                    }
                  >
                    <SelectValue placeholder={t('form.accountPlaceholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {eligibleAccounts.map((account) => (
                      <SelectItem key={account.id} value={account.id}>
                        {account.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.accountId && (
                  <p id="rec-account-error" className="text-destructive text-xs" role="alert">
                    {errors.accountId.message}
                  </p>
                )}
                {accountUnavailable && !errors.accountId && (
                  <p id="rec-account-unavailable" className="text-warning text-xs">
                    {tUp('dialog.accountUnavailable')}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="rec-category">{t('form.category')}</Label>
                <Select
                  value={categoryValue ?? 'none'}
                  onValueChange={(value) =>
                    setValue('categoryId', value === 'none' ? null : value, { shouldDirty: true })
                  }
                >
                  <SelectTrigger id="rec-category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t('form.categoryNone')}</SelectItem>
                    {filteredCategories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        {category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="rec-frequency">{t('recurring.form.frequency')}</Label>
                <Select
                  value={frequencyValue}
                  onValueChange={(value) =>
                    setValue('frequency', value as RecurringRuleValues['frequency'], {
                      shouldDirty: true,
                    })
                  }
                >
                  <SelectTrigger id="rec-frequency" aria-invalid={!!errors.frequency}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FREQUENCIES.map((frequency) => (
                      <SelectItem key={frequency} value={frequency}>
                        {t(`recurring.frequencies.${frequency}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="rec-next-date">{t('recurring.form.nextDate')}</Label>
                <Input
                  id="rec-next-date"
                  type="date"
                  aria-invalid={!!errors.nextDate}
                  aria-describedby={errors.nextDate ? 'rec-next-date-error' : undefined}
                  {...register('nextDate')}
                />
                {errors.nextDate && (
                  <p id="rec-next-date-error" className="text-destructive text-xs" role="alert">
                    {errors.nextDate.message}
                  </p>
                )}
              </div>
            </div>

            {['monthly', 'quarterly', 'yearly'].includes(frequencyValue) && (
              <div className="space-y-1.5">
                <Label htmlFor="rec-anchor-kind">{t('recurring.form.scheduleDay')}</Label>
                <Select
                  value={anchorKindValue}
                  onValueChange={(value) =>
                    setValue('anchorKind', value as RecurringRuleValues['anchorKind'], {
                      shouldDirty: true,
                    })
                  }
                >
                  <SelectTrigger id="rec-anchor-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="fixed_day">{t('recurring.form.sameDayOfMonth')}</SelectItem>
                    <SelectItem value="end_of_month">
                      {t('recurring.form.lastDayOfMonth')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="rec-end-date">{t('recurring.form.endDate')}</Label>
              <Input
                id="rec-end-date"
                type="date"
                placeholder={t('recurring.form.endDatePlaceholder')}
                aria-invalid={!!errors.endDate}
                aria-describedby={errors.endDate ? 'rec-end-date-error' : undefined}
                {...register('endDate')}
              />
              {errors.endDate && (
                <p id="rec-end-date-error" className="text-destructive text-xs" role="alert">
                  {errors.endDate.message}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="rec-notes">{t('form.notes')}</Label>
              <Input
                id="rec-notes"
                placeholder={t('form.notesPlaceholder')}
                aria-invalid={!!errors.notes}
                aria-describedby={errors.notes ? 'rec-notes-error' : undefined}
                {...register('notes')}
              />
              {errors.notes && (
                <p id="rec-notes-error" className="text-destructive text-xs" role="alert">
                  {errors.notes.message}
                </p>
              )}
            </div>

            <Button type="submit" className="w-full" disabled={isLoading || transferRule}>
              {isLoading ? '...' : tCommon('actions.save')}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmDiscardOpen && recurringDialogOpen}
        onOpenChange={setConfirmDiscardOpen}
        title={tUp('dialog.discardTitle')}
        description={tUp('dialog.discardDescription')}
        confirmLabel={tUp('dialog.discardConfirm')}
        cancelLabel={tUp('dialog.keepEditing')}
        variant="destructive"
        onConfirm={() => {
          setConfirmDiscardOpen(false)
          closeRecurringDialog()
        }}
      />
    </>
  )
}
