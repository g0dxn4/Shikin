import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ChevronDown, Pause, Pencil, Play, Plus, Repeat, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { NativePanel } from '@/components/ui/native-layout'
import { Skeleton } from '@/components/ui/skeleton'
import { getErrorMessage } from '@/lib/errors'
import { formatNativeMoney } from '@/lib/money'
import { estimateMonthlyCost, storedCurrency } from '@shikin/finance-core'
import { cn } from '@/lib/utils'
import {
  RecurringRuleStaleError,
  useRecurringStore,
  type RecurringRuleWithDetails,
} from '@/stores/recurring-store'
import { useUIStore } from '@/stores/ui-store'
import { UpcomingAmount } from './upcoming-amount'
import { formatScheduleDate } from './upcoming-date'
import { formatLocale, numberFormat } from '@/lib/format-locale'

const PAGE_SIZE = 10

function frequencyKey(frequency: string) {
  switch (frequency) {
    case 'daily':
      return 'frequency.daily'
    case 'weekly':
      return 'frequency.weekly'
    case 'biweekly':
      return 'frequency.biweekly'
    case 'monthly':
      return 'frequency.monthly'
    case 'quarterly':
      return 'frequency.quarterly'
    case 'yearly':
      return 'frequency.yearly'
    default:
      return 'frequency.unknown'
  }
}

function RuleRow({
  rule,
  today,
  locale,
  busy,
  onToggle,
  onDelete,
}: {
  rule: RecurringRuleWithDetails
  today: string
  locale: string
  busy: boolean
  onToggle: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation('upcoming')
  const openRecurringDialog = useUIStore((state) => state.openRecurringDialog)
  const paused = rule.active !== 1
  const ended = Boolean(rule.end_date && (rule.next_date > rule.end_date || rule.end_date < today))
  const isTransfer = rule.type === 'transfer'
  const accountState =
    rule.account_is_archived === 1
      ? t('rules.accountArchived')
      : rule.account_is_archived === null || rule.account_is_archived === undefined
        ? t('rules.accountMissing')
        : rule.account_mode === 'snapshot_only'
          ? t('rules.accountSnapshotOnly')
          : null
  // Resuming re-checks the account in the store; saying so up front beats a failed click.
  const resumeBlocked = paused && (isTransfer || accountState !== null)
  const kind = rule.type === 'income' ? 'income' : 'expense'
  const amount =
    Number.isSafeInteger(rule.amount) && rule.amount >= 0 ? Math.abs(rule.amount) : null
  const currency = storedCurrency(rule.currency)
  const name = rule.description
  return (
    <li className="border-border grid grid-cols-[0.5rem_minmax(0,1fr)] gap-x-3 border-b py-2 last:border-b-0">
      <span
        aria-hidden="true"
        className="mt-1.5 size-2 rounded-full"
        style={{ backgroundColor: rule.category_color || 'var(--color-muted-foreground)' }}
      />
      {/* Narrow: name and details get the full width, then amount and actions share a row (and
          wrap rather than overlap). Wider: amount and actions sit inline beside them. */}
      <div
        className={cn(
          'flex min-w-0 flex-wrap items-center gap-x-3 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_auto]',
          paused && 'text-muted-foreground'
        )}
      >
        <p className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium sm:col-start-1 sm:row-start-1 sm:w-auto">
          <span className="min-w-0 break-words">{name}</span>
          {paused ? (
            <span className="bg-muted text-muted-foreground rounded-md px-1.5 text-xs leading-5 font-medium">
              {t('rules.paused')}
            </span>
          ) : null}
          {ended ? (
            <span className="bg-muted text-muted-foreground rounded-md px-1.5 text-xs leading-5 font-medium">
              {t('rules.ended')}
            </span>
          ) : null}
        </p>
        <p className="text-muted-foreground flex w-full min-w-0 flex-wrap gap-x-1 text-xs sm:col-start-1 sm:row-start-2 sm:w-auto">
          <span className="whitespace-nowrap">{t(frequencyKey(rule.frequency))}</span>
          {rule.account_name ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="break-words">{rule.account_name}</span>
            </>
          ) : null}
          {!paused && !ended ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                {t('rules.next', { date: formatScheduleDate(rule.next_date, locale) })}
              </span>
            </>
          ) : null}
          {rule.end_date && !ended ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                {t('rules.ends', {
                  date: formatScheduleDate(rule.end_date, locale, {
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                  }),
                })}
              </span>
            </>
          ) : null}
          {accountState || isTransfer ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-warning">{accountState ?? t('rules.transfer')}</span>
            </>
          ) : null}
        </p>
        <span className="mr-auto min-w-0 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:mr-0 sm:text-right">
          <UpcomingAmount
            item={{ amountCentavos: amount, currency, kind, settled: paused }}
            locale={locale}
            unavailableLabel={
              amount !== null && currency === null
                ? // Exact stored decimal without inventing a denomination.
                  `${formatNativeMoney(amount, '—', locale, 'separate')} · ${t('item.currencyUnknown')}`
                : t('item.amountUnavailable')
            }
          />
        </span>
        <span className="flex justify-end gap-1 sm:col-start-3 sm:row-span-2 sm:row-start-1">
          {isTransfer ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 sm:size-8"
              aria-label={t('rules.edit', { name })}
              onClick={() => openRecurringDialog(rule.id)}
            >
              <Pencil aria-hidden="true" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 aria-disabled:opacity-50 sm:size-8"
            aria-label={
              resumeBlocked
                ? t(isTransfer ? 'rules.resumeBlockedTransfer' : 'rules.resumeBlockedAccount', {
                    name,
                  })
                : t(paused ? 'rules.resume' : 'rules.pause', { name })
            }
            aria-disabled={resumeBlocked || undefined}
            disabled={busy}
            onClick={resumeBlocked ? undefined : onToggle}
          >
            {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="hover:text-destructive size-11 sm:size-8"
            aria-label={t('rules.delete', { name })}
            disabled={busy}
            onClick={onDelete}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </span>
      </div>
    </li>
  )
}

