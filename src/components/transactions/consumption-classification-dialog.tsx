import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Check, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import {
  clearConsumptionClassification,
  readConsumptionClassificationContext,
  setConsumptionClassification,
  type ConsumptionAllocationView,
  type ConsumptionClassificationContext,
} from '@/lib/consumption-service'
import { getErrorMessage } from '@/lib/errors'
import { formatNativeMoney } from '@/lib/money'
import { formatLocale } from '@/lib/format-locale'

interface DraftClassification {
  selection: string
  referencedPurchaseId: string
}

type ClassificationEntry = NonNullable<
  ConsumptionClassificationContext['classificationTypes']
>[number]

export interface ConsumptionClassificationDialogProps {
  transactionId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onChanged?: () => void
}

function allocationKey(allocation: ConsumptionAllocationView): string {
  return allocation.splitId ?? '__parent__'
}

function selectionKey(entry: ClassificationEntry): string {
  return entry.kind === 'builtin'
    ? `builtin:${entry.id}`
    : `custom:${entry.id}:${entry.revisionId ?? ''}`
}

function draftsFromContext(context: ConsumptionClassificationContext) {
  const classificationTypes = context.classificationTypes
  if (!classificationTypes)
    throw new Error('Classification catalog is unavailable. Refresh and try again.')
  const drafts: Record<string, DraftClassification> = {}
  for (const allocation of context.allocations) {
    const classification = allocation.classification
    const selected = classification
      ? classification.type_revision_id
        ? classificationTypes.find(
            (entry) =>
              entry.kind === 'custom' &&
              entry.revisionId === classification.type_revision_id &&
              entry.role === classification.role
          )
        : classificationTypes.find(
            (entry) => entry.kind === 'builtin' && entry.role === classification.role
          )
      : undefined
    drafts[allocationKey(allocation)] = {
      selection: selected ? selectionKey(selected) : '',
      referencedPurchaseId: classification?.referenced_purchase_id ?? '',
    }
  }
  return drafts
}

