import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { validationText } from '@/i18n/zod-error-map'
import {
  FX_CURRENCIES,
  MAX_TRANSACTION_AMOUNT,
  isRealCalendarDate,
  type TransactionFxAcceptanceGuard,
} from '@shikin/finance-core'
import { useTranslation } from 'react-i18next'
import dayjs from 'dayjs'
import { Check, ChevronDown, X, Split, Plus } from 'lucide-react'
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
import { useCategoryStore } from '@/stores/category-store'
import { useCategorizationStore } from '@/stores/categorization-store'
import {
  amountField,
  formatAmountInput,
  parseAmountInput,
  type AmountInputMessages,
} from '@/lib/amount-input'
import { formatNativeMoney, toCentavos } from '@/lib/money'
import {
  readTransactionSubcategories,
  type TransactionSubcategoryOption,
} from '@/lib/transaction-subcategories'
import {
  getLatestTransactionFxEvidence,
  previewTransactionFxInput,
  type TransactionFxPreview,
} from '@/lib/transaction-fx'
import type { TransactionFxEvidence } from '@/types/database'
import type { CategorySuggestion } from '@/lib/auto-categorize'
import type { TransactionWithDetails } from '@/stores/transaction-store'
import { formatLocale, numberFormat } from '@/lib/format-locale'

const TRANSACTION_TYPES = ['expense', 'income', 'transfer'] as const

const transactionFields = (amountMessages: AmountInputMessages) =>
  z.object({
    amount: amountField(amountMessages),
    inputCurrency: z.string().min(1),
    fxAcceptanceGuard: z.custom<TransactionFxAcceptanceGuard>().nullable().optional(),
    fxFinancialEdit: z.boolean().optional(),
    type: z.enum(TRANSACTION_TYPES),
    description: z.string().min(1),
    categoryId: z.string().nullable(),
    subcategoryId: z.string().nullable().optional(),
    reportingTreatment: z.enum(['normal', 'exclude_from_cashflow']).optional(),
    accountId: z.string().min(1, { error: () => validationText('chooseAccount') }),
    transferToAccountId: z.string().nullable(),
    currency: z.string().min(1),
    date: z.string().min(1),
    notes: z.string().nullable(),
  })

/** Stored over-limit amounts stay editable in other fields; only a newly entered amount is capped. */
const transactionSchema = (
  isStoredAmount: (amount: number) => boolean,
  amountTooLarge: string,
  amountMessages: AmountInputMessages
) =>
  transactionFields(amountMessages).superRefine((data, ctx) => {
    if (data.amount > MAX_TRANSACTION_AMOUNT && !isStoredAmount(data.amount)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['amount'], message: amountTooLarge })
    }
    if (data.type === 'transfer') {
      if (!data.transferToAccountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['transferToAccountId'],
          message: validationText('destinationRequired'),
        })
      }
      if (data.transferToAccountId && data.transferToAccountId === data.accountId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['transferToAccountId'],
          message: validationText('sameAccount'),
        })
      }
    }
  })

type TransactionFormFields = z.input<ReturnType<typeof transactionFields>>
export type TransactionFormValues = z.output<ReturnType<typeof transactionFields>>

/** Fields a person edits directly; the rest are set by the form itself. */
const USER_EDITABLE_FIELDS = [
  'type',
  'description',
  'categoryId',
  'subcategoryId',
  'reportingTreatment',
  'accountId',
  'transferToAccountId',
  'date',
  'notes',
] as const satisfies readonly (keyof TransactionFormFields)[]

export interface SplitRowData {
  categoryId: string
  subcategoryId?: string | null
  amount: string // string for input control
  notes: string
}

interface TransactionFormProps {
  transaction?: TransactionWithDetails
  initialSplits?: SplitRowData[]
  metadataOnly?: boolean
  /** Split parents may move to another date while their money fields stay locked. */
  dateEditable?: boolean
  onSubmit: (data: TransactionFormValues, splits?: SplitRowData[]) => void
  isLoading?: boolean
  onDirtyChange?: (isDirty: boolean) => void
  /** Edit in place: Cancel sits beside Save, both pinned below the scrolling fields. */
  onCancel?: () => void
  /** Edit in place: read-only context under the fields, filling the height they leave. */
  trailing?: ReactNode
}