function MonthlyEstimate({
  rules,
  locale,
}: {
  rules: readonly RecurringRuleWithDetails[]
  locale: string
}) {
  const { t } = useTranslation('upcoming')
  // Wide windows have room for the estimate, so it opens as the panel's footer section there.
  const [open, setOpen] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 80rem)').matches
  )
  const panelId = useId()
  const estimate = open ? estimateMonthlyCost(rules) : null
  return (
    <div className="border-border mt-auto border-t pt-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="text-accent -ml-2 min-h-11 sm:min-h-9"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {t('estimate.toggle')}
        <ChevronDown
          aria-hidden="true"
          className={cn('transition-transform motion-reduce:transition-none', open && 'rotate-180')}
        />
      </Button>
      {estimate ? (
        <div id={panelId} className="space-y-2 pt-1 pb-1">
          {estimate.ruleCount === 0 ? (
            <p className="text-muted-foreground text-sm">{t('estimate.none')}</p>
          ) : (
            <>
              {estimate.totals.length > 0 ? (
                <ul className="flex flex-wrap gap-x-6 gap-y-1">
                  {estimate.totals.map((total) => (
                    <li key={total.currency} className="text-lg font-semibold tabular-nums">
                      {t('estimate.perMonth', {
                        amount: formatNativeMoney(total.centavos, total.currency, locale),
                      })}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="text-muted-foreground max-w-prose text-xs">
                {t('estimate.basis', { count: estimate.ruleCount })}
              </p>
              {estimate.withheldCurrencies.length > 0 ? (
                <p role="status" className="text-warning text-xs">
                  {t('estimate.withheld', {
                    currencies: estimate.withheldCurrencies.join(', '),
                  })}
                </p>
              ) : null}
              {estimate.invalidRules.length > 0 ? (
                <p className="text-warning text-xs break-words">
                  {t('estimate.invalidRules', { rules: estimate.invalidRules.join(', ') })}
                </p>
              ) : null}
              {estimate.unknownCurrencyRules.length > 0 ? (
                <p className="text-warning text-xs break-words">
                  {t('estimate.unknownCurrencyRules', {
                    rules: estimate.unknownCurrencyRules.join(', '),
                  })}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}

export function UpcomingRules({
  rules,
  loading,
  error,
  onRetry,
  today,
  headingId,
}: {
  rules: readonly RecurringRuleWithDetails[]
  loading: boolean
  error: string | null
  onRetry: () => void
  today: string
  headingId: string
}) {
  const { t, i18n } = useTranslation('upcoming')
  const locale = formatLocale(i18n)
  const openRecurringDialog = useUIStore((state) => state.openRecurringDialog)
  const toggleActive = useRecurringStore((state) => state.toggleActive)
  const removeRule = useRecurringStore((state) => state.remove)
  const [visible, setVisible] = useState(PAGE_SIZE)
  const [deleteTarget, setDeleteTarget] = useState<RecurringRuleWithDetails | null>(null)
  const [deleting, setDeleting] = useState(false)
  const focusHeadingAfterClose = useRef(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const activeCount = rules.filter((rule) => rule.active === 1).length
  const shown = rules.slice(0, visible)
  const remaining = rules.length - shown.length
  // With cached rules a failed refresh is a warning over them; with none it replaces the list.
  const blocked = Boolean(error) && rules.length === 0
  const staleError = Boolean(error) && rules.length > 0 && !loading

  const toggle = (id: string) => {
    setBusyId(id)
    setActionError(null)
    toggleActive(id)
      .catch((toggleError: unknown) =>
        setActionError(t('rules.actionError', { message: getErrorMessage(toggleError) }))
      )
      .finally(() => setBusyId(null))
  }

  const confirmDelete = () => {
    if (!deleteTarget || deleting) return
    const { description: name } = deleteTarget
    setDeleting(true)
    setActionError(null)
    // The rule exactly as it was reviewed: the store refuses it if it has changed since.
    removeRule(deleteTarget)
      .then(() => {
        toast.success(t('rules.deleted', { name }))
        // The row that held focus is gone; the heading is the nearest stable place.
        focusHeadingAfterClose.current = true
      })
      .catch((deleteError: unknown) =>
        setActionError(
          deleteError instanceof RecurringRuleStaleError
            ? t(deleteError.reason === 'missing' ? 'rules.deleteMissing' : 'rules.deleteChanged', {
                name,
              })
            : t('rules.deleteError', { message: getErrorMessage(deleteError) })
        )
      )
      .finally(() => {
        setDeleting(false)
        setDeleteTarget(null)
      })
  }

  // Focus can only move once the confirmation has unmounted and released its focus trap.
  useEffect(() => {
    if (deleteTarget !== null || !focusHeadingAfterClose.current) return
    focusHeadingAfterClose.current = false
    document.getElementById(headingId)?.focus({ preventScroll: true })
  }, [deleteTarget, headingId])

  return (
    <NativePanel
      id="repeating"
      aria-labelledby={headingId}
      className="flex h-full min-w-0 scroll-mt-4 flex-col p-4 sm:p-5 xl:min-h-0"
    >
      <header className="border-border flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b pb-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <h2 id={headingId} tabIndex={-1} className="text-base font-semibold focus:outline-none">
            {t('rules.title')}
          </h2>
          {!loading && !blocked ? (
            <p className="text-muted-foreground text-xs tabular-nums">
              {t('rules.summary', {
                active: numberFormat(locale).format(activeCount),
                paused: numberFormat(locale).format(rules.length - activeCount),
              })}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11 sm:min-h-9"
          onClick={() => openRecurringDialog()}
        >
          <Plus aria-hidden="true" />
          {t('rules.add')}
        </Button>
      </header>
      {actionError ? (
        <p role="alert" className="text-destructive mt-3 text-xs wrap-anywhere">
          {actionError}
        </p>
      ) : null}
      {staleError ? (
        <div
          role="status"
          className="border-warning/40 bg-warning/10 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
        >
          <p className="min-w-0 wrap-anywhere">{t('rules.staleError')}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-9"
            onClick={onRetry}
          >
            {t('rules.retry')}
          </Button>
        </div>
      ) : null}
      {loading ? (
        <div role="status" className="space-y-3 pt-4">
          <span className="sr-only">{t('rules.loading')}</span>
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} aria-hidden="true" className="space-y-2">
              <Skeleton className="h-3.5 w-1/2" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          ))}
        </div>
      ) : blocked ? (
        <div role="alert" className="flex flex-col items-start gap-2 pt-4 text-sm">
          <p className="text-foreground font-medium">{t('rules.error')}</p>
          <p className="text-muted-foreground text-xs wrap-anywhere">{error}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-9"
            onClick={onRetry}
          >
            {t('rules.retry')}
          </Button>
        </div>
      ) : rules.length === 0 ? (
        <div className="flex flex-col items-start gap-3 py-8">
          <span className="native-inset text-accent grid size-10 place-content-center">
            <Repeat aria-hidden="true" className="size-5" />
          </span>
          <div>
            <p className="text-sm font-medium">{t('rules.emptyTitle')}</p>
            <p className="text-muted-foreground mt-1 max-w-prose text-xs">{t('rules.emptyHint')}</p>
          </div>
        </div>
      ) : (
        <>
          {/* From `xl` the panel fills the window and only the rules scroll; each row's
              buttons keep it reachable by keyboard. */}
          <div
            data-upcoming-scroll=""
            className="min-w-0 xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:overscroll-contain"
          >
            <ul aria-label={t('rules.list')} className="mt-1 min-w-0">
              {shown.map((rule) => (
                <RuleRow
                  key={rule.id}
                  rule={rule}
                  today={today}
                  locale={locale}
                  busy={busyId === rule.id}
                  onToggle={() => toggle(rule.id)}
                  onDelete={() => setDeleteTarget(rule)}
                />
              ))}
            </ul>
          </div>
          {remaining > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <p className="text-muted-foreground text-xs tabular-nums">
                {t('rules.shown', { shown: shown.length, total: rules.length })}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-accent min-h-11 sm:min-h-9"
                onClick={() => setVisible((count) => count + PAGE_SIZE)}
              >
                {t('rules.showMore', { count: Math.min(PAGE_SIZE, remaining) })}
              </Button>
            </div>
          ) : null}
        </>
      )}
      {!loading && !blocked ? <MonthlyEstimate rules={rules} locale={locale} /> : null}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        title={t('rules.deleteTitle')}
        description={t('rules.deleteDescription', { name: deleteTarget?.description ?? '' })}
        confirmLabel={t('rules.deleteConfirm')}
        cancelLabel={t('rules.deleteCancel')}
        variant="destructive"
        isLoading={deleting}
        onConfirm={confirmDelete}
      />
    </NativePanel>
  )
}