export function ConsumptionClassificationDialog({
  transactionId,
  open,
  onOpenChange,
  onChanged,
}: ConsumptionClassificationDialogProps) {
  const { t, i18n } = useTranslation('consumption')
  const locale = formatLocale(i18n)
  const [context, setContext] = useState<ConsumptionClassificationContext | null>(null)
  const [drafts, setDrafts] = useState<Record<string, DraftClassification>>({})
  const [loading, setLoading] = useState(false)
  const [mutationKey, setMutationKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const requestSequence = useRef(0)
  const persistedDrafts = useRef<Record<string, DraftClassification>>({})

  // After a save or clear only the settled row follows the stored state; choices still being made
  // in the other allocations (or typed into the settled row meanwhile) are kept.
  const load = useCallback(
    async (settled?: { key: string; submitted: DraftClassification }) => {
      if (!transactionId) return
      const sequence = ++requestSequence.current
      setLoading(true)
      setError(null)
      try {
        const next = await readConsumptionClassificationContext(transactionId)
        const nextDrafts = draftsFromContext(next)
        if (sequence !== requestSequence.current) return
        const previous = persistedDrafts.current
        persistedDrafts.current = nextDrafts
        setContext(next)
        setDrafts((current) => {
          const merged: Record<string, DraftClassification> = {}
          for (const [key, stored] of Object.entries(nextDrafts)) {
            const typed = current[key]
            const reference = settled?.key === key ? settled.submitted : previous[key]
            const unchanged =
              !typed ||
              !reference ||
              (typed.selection === reference.selection &&
                typed.referencedPurchaseId === reference.referencedPurchaseId)
            merged[key] = unchanged ? stored : typed
          }
          return merged
        })
      } catch (loadError) {
        if (sequence === requestSequence.current) setError(getErrorMessage(loadError))
      } finally {
        if (sequence === requestSequence.current) setLoading(false)
      }
    },
    [transactionId]
  )

  useEffect(() => {
    if (open && transactionId) void load()
    else {
      requestSequence.current += 1
      persistedDrafts.current = {}
      setContext(null)
      setDrafts({})
      setError(null)
    }
  }, [load, open, transactionId])

  const updateDraft = (key: string, patch: Partial<DraftClassification>) => {
    setDrafts((current) => ({
      ...current,
      [key]: { ...current[key], ...patch },
    }))
  }

  const save = async (allocation: ConsumptionAllocationView) => {
    if (!context?.classificationTypes) return
    const key = allocationKey(allocation)
    const draft = drafts[key]
    if (!draft) return
    const selected = context.classificationTypes.find(
      (entry) => selectionKey(entry) === draft.selection
    )
    if (!selected) {
      setError(t('errors.classificationRequired'))
      return
    }
    if (selected.requiresPurchase && !draft.referencedPurchaseId) {
      setError(t('errors.purchaseRequired'))
      return
    }
    setMutationKey(key)
    setError(null)
    try {
      const owner = {
        transactionId: context.transaction.id,
        splitId: allocation.splitId,
        referencedPurchaseId: selected.requiresPurchase ? draft.referencedPurchaseId : null,
      }
      if (selected.kind === 'custom') {
        if (!selected.revisionId) throw new Error('Custom classification revision is unavailable.')
        await setConsumptionClassification({
          ...owner,
          customTypeId: selected.id,
          expectedRevisionId: selected.revisionId,
        })
      } else {
        await setConsumptionClassification({ ...owner, role: selected.role })
      }
      await load({ key, submitted: draft })
      onChanged?.()
    } catch (mutationError) {
      setError(getErrorMessage(mutationError))
    } finally {
      setMutationKey(null)
    }
  }

  const clear = async (allocation: ConsumptionAllocationView) => {
    if (!allocation.classification) return
    const key = allocationKey(allocation)
    const submitted = drafts[key]
    setMutationKey(key)
    setError(null)
    try {
      await clearConsumptionClassification(allocation.classification.id)
      await load(submitted ? { key, submitted } : undefined)
      onChanged?.()
    } catch (mutationError) {
      setError(getErrorMessage(mutationError))
    } finally {
      setMutationKey(null)
    }
  }

  const classificationTypes = context?.classificationTypes
  const choices = classificationTypes?.filter(
    (entry) => entry.direction === context?.transaction.type && !entry.archived
  )
  const builtins = choices?.filter((entry) => entry.kind === 'builtin') ?? []
  const custom = choices?.filter((entry) => entry.kind === 'custom') ?? []

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] min-w-0 grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader className="min-w-0">
          <DialogTitle className="pr-8 break-words">{t('dialog.title')}</DialogTitle>
          <DialogDescription className="break-words">{t('dialog.description')}</DialogDescription>
        </DialogHeader>

        {error ? (
          <div className="native-callout" data-tone="destructive" role="alert">
            <AlertCircle aria-hidden="true" />
            <div>
              <p>{error}</p>
              {error.toLowerCase().includes('referenc') ? (
                <p className="text-muted-foreground mt-1 text-xs">{t('errors.clearDependents')}</p>
              ) : null}
            </div>
          </div>
        ) : null}

        {loading && !context ? (
          <div className="space-y-3" aria-label={t('dialog.loading')}>
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-28 rounded-xl" />
          </div>
        ) : context && classificationTypes ? (
          <div className="min-w-0 space-y-3">
            <div className="text-muted-foreground flex min-w-0 flex-col gap-1 text-xs sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <span className="min-w-0 break-words">{context.transaction.description}</span>
              <span className="shrink-0 font-semibold tabular-nums">
                {formatNativeMoney(
                  context.transaction.amount,
                  context.transaction.currency,
                  locale
                )}
              </span>
            </div>
            {context.allocations.map((allocation, index) => {
              const key = allocationKey(allocation)
              const draft = drafts[key]
              if (!draft) return null
              const selected = classificationTypes.find(
                (entry) => selectionKey(entry) === draft.selection
              )
              const needsPurchase = selected?.requiresPurchase ?? false
              const options = context.purchaseOptions.filter(
                (option) => option.currency === context.transaction.currency?.trim().toUpperCase()
              )
              const busy = mutationKey === key
              const pinned = allocation.classificationDisplay
              const oldCustomRevision = Boolean(
                allocation.classification?.type_revision_id && !selected
              )
              return (
                <section
                  key={key}
                  className="border-border min-w-0 border-t pt-4"
                  aria-labelledby={`consumption-allocation-${key}`}
                >
                  <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                    <div className="min-w-0">
                      <h3
                        id={`consumption-allocation-${key}`}
                        className="text-sm font-semibold break-words"
                      >
                        {context.allocations.length > 1
                          ? t('allocation.split', { number: index + 1 })
                          : t('allocation.parent')}
                      </h3>
                      <p className="text-muted-foreground mt-0.5 text-xs break-words">
                        {allocation.categoryName ?? t('allocation.uncategorized')}
                      </p>
                    </div>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">
                      {formatNativeMoney(
                        allocation.amountCentavos,
                        context.transaction.currency,
                        locale
                      )}
                    </span>
                  </div>

                  {allocation.classification && pinned ? (
                    <div className="native-inset mt-3 px-3 py-2 text-xs">
                      <p
                        className={`font-semibold tracking-wide uppercase ${
                          oldCustomRevision ? 'text-warning' : 'text-muted-foreground'
                        }`}
                      >
                        {t('fields.currentAssignment')}
                      </p>
                      <p className="mt-1 font-medium break-words">
                        {allocation.classification.type_revision_id
                          ? pinned.name
                          : t(`roles.${allocation.classification.role}`)}
                        {pinned.version === null
                          ? ''
                          : ` · ${t('fields.version', { version: pinned.version })}`}
                      </p>
                      {oldCustomRevision ? (
                        <p className="text-muted-foreground mt-1 leading-relaxed">
                          {t('fields.historicalAssignment')}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
                    <label className="text-muted-foreground min-w-0 text-xs">
                      {t('fields.role')}
                      <select
                        className="native-select text-foreground mt-1 block min-h-11 w-full max-w-full min-w-0"
                        value={draft.selection}
                        disabled={busy}
                        onChange={(event) => {
                          const next = classificationTypes.find(
                            (entry) => selectionKey(entry) === event.target.value
                          )
                          updateDraft(key, {
                            selection: event.target.value,
                            referencedPurchaseId: next?.requiresPurchase
                              ? draft.referencedPurchaseId
                              : '',
                          })
                        }}
                      >
                        <option value="">{t('fields.selectClassification')}</option>
                        <optgroup label={t('fields.builtinTypes')}>
                          {builtins.map((entry) => (
                            <option key={selectionKey(entry)} value={selectionKey(entry)}>
                              {t(`roles.${entry.role}`)}
                            </option>
                          ))}
                        </optgroup>
                        {custom.length > 0 ? (
                          <optgroup label={t('fields.customTypes')}>
                            {custom.map((entry) => (
                              <option key={selectionKey(entry)} value={selectionKey(entry)}>
                                {entry.name}
                              </option>
                            ))}
                          </optgroup>
                        ) : null}
                      </select>
                    </label>
                    {needsPurchase ? (
                      <label className="text-muted-foreground min-w-0 text-xs">
                        {t('fields.purchase')}
                        <select
                          className="native-select text-foreground mt-1 block min-h-11 w-full max-w-full min-w-0"
                          value={draft.referencedPurchaseId}
                          disabled={busy}
                          onChange={(event) =>
                            updateDraft(key, { referencedPurchaseId: event.target.value })
                          }
                        >
                          <option value="">{t('fields.selectPurchase')}</option>
                          {options.map((option) => (
                            <option key={option.classificationId} value={option.classificationId}>
                              {option.date} · {option.description} ·{' '}
                              {formatNativeMoney(option.amountCentavos, option.currency, locale)}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>

                  {selected ? (
                    <div className="native-inset mt-3 min-w-0 px-3 py-2 text-xs">
                      <p className="font-medium break-words">
                        {t(`roles.${selected.role}`)} · {t(`directions.${selected.direction}`)}
                      </p>
                      <p className="text-muted-foreground mt-1 leading-relaxed break-words">
                        {t(`guidance.${selected.role}`, { defaultValue: selected.guidance })}
                      </p>
                      {selected.requiresPurchase ? (
                        <p className="text-muted-foreground mt-1">
                          {t('fields.confirmedPurchaseRequired')}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="mt-3 flex min-w-0 flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                    {allocation.classification ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 max-w-full min-w-0"
                        disabled={busy}
                        onClick={() => void clear(allocation)}
                      >
                        <RotateCcw size={15} />
                        {t('actions.clear')}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      className="min-h-11 max-w-full min-w-0"
                      disabled={busy}
                      onClick={() => void save(allocation)}
                    >
                      <Check size={15} />
                      {busy ? t('actions.saving') : t('actions.save')}
                    </Button>
                  </div>
                </section>
              )
            })}
          </div>
        ) : !loading ? (
          <Button type="button" variant="outline" onClick={() => void load()}>
            {t('actions.retry')}
          </Button>
        ) : null}

        <DialogFooter className="min-w-0">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 max-w-full min-w-0"
            onClick={() => onOpenChange(false)}
          >
            {t('actions.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