export function TransactionForm({
  transaction,
  initialSplits,
  metadataOnly = false,
  dateEditable = false,
  onSubmit,
  isLoading,
  onDirtyChange,
  onCancel,
  trailing,
}: TransactionFormProps) {
  const { t, i18n } = useTranslation('transactions')
  const { t: tCommon } = useTranslation('common')
  const locale = formatLocale(i18n)
  const amountMessages = useAmountInputMessages()
  const {
    accounts,
    isLoading: accountsLoading,
    fetchError: accountsFetchError,
    fetch: fetchAccounts,
  } = useAccountStore()
  const {
    categories,
    isLoading: categoriesLoading,
    fetchError: categoriesFetchError,
    fetch: fetchCategories,
  } = useCategoryStore()
  const { suggestCategory } = useCategorizationStore()

  const [suggestion, setSuggestion] = useState<CategorySuggestion | null>(null)
  const [suggestionDismissed, setSuggestionDismissed] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fxPreviewSequence = useRef(0)
  const [acceptedFxEvidence, setAcceptedFxEvidence] = useState<TransactionFxEvidence | null>(null)
  const [fxPreview, setFxPreview] = useState<TransactionFxPreview | null>(null)
  const [fxPreviewError, setFxPreviewError] = useState<string | null>(null)
  const [isFxPreviewLoading, setIsFxPreviewLoading] = useState(false)
  // Amounts already stored above the ceiling may be kept; the store re-checks only a changed amount.
  const storedInputAmountCentavos = useRef<number | null>(null)
  const schema = useMemo(
    () =>
      transactionSchema(
        (amount) =>
          !!transaction &&
          [transaction.amount, storedInputAmountCentavos.current].includes(toCentavos(amount)),
        t('writeRefusal.amount_out_of_range'),
        amountMessages
      ),
    [amountMessages, t, transaction]
  )

  const [isSplitMode, setIsSplitMode] = useState(!!initialSplits?.length)
  const [fxEvidenceRead, setFxEvidenceRead] = useState<{
    transactionId: string
    failed: boolean
  } | null>(null)
  const [fxEvidenceAttempt, setFxEvidenceAttempt] = useState(0)
  // New entries keep rarely used inputs folded; editing shows everything already recorded.
  const [moreOpen, setMoreOpen] = useState(false)
  const showMore = !!transaction || moreOpen
  const [splitRows, setSplitRows] = useState<SplitRowData[]>(
    initialSplits?.length
      ? initialSplits
      : [
          { categoryId: '', amount: '', notes: '' },
          { categoryId: '', amount: '', notes: '' },
        ]
  )

  useEffect(() => {
    void fetchAccounts().catch(() => {})
    void fetchCategories().catch(() => {})
  }, [fetchAccounts, fetchCategories])

  const [initialFields] = useState<TransactionFormFields>(() => ({
    amount: transaction ? formatAmountInput(transaction.amount) : '',
    inputCurrency: transaction?.currency ?? '',
    fxAcceptanceGuard: null,
    fxFinancialEdit: false,
    type: transaction?.type ?? 'expense',
    description: transaction?.description ?? '',
    categoryId: transaction?.category_id ?? null,
    subcategoryId: transaction?.subcategory_id ?? null,
    reportingTreatment: transaction?.reporting_treatment ?? 'normal',
    accountId: transaction?.account_id ?? '',
    transferToAccountId: transaction?.transfer_to_account_id ?? null,
    currency: transaction?.currency ?? '',
    date: transaction?.date ?? dayjs().format('YYYY-MM-DD'),
    notes: transaction?.notes ?? null,
  }))
  const {
    register,
    handleSubmit,
    setValue,
    reset,
    getValues,
    watch,
    formState: { errors, isDirty },
  } = useForm<TransactionFormFields, unknown, TransactionFormValues>({
    resolver: zodResolver(schema),
    defaultValues: initialFields,
  })

  // eslint-disable-next-line react-hooks/incompatible-library -- react-hook-form watch is inherently mutable
  const typeValue = watch('type')
  const accountIdValue = watch('accountId')
  const transferToAccountIdValue = watch('transferToAccountId')
  const categoryIdValue = watch('categoryId')
  const subcategoryValue = watch('subcategoryId')
  const reportingValue = watch('reportingTreatment')
  const [subcategoryRead, setSubcategoryRead] = useState<{
    categoryId: string | null
    options: TransactionSubcategoryOption[]
    failed: boolean
  }>({ categoryId: null, options: [], failed: false })
  const descriptionValue = watch('description')
  const typedAmount = parseAmountInput(watch('amount') ?? '')
  const amountCentavos = typedAmount.ok ? typedAmount.centavos : null
  const inputCurrencyValue = watch('inputCurrency')
  const dateValue = watch('date')
  // A stored impossible date stays as-is until the user picks a real one.
  const storedDateInvalid =
    !!transaction && dateValue === transaction.date && !isRealCalendarDate(transaction.date)

  const filteredCategories = categories.filter((c) => c.type === typeValue)
  const needsCategoriesForSubmission = isSplitMode
  const hasPersistedAccountSelection = !!transaction?.account_id
  const blockingPrerequisiteErrors = [
    accountsFetchError && !hasPersistedAccountSelection ? accountsFetchError : null,
    needsCategoriesForSubmission ? categoriesFetchError : null,
  ].filter((value): value is string => typeof value === 'string' && value.length > 0)
  const areAccountsUnavailable = accountsLoading || !!accountsFetchError
  const areCategoriesUnavailable = categoriesLoading || !!categoriesFetchError

  // Auto-set currency from selected account
  const selectedAccount = accounts.find((a) => a.id === accountIdValue)
  const selectedAccountId = selectedAccount?.id
  const selectedAccountCurrency = selectedAccount?.currency
  const applyAccountCurrency = useCallback(
    (currency: string) => {
      setValue('currency', currency)
      if (!transaction || typeValue === 'transfer') {
        setValue('inputCurrency', currency)
      }
    },
    [setValue, transaction, typeValue]
  )
  useEffect(() => {
    if (selectedAccountId && selectedAccountCurrency) applyAccountCurrency(selectedAccountCurrency)
  }, [selectedAccountCurrency, selectedAccountId, applyAccountCurrency])

  // Only the chosen category's subcategories are offered; a category change starts empty.
  const readsSubcategories = !!transaction && !isSplitMode && !!categoryIdValue
  useEffect(() => {
    if (!readsSubcategories || !categoryIdValue) return
    let cancelled = false
    readTransactionSubcategories(categoryIdValue)
      .then((options) => {
        if (!cancelled) setSubcategoryRead({ categoryId: categoryIdValue, options, failed: false })
      })
      .catch(() => {
        if (!cancelled)
          setSubcategoryRead({ categoryId: categoryIdValue, options: [], failed: true })
      })
    return () => {
      cancelled = true
    }
  }, [categoryIdValue, readsSubcategories])
  const subcategories =
    subcategoryRead.categoryId === categoryIdValue ? subcategoryRead.options : []
  const subcategoriesFailed =
    subcategoryRead.categoryId === categoryIdValue && subcategoryRead.failed

  // The editable amount and currency are initialised once from the accepted original input. They
  // stay locked until that read settles, so a late answer can never replace what was typed.
  const transactionId = transaction?.id
  useEffect(() => {
    if (!transactionId) return
    let cancelled = false
    void getLatestTransactionFxEvidence(transactionId)
      .then((evidence) => {
        if (cancelled) return
        setAcceptedFxEvidence(evidence)
        storedInputAmountCentavos.current = evidence?.input_amount_centavos ?? null
        if (evidence) {
          // The original input becomes the new baseline, so it never counts as an edit. Every
          // other field a user already changed keeps its stored value as its baseline, so it
          // stays an unsaved change; fields the form set itself (currency, fx guards) follow
          // their current value.
          const current = getValues()
          const baseline: TransactionFormFields = { ...current }
          for (const key of USER_EDITABLE_FIELDS) {
            if (current[key] !== initialFields[key]) {
              Object.assign(baseline, { [key]: initialFields[key] })
            }
          }
          reset(
            {
              ...baseline,
              amount: formatAmountInput(evidence.input_amount_centavos),
              inputCurrency: evidence.input_currency,
            },
            { keepDirtyValues: true }
          )
        }
        setFxEvidenceRead({ transactionId, failed: false })
      })
      .catch(() => {
        if (cancelled) return
        setAcceptedFxEvidence(null)
        setFxEvidenceRead({ transactionId, failed: true })
      })
    return () => {
      cancelled = true
    }
  }, [getValues, initialFields, reset, transactionId, fxEvidenceAttempt])
  const fxEvidenceFailed =
    !!fxEvidenceRead && fxEvidenceRead.transactionId === transactionId && fxEvidenceRead.failed
  const fxEvidenceLocked =
    !!transactionId && !(fxEvidenceRead?.transactionId === transactionId && !fxEvidenceRead.failed)

  const fxFinancialEdit = Boolean(
    transaction &&
    acceptedFxEvidence &&
    (amountCentavos !== acceptedFxEvidence.input_amount_centavos ||
      inputCurrencyValue !== acceptedFxEvidence.input_currency ||
      accountIdValue !== transaction.account_id ||
      typeValue !== transaction.type ||
      dateValue !== transaction.date)
  )
  const requiresFxPreview = Boolean(
    selectedAccountId &&
    typeValue !== 'transfer' &&
    (inputCurrencyValue !== selectedAccountCurrency || fxFinancialEdit)
  )

  useEffect(() => {
    const sequence = ++fxPreviewSequence.current
    setFxPreview(null)
    setFxPreviewError(null)
    if (!requiresFxPreview || !selectedAccountId || amountCentavos === null) {
      setIsFxPreviewLoading(false)
      return
    }
    setIsFxPreviewLoading(true)
    const timer = setTimeout(() => {
      void previewTransactionFxInput({
        inputAmountCentavos: amountCentavos,
        inputCurrency: inputCurrencyValue,
        accountId: selectedAccountId,
        transactionDate: dateValue,
        transactionType: typeValue as 'income' | 'expense',
        status: transaction?.status ?? 'posted',
        ledgerTreatment: transaction?.ledger_treatment ?? 'normal',
      })
        .then((preview) => {
          if (sequence !== fxPreviewSequence.current) return
          setFxPreview(preview)
          setFxPreviewError(null)
        })
        .catch((error) => {
          if (sequence !== fxPreviewSequence.current) return
          setFxPreview(null)
          setFxPreviewError(error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          if (sequence === fxPreviewSequence.current) setIsFxPreviewLoading(false)
        })
    }, 150)
    return () => clearTimeout(timer)
  }, [
    amountCentavos,
    dateValue,
    inputCurrencyValue,
    requiresFxPreview,
    selectedAccountCurrency,
    selectedAccountId,
    transaction?.ledger_treatment,
    transaction?.status,
    typeValue,
  ])

  // Debounced auto-categorization suggestion
  const fetchSuggestion = useCallback(
    async (desc: string) => {
      if (!desc || desc.length < 2) {
        setSuggestion(null)
        return
      }
      try {
        const result = await suggestCategory(desc)
        setSuggestion(result)
        setSuggestionDismissed(false)
      } catch {
        setSuggestion(null)
      }
    },
    [suggestCategory]
  )

  useEffect(() => {
    // Don't suggest when editing an existing transaction
    if (transaction) return

    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      fetchSuggestion(descriptionValue)
    }, 300)

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [descriptionValue, fetchSuggestion, transaction])

  // Find suggested category name for display
  const suggestedCategory =
    suggestion && !suggestionDismissed
      ? categories.find((c) => c.id === suggestion.category_id)
      : null

  // Don't show suggestion if category is already set to the suggested one
  const showSuggestion = suggestedCategory && categoryIdValue !== suggestion?.category_id

  const handleAcceptSuggestion = () => {
    if (!suggestion) return
    setValue('categoryId', suggestion.category_id, { shouldDirty: true })
    setSuggestion(null)
  }

  const handleDismissSuggestion = () => {
    setSuggestionDismissed(true)
  }

  // Split calculations
  const totalCentavos = amountCentavos ?? 0
  // A part left empty counts as nothing; a part typed in another style is refused, never guessed.
  const splitEntries = splitRows.map((row) =>
    row.amount.trim() ? parseAmountInput(row.amount) : null
  )
  const splitTotalCentavos = splitEntries.reduce(
    (sum, entry) => sum + (entry?.ok ? entry.centavos : 0),
    0
  )
  const rejectedSplitIndex = splitEntries.findIndex((entry) => entry !== null && !entry.ok)
  const rejectedSplit = splitEntries[rejectedSplitIndex]
  const remainingCentavos = totalCentavos - splitTotalCentavos
  // In the entered currency; before one is known, the bare amount, never a borrowed `$`.
  const remainingFigure = inputCurrencyValue?.trim()
    ? formatNativeMoney(Math.abs(remainingCentavos), inputCurrencyValue, locale)
    : numberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
        Math.abs(remainingCentavos) / 100
      )

  const updateSplitRow = useCallback((index: number, field: keyof SplitRowData, value: string) => {
    setSplitRows((prev) => {
      const next = [...prev]
      next[index] = {
        ...next[index],
        [field]: value,
        ...(field === 'categoryId' ? { subcategoryId: null } : {}),
      }
      return next
    })
  }, [])

  const addSplitRow = useCallback(() => {
    setSplitRows((prev) => [...prev, { categoryId: '', amount: '', notes: '' }])
  }, [])

  const removeSplitRow = useCallback((index: number) => {
    setSplitRows((prev) => {
      if (prev.length <= 2) return prev
      return prev.filter((_, i) => i !== index)
    })
  }, [])

  const handleFormSubmit = (data: TransactionFormValues) => {
    if (fxEvidenceLocked || (requiresFxPreview && !fxPreview)) return
    const acceptedData: TransactionFormValues = {
      ...data,
      inputCurrency: inputCurrencyValue,
      fxAcceptanceGuard: requiresFxPreview ? fxPreview?.acceptanceGuard : null,
      fxFinancialEdit,
    }
    if (isSplitMode) {
      // Foreign original input must first become one account-denominated parent.
      if (requiresFxPreview) return
      if (rejectedSplitIndex !== -1) return
      // Parts leave in one written form, so an unchanged part compares equal to the recorded one.
      const validSplits = splitRows.flatMap((row, index) => {
        const entry = splitEntries[index]
        return row.categoryId && entry?.ok
          ? [{ ...row, amount: formatAmountInput(entry.centavos) }]
          : []
      })
      if (validSplits.length < 2) return
      if (remainingCentavos !== 0) return
      onSubmit(acceptedData, validSplits)
    } else {
      onSubmit(acceptedData)
    }
  }

  const splitsValid =
    !isSplitMode ||
    (!requiresFxPreview &&
      rejectedSplitIndex === -1 &&
      splitRows.filter((r) => r.categoryId && r.amount).length >= 2 &&
      remainingCentavos === 0)
  const isSubmitDisabled =
    isLoading ||
    fxEvidenceLocked ||
    isFxPreviewLoading ||
    (requiresFxPreview && !fxPreview) ||
    !splitsValid ||
    blockingPrerequisiteErrors.length > 0

  useEffect(() => {
    const hasDirtySplits = initialSplits?.length
      ? JSON.stringify(initialSplits) !== JSON.stringify(splitRows)
      : splitRows.some((row) => row.categoryId || row.amount || row.notes)
    onDirtyChange?.(isDirty || hasDirtySplits || (isSplitMode && !initialSplits?.length))
  }, [isDirty, isSplitMode, onDirtyChange, splitRows, initialSplits])

  const inputCurrencyField = (
    <div className="space-y-1.5">
      <Label htmlFor="tx-input-currency">{t('fx.inputCurrency')}</Label>
      <Select
        value={inputCurrencyValue}
        onValueChange={(value) =>
          setValue('inputCurrency', value, { shouldDirty: true, shouldValidate: true })
        }
        disabled={metadataOnly || fxEvidenceLocked}
      >
        <SelectTrigger
          id="tx-input-currency"
          aria-invalid={!!errors.inputCurrency}
          aria-describedby={errors.inputCurrency ? 'tx-input-currency-error' : undefined}
        >
          <SelectValue placeholder={t('form.currencyPlaceholder')} />
        </SelectTrigger>
        <SelectContent>
          {FX_CURRENCIES.map((currency) => (
            <SelectItem key={currency} value={currency}>
              {currency}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-muted-foreground text-xs">{t('fx.inputCurrencyHint')}</p>
      {errors.inputCurrency && (
        <p id="tx-input-currency-error" className="text-destructive text-xs" role="alert">
          {t('form.currencyRequired')}
        </p>
      )}
    </div>
  )

  const fields = (
    <>
      <ErrorBanner
        title={t('prerequisites.title')}
        messages={[
          accountsFetchError ? `${t('prerequisites.accounts')}: ${accountsFetchError}` : null,
          categoriesFetchError ? `${t('prerequisites.categories')}: ${categoriesFetchError}` : null,
        ]}
        retryLabel={t('prerequisites.retry')}
        onRetry={() => {
          void fetchAccounts().catch(() => {})
          void fetchCategories().catch(() => {})
        }}
      />

      <div className="space-y-1.5">
        <Label htmlFor="tx-type">{t('form.type')}</Label>
        <Select
          disabled={metadataOnly}
          value={typeValue}
          onValueChange={(val) => {
            setValue('type', val as TransactionFormValues['type'], { shouldDirty: true })
            setValue('categoryId', null, { shouldDirty: true })
            setValue('subcategoryId', null, { shouldDirty: true })
            if (val !== 'transfer') {
              setValue('transferToAccountId', null, { shouldDirty: true })
            }
          }}
        >
          <SelectTrigger id="tx-type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TRANSACTION_TYPES.map((type) => (
              <SelectItem key={type} value={type}>
                {t(`types.${type}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="tx-amount">{t('form.amount')}</Label>
        <AmountInput
          id="tx-amount"
          readOnly={metadataOnly || fxEvidenceLocked}
          placeholder={t('form.amountPlaceholder')}
          className="font-heading text-2xl font-semibold"
          autoFocus
          aria-invalid={!!errors.amount}
          aria-describedby={errors.amount ? 'tx-amount-error' : undefined}
          {...register('amount')}
        />
        {errors.amount && (
          <p id="tx-amount-error" className="text-destructive text-xs" role="alert">
            {errors.amount.message}
          </p>
        )}
      </div>

      {fxEvidenceFailed && (
        <div role="alert" className="text-destructive flex flex-wrap items-center gap-2 text-xs">
          <p className="min-w-0 flex-1">{t('fx.evidenceReadFailed')}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setFxEvidenceRead(null)
              setFxEvidenceAttempt((attempt) => attempt + 1)
            }}
          >
            {t('fx.evidenceRetry')}
          </Button>
        </div>
      )}

      {typeValue !== 'transfer' && !!transaction && inputCurrencyField}

      {requiresFxPreview && (
        <div className="native-inset p-3 text-sm" aria-live="polite">
          {isFxPreviewLoading ? (
            <p className="text-muted-foreground">{t('fx.previewLoading')}</p>
          ) : fxPreview ? (
            <div className="space-y-1">
              <p className="font-medium">{t('fx.previewTitle')}</p>
              <p>
                {formatNativeMoney(fxPreview.inputAmountCentavos, fxPreview.inputCurrency, locale)}{' '}
                →{' '}
                <strong>
                  {formatNativeMoney(
                    fxPreview.accountAmountCentavos,
                    fxPreview.accountCurrency,
                    locale
                  )}
                </strong>
              </p>
              <p className="text-muted-foreground text-xs">
                {t('fx.rateProvenance', {
                  direction: fxPreview.conversion.direction,
                  rate: fxPreview.conversion.rateDecimal,
                  effectiveFrom: fxPreview.conversion.effectiveFrom,
                  date: fxPreview.transactionDate,
                })}
              </p>
            </div>
          ) : fxPreviewError ? (
            <p className="text-destructive text-xs" role="alert">
              {fxPreviewError}
            </p>
          ) : null}
        </div>
      )}

      {acceptedFxEvidence && !fxFinancialEdit && (
        <p className="native-inset p-3 text-xs">
          {t('fx.acceptedEvidence', {
            input: formatNativeMoney(
              acceptedFxEvidence.input_amount_centavos,
              acceptedFxEvidence.input_currency,
              locale
            ),
            account: formatNativeMoney(
              acceptedFxEvidence.account_amount_centavos,
              acceptedFxEvidence.account_currency,
              locale
            ),
            rate: acceptedFxEvidence.rate_decimal,
            date: acceptedFxEvidence.transaction_date,
          })}
        </p>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="tx-description">{t('form.description')}</Label>
        <Input
          id="tx-description"
          placeholder={t('form.descriptionPlaceholder')}
          aria-invalid={!!errors.description}
          aria-describedby={errors.description ? 'tx-description-error' : undefined}
          {...register('description')}
        />
        {errors.description && (
          <p id="tx-description-error" className="text-destructive text-xs" role="alert">
            {errors.description.message}
          </p>
        )}
      </div>

      <div className="grid gap-4 @min-[25rem]:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="tx-account">{t('form.account')}</Label>
          <Select
            value={accountIdValue}
            onValueChange={(val) => {
              const chosen = accounts.find((account) => account.id === val)
              // The derived currency lands before the dirty check, so putting the account back
              // leaves the form clean.
              if (chosen?.currency) applyAccountCurrency(chosen.currency)
              setValue('accountId', val, { shouldDirty: true })
            }}
            disabled={metadataOnly || areAccountsUnavailable}
          >
            <SelectTrigger
              id="tx-account"
              aria-invalid={!!errors.accountId}
              aria-describedby={errors.accountId ? 'tx-account-error' : undefined}
            >
              <SelectValue placeholder={t('form.accountPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {accounts.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {errors.accountId && (
            <p id="tx-account-error" className="text-destructive text-xs" role="alert">
              {errors.accountId.message}
            </p>
          )}
          {!errors.accountId && errors.currency && (
            <p id="tx-currency-error" className="text-destructive text-xs" role="alert">
              {t('form.currencyRequired')}
            </p>
          )}
        </div>

        {!isSplitMode && (
          <div className="space-y-1.5">
            <Label htmlFor="tx-category">{t('form.category')}</Label>
            <Select
              value={categoryIdValue ?? '__none__'}
              onValueChange={(val) => {
                setValue('categoryId', val === '__none__' ? null : val, { shouldDirty: true })
                setValue('subcategoryId', null, { shouldDirty: true })
              }}
              disabled={areCategoriesUnavailable}
            >
              <SelectTrigger id="tx-category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">{t('form.categoryNone')}</SelectItem>
                {filteredCategories.map((cat) => (
                  <SelectItem key={cat.id} value={cat.id}>
                    <span className="flex items-center gap-2">
                      {cat.color && (
                        <span
                          className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: cat.color }}
                        />
                      )}
                      {cat.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Auto-categorization suggestion chip */}
            {showSuggestion && (
              <div className="animate-fade-in flex items-center gap-1.5 pt-1">
                <span className="text-muted-foreground text-xs">{t('form.suggested')}:</span>
                <span className="bg-muted inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs">
                  {suggestedCategory.color && (
                    <span
                      className="inline-block h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: suggestedCategory.color }}
                    />
                  )}
                  <span className="text-foreground">{suggestedCategory.name}</span>
                  <button
                    type="button"
                    onClick={handleAcceptSuggestion}
                    className="text-success hover:text-success/80 ml-0.5 transition-colors"
                    aria-label={`${t('form.acceptSuggestion')}: ${suggestedCategory.name}`}
                    title={t('form.acceptSuggestion')}
                  >
                    <Check size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={handleDismissSuggestion}
                    className="text-muted-foreground hover:text-foreground transition-colors"
                    aria-label={`${t('form.dismissSuggestion')}: ${suggestedCategory.name}`}
                    title={t('form.dismissSuggestion')}
                  >
                    <X size={12} />
                  </button>
                </span>
              </div>
            )}
          </div>
        )}

        {isSplitMode && (
          <div className="flex items-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!!initialSplits?.length}
              onClick={() => {
                setIsSplitMode(false)
                setSplitRows([
                  { categoryId: '', amount: '', notes: '' },
                  { categoryId: '', amount: '', notes: '' },
                ])
              }}
              className="text-muted-foreground text-xs"
            >
              <X size={12} />
              {t('form.category')}
            </Button>
          </div>
        )}
      </div>

      {typeValue === 'transfer' && (
        <div className="space-y-1.5">
          <Label htmlFor="tx-transfer-to">{t('form.transferToAccount')}</Label>
          <Select
            value={transferToAccountIdValue ?? '__none__'}
            onValueChange={(val) =>
              setValue('transferToAccountId', val === '__none__' ? null : val, {
                shouldDirty: true,
              })
            }
            disabled={metadataOnly || areAccountsUnavailable}
          >
            <SelectTrigger
              id="tx-transfer-to"
              aria-invalid={!!errors.transferToAccountId}
              aria-describedby={errors.transferToAccountId ? 'tx-transfer-error' : undefined}
            >
              <SelectValue placeholder={t('form.transferToAccountPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">{t('form.transferToAccountPlaceholder')}</SelectItem>
              {accounts
                .filter((account) => account.id !== accountIdValue)
                .map((account) => (
                  <SelectItem key={account.id} value={account.id}>
                    {account.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          {errors.transferToAccountId && (
            <p id="tx-transfer-error" className="text-destructive text-xs" role="alert">
              {errors.transferToAccountId.message}
            </p>
          )}
        </div>
      )}

      {transaction && (
        <div className="space-y-3">
          {metadataOnly && (
            <p className="text-muted-foreground text-xs">{t('correction.financialLocked')}</p>
          )}
          {!isSplitMode && (
            <div className="space-y-1.5">
              <Label htmlFor="tx-subcategory">{t('correction.subcategory')}</Label>
              <Select
                value={subcategoryValue ?? '__none__'}
                onValueChange={(value) =>
                  setValue('subcategoryId', value === '__none__' ? null : value, {
                    shouldDirty: true,
                  })
                }
                disabled={!categoryIdValue}
              >
                <SelectTrigger
                  id="tx-subcategory"
                  aria-describedby={subcategoriesFailed ? 'tx-subcategory-error' : undefined}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">{t('correction.clear')}</SelectItem>
                  {subcategoryValue &&
                  !subcategories.some((item) => item.id === subcategoryValue) ? (
                    <SelectItem value={subcategoryValue}>{t('form.subcategoryStored')}</SelectItem>
                  ) : null}
                  {subcategories.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {subcategoriesFailed && (
                <p id="tx-subcategory-error" className="text-destructive text-xs" role="alert">
                  {t('form.subcategoriesFailed')}
                </p>
              )}
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="tx-reporting">{t('correction.reporting')}</Label>
            <Select
              value={reportingValue ?? 'normal'}
              onValueChange={(value) =>
                setValue('reportingTreatment', value as 'normal' | 'exclude_from_cashflow', {
                  shouldDirty: true,
                })
              }
            >
              <SelectTrigger id="tx-reporting">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="normal">{t('correction.normal')}</SelectItem>
                <SelectItem value="exclude_from_cashflow">{t('correction.excluded')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {!transaction && (
        <Button
          type="button"
          variant="ghost"
          className="text-muted-foreground -ml-2 h-11 gap-1.5 px-2 text-xs md:h-8"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((open) => !open)}
        >
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={moreOpen ? 'rotate-180 transition-transform' : 'transition-transform'}
          />
          {t('form.moreOptions')}
        </Button>
      )}
      {typeValue !== 'transfer' && !transaction && moreOpen && inputCurrencyField}

      {/* Split toggle */}
      {!isSplitMode && showMore && (
        <button
          type="button"
          disabled={requiresFxPreview}
          onClick={() => setIsSplitMode(true)}
          className="text-muted-foreground hover:text-accent flex min-h-11 items-center gap-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 md:min-h-8"
        >
          <Split size={12} />
          {t('split.toggle')}
        </button>
      )}

      {/* Split rows */}
      {isSplitMode && (
        <div className="native-inset space-y-3 p-3">
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
              <Split size={13} aria-hidden="true" />
              {t('split.breakdown')}
            </span>
            {remainingCentavos === 0 && totalCentavos > 0 ? (
              <span className="text-success text-xs tabular-nums">{t('split.allocated')}</span>
            ) : remainingCentavos < 0 ? (
              <span className="text-destructive text-xs tabular-nums">
                {t('split.overAllocated')} {remainingFigure}
              </span>
            ) : totalCentavos > 0 ? (
              <span className="text-muted-foreground text-xs tabular-nums">
                {t('split.remaining')}: {remainingFigure}
              </span>
            ) : null}
          </div>

          {splitRows.map((row, index) => (
            <div key={index} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <Label htmlFor={`tx-split-category-${index}`} className="sr-only">
                  {t('split.category')} {index + 1}
                </Label>
                <Select
                  value={row.categoryId || '__none__'}
                  onValueChange={(val) =>
                    updateSplitRow(index, 'categoryId', val === '__none__' ? '' : val)
                  }
                  disabled={areCategoriesUnavailable}
                >
                  <SelectTrigger id={`tx-split-category-${index}`} className="h-8 text-xs">
                    <SelectValue placeholder={t('split.category')} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">{t('split.category')}</SelectItem>
                    {filteredCategories.map((cat) => (
                      <SelectItem key={cat.id} value={cat.id}>
                        <span className="flex items-center gap-1.5">
                          {cat.color && (
                            <span
                              className="inline-block h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: cat.color }}
                            />
                          )}
                          {cat.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Label htmlFor={`tx-split-amount-${index}`} className="sr-only">
                {t('form.amount')} {index + 1}
              </Label>
              <AmountInput
                id={`tx-split-amount-${index}`}
                placeholder="0.00"
                value={row.amount}
                onChange={(e) => updateSplitRow(index, 'amount', e.target.value)}
                aria-invalid={index === rejectedSplitIndex}
                aria-describedby={
                  index === rejectedSplitIndex ? 'tx-split-amount-error' : undefined
                }
                className="h-8 w-24 font-mono text-xs"
              />
              {splitRows.length > 2 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground hover:text-destructive h-8 w-8 shrink-0"
                  onClick={() => removeSplitRow(index)}
                  aria-label={`${t('split.removeRow')} ${index + 1}`}
                >
                  <X size={12} />
                </Button>
              )}
            </div>
          ))}

          {rejectedSplit && !rejectedSplit.ok ? (
            <p id="tx-split-amount-error" className="text-destructive text-xs" role="alert">
              {t('form.amount')} {rejectedSplitIndex + 1}: {amountMessages[rejectedSplit.problem]}
            </p>
          ) : null}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={addSplitRow}
            className="text-muted-foreground h-7 text-xs"
          >
            <Plus size={12} />
            {t('split.addRow')}
          </Button>
        </div>
      )}

      <div className="grid gap-4 @min-[25rem]:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="tx-date">{t('form.date')}</Label>
          <Input
            id="tx-date"
            readOnly={metadataOnly && !dateEditable}
            type="date"
            aria-invalid={!!errors.date || storedDateInvalid}
            aria-describedby={
              [errors.date && 'tx-date-error', storedDateInvalid && 'tx-date-stored-invalid']
                .filter(Boolean)
                .join(' ') || undefined
            }
            {...register('date')}
          />
          {errors.date && (
            <p id="tx-date-error" className="text-destructive text-xs" role="alert">
              {errors.date.message}
            </p>
          )}
          {storedDateInvalid && (
            <p id="tx-date-stored-invalid" className="text-destructive text-xs">
              {t('writeRefusal.storedInvalidDate', { date: transaction?.date })}
            </p>
          )}
        </div>

        {showMore && (
          <div className="space-y-1.5">
            <Label htmlFor="notes">{t('form.notes')}</Label>
            <Input id="notes" placeholder={t('form.notesPlaceholder')} {...register('notes')} />
          </div>
        )}
      </div>
    </>
  )
  const submit = handleSubmit(handleFormSubmit)
  const save = (
    <Button type="submit" className="h-11 w-full md:h-9" disabled={isSubmitDisabled}>
      {isLoading ? '...' : tCommon('actions.save')}
    </Button>
  )

  return onCancel ? (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col" noValidate>
      <div
        data-transaction-edit-body=""
        className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5"
      >
        {/* Rows that pair fields stack once the form is narrower than 25rem. */}
        <div className="@container shrink-0 space-y-5">{fields}</div>
        {trailing}
      </div>
      <div className="border-border grid shrink-0 grid-cols-2 gap-2 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full md:h-9"
          disabled={isLoading}
          onClick={onCancel}
        >
          {tCommon('actions.cancel')}
        </Button>
        {save}
      </div>
    </form>
  ) : (
    <form onSubmit={submit} className="@container space-y-5" noValidate>
      {fields}
      <div className="bg-surface border-border sticky bottom-0 z-10 -mx-1 border-t px-1 pt-3 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
        {save}
      </div>
    </form>
  )
}
