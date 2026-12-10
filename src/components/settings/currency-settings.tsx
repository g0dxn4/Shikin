import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CheckCircle2, Edit3, Loader2, Plus } from 'lucide-react'
import dayjs from 'dayjs'
import { FX_CURRENCIES, type DatedExchangeRate } from '@shikin/finance-core/fx'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AmountInput } from '@/components/ui/amount-input'
import { useAmountInputMessages } from '@/components/ui/use-amount-input-messages'
import { Label } from '@/components/ui/label'
import { SettingsDisclosureRow, SettingsRow } from '@/components/settings/settings-rows'
import { formatDecimalInput, parseDecimalInput } from '@/lib/amount-input'
import { getErrorMessage } from '@/lib/errors'
import { useCurrencyStore } from '@/stores/currency-store'

function defaultTarget(fromCurrency: string, preferredCurrency: string): string {
  if (preferredCurrency !== fromCurrency) return preferredCurrency
  return FX_CURRENCIES.find((currency) => currency !== fromCurrency) ?? 'EUR'
}

interface CurrencySettingsProps {
  manualRatesOpen?: boolean
  onManualRatesOpenChange?: (open: boolean) => void
}

export function CurrencySettings({
  manualRatesOpen = true,
  onManualRatesOpenChange,
}: CurrencySettingsProps = {}) {
  const { t } = useTranslation('settings')
  const { t: tCommon } = useTranslation('common')
  const amountMessages = useAmountInputMessages()
  const {
    mainCurrency,
    preferredCurrency,
    manualRates,
    isLoading,
    error,
    setPreferredCurrency,
    saveExchangeRate,
  } = useCurrencyStore()
  const today = dayjs().format('YYYY-MM-DD')
  const savedOrSuggested = mainCurrency ?? preferredCurrency
  const [mainDraft, setMainDraft] = useState(savedOrSuggested)
  const [fromCurrency, setFromCurrency] = useState('USD')
  const [toCurrency, setToCurrency] = useState(() => defaultTarget('USD', savedOrSuggested))
  const [rateDecimal, setRateDecimal] = useState('')
  const [effectiveFrom, setEffectiveFrom] = useState(today)
  const [sourceNote, setSourceNote] = useState('')
  const [auditNote, setAuditNote] = useState('')
  const [acknowledged, setAcknowledged] = useState(false)
  const [correction, setCorrection] = useState<DatedExchangeRate | null>(null)
  const [isSavingMain, setIsSavingMain] = useState(false)
  const [isSavingRate, setIsSavingRate] = useState(false)

  useEffect(() => setMainDraft(savedOrSuggested), [savedOrSuggested])

  useEffect(() => {
    if (!correction && mainCurrency && mainCurrency !== fromCurrency) {
      setToCurrency(mainCurrency)
    }
  }, [correction, fromCurrency, mainCurrency])

  const supersededIds = useMemo(
    () =>
      new Set(
        manualRates.flatMap((rate) => (rate.supersedesRateId ? [rate.supersedesRateId] : []))
      ),
    [manualRates]
  )
  const displayedRates = useMemo(
    () =>
      [...manualRates].sort(
        (a, b) =>
          b.effectiveFrom.localeCompare(a.effectiveFrom) ||
          b.createdAt.localeCompare(a.createdAt) ||
          b.id.localeCompare(a.id)
      ),
    [manualRates]
  )
  const historicalChange = Boolean(correction) || effectiveFrom < today

  const resetRateForm = () => {
    const nextFrom = 'USD'
    setCorrection(null)
    setFromCurrency(nextFrom)
    setToCurrency(defaultTarget(nextFrom, mainCurrency ?? preferredCurrency))
    setRateDecimal('')
    setEffectiveFrom(today)
    setSourceNote('')
    setAuditNote('')
    setAcknowledged(false)
  }

  const beginCorrection = (rate: DatedExchangeRate) => {
    setCorrection(rate)
    setFromCurrency(rate.fromCurrency)
    setToCurrency(rate.toCurrency)
    setRateDecimal(formatDecimalInput(rate.rateDecimal))
    setEffectiveFrom(rate.effectiveFrom)
    setSourceNote(rate.sourceNote ?? '')
    setAuditNote('')
    setAcknowledged(false)
    document
      .getElementById('manual-fx-form')
      ?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }

  const saveMain = async () => {
    setIsSavingMain(true)
    try {
      await setPreferredCurrency(mainDraft)
      toast.success(t('currency.mainSaved', { currency: mainDraft }))
    } catch (saveError) {
      toast.error(getErrorMessage(saveError, tCommon('status.error')))
    } finally {
      setIsSavingMain(false)
    }
  }

  const saveRate = async (event: React.FormEvent) => {
    event.preventDefault()
    const rate = parseDecimalInput(rateDecimal, { sign: 'positive' })
    if (!rate.ok) {
      toast.error(amountMessages[rate.problem])
      return
    }
    setIsSavingRate(true)
    try {
      await saveExchangeRate({
        fromCurrency,
        toCurrency,
        rateDecimal: rate.decimal,
        effectiveFrom,
        replacesRateId: correction?.id ?? null,
        sourceNote: sourceNote.trim() || null,
        auditNote: historicalChange ? auditNote.trim() : null,
        acknowledgeHistoricalChange: historicalChange ? acknowledged : false,
      })
      toast.success(t(correction ? 'currency.correctionSaved' : 'currency.rateSaved'))
      resetRateForm()
    } catch (saveError) {
      toast.error(getErrorMessage(saveError, tCommon('status.error')))
    } finally {
      setIsSavingRate(false)
    }
  }

  return (
    <>
      <SettingsRow
        id="main-currency"
        title={t('currency.mainCurrency')}
        titleFor="main-currency-select"
        aside={
          <p className="text-muted-foreground mt-1 text-xs">{t('currency.mainDescription')}</p>
        }
      >
        <div className="space-y-3">
          {!mainCurrency && (
            <div className="native-callout max-w-3xl" data-tone="warning">
              <AlertTriangle aria-hidden="true" />
              <div className="min-w-0">
                <strong className="text-warning block font-semibold">
                  {t('currency.setupRequiredTitle')}
                </strong>
                <p className="text-muted-foreground mt-0.5">
                  {t('currency.setupRequiredDescription', { currency: preferredCurrency })}
                </p>
              </div>
            </div>
          )}
          <div className="flex max-w-xl min-w-0 flex-col gap-2 sm:flex-row sm:items-end">
            <select
              id="main-currency-select"
              value={mainDraft}
              onChange={(event) => setMainDraft(event.target.value)}
              className="native-select min-w-0 flex-1"
              disabled={isSavingMain}
            >
              {FX_CURRENCIES.map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </select>
            <Button
              type="button"
              onClick={() => void saveMain()}
              disabled={isSavingMain || mainDraft === mainCurrency}
              className="w-full sm:w-auto"
            >
              {isSavingMain ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <CheckCircle2 className="size-4" />
              )}
              {isSavingMain ? tCommon('actions.saving') : t('currency.saveMain')}
            </Button>
          </div>
          <p className="text-muted-foreground max-w-prose text-xs">
            {t('currency.mainChangeWarning')}
          </p>
        </div>
      </SettingsRow>

      <SettingsDisclosureRow
        id="manual-rates"
        title={t('currency.manualRatesTitle')}
        summary={t('currency.manualRatesSummary', { count: manualRates.length })}
        open={manualRatesOpen}
        onOpenChange={(open) => onManualRatesOpenChange?.(open)}
      >
        <section aria-labelledby="current-rate-authority-title" className="space-y-2">
          <div>
            <h3 id="current-rate-authority-title" className="text-sm font-semibold">
              {t('currency.currentAuthority')}
            </h3>
            <p className="text-muted-foreground mt-0.5 text-xs">
              {t('currency.currentAuthorityDescription')}
            </p>
          </div>
          {displayedRates.some((rate) => !supersededIds.has(rate.id)) ? (
            <ul className="divide-border max-w-3xl divide-y">
              {displayedRates
                .filter((rate) => !supersededIds.has(rate.id))
                .map((rate) => (
                  <li
                    key={`authority:${rate.id}`}
                    className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-2"
                  >
                    <span className="text-sm font-semibold break-words tabular-nums">
                      {rate.fromCurrency}/{rate.toCurrency} · {rate.rateDecimal}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {t('currency.effectiveLabel', { date: rate.effectiveFrom })}
                    </span>
                  </li>
                ))}
            </ul>
          ) : (
            <p className="text-muted-foreground text-sm">{t('currency.emptyHistory')}</p>
          )}
        </section>

        <form
          id="manual-fx-form"
          className="border-border space-y-4 border-t pt-5"
          onSubmit={saveRate}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">
                {t(correction ? 'currency.correctRate' : 'currency.addRate')}
              </h3>
              <p className="text-muted-foreground mt-0.5 text-xs">{t('currency.directionHelp')}</p>
            </div>
            {correction && (
              <Button type="button" variant="outline" size="sm" onClick={resetRateForm}>
                {tCommon('actions.cancel')}
              </Button>
            )}
          </div>

          <div className="grid max-w-6xl min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="fx-from">{t('currency.from')}</Label>
              <select
                id="fx-from"
                value={fromCurrency}
                onChange={(event) => {
                  const next = event.target.value
                  setFromCurrency(next)
                  if (next === toCurrency) {
                    setToCurrency(defaultTarget(next, mainCurrency ?? preferredCurrency))
                  }
                }}
                className="native-select w-full min-w-0"
                disabled={Boolean(correction)}
              >
                {FX_CURRENCIES.map((currency) => (
                  <option key={currency} value={currency}>
                    {currency}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="fx-to">{t('currency.to')}</Label>
              <select
                id="fx-to"
                value={toCurrency}
                onChange={(event) => setToCurrency(event.target.value)}
                className="native-select w-full min-w-0"
                disabled={Boolean(correction)}
              >
                {FX_CURRENCIES.map((currency) => (
                  <option key={currency} value={currency}>
                    {currency}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="fx-rate">{t('currency.rateDecimal')}</Label>
              <AmountInput
                id="fx-rate"
                value={rateDecimal}
                onChange={(event) => setRateDecimal(event.target.value)}
                placeholder="17.25"
                aria-describedby="fx-rate-meaning"
                required
              />
              <p id="fx-rate-meaning" className="text-muted-foreground text-xs">
                {t('currency.rateMeaning', { from: fromCurrency, to: toCurrency })}
              </p>
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="fx-effective-from">{t('currency.effectiveFrom')}</Label>
              <Input
                id="fx-effective-from"
                type="date"
                value={effectiveFrom}
                onChange={(event) => setEffectiveFrom(event.target.value)}
                disabled={Boolean(correction)}
                required
              />
            </div>
          </div>

          <div className="max-w-3xl space-y-1.5">
            <Label htmlFor="fx-source-note">{t('currency.sourceNote')}</Label>
            <Input
              id="fx-source-note"
              value={sourceNote}
              onChange={(event) => setSourceNote(event.target.value)}
              maxLength={1000}
              placeholder={t('currency.sourceNotePlaceholder')}
            />
          </div>

          {historicalChange && (
            <div className="max-w-3xl space-y-3">
              <p className="native-callout" data-tone="warning">
                <AlertTriangle aria-hidden="true" />
                <span className="min-w-0">{t('currency.historicalWarning')}</span>
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="fx-audit-note">{t('currency.auditNote')}</Label>
                <Input
                  id="fx-audit-note"
                  value={auditNote}
                  onChange={(event) => setAuditNote(event.target.value)}
                  maxLength={1000}
                  required
                />
              </div>
              <label className="flex min-h-11 cursor-pointer items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={(event) => setAcknowledged(event.target.checked)}
                  className="accent-primary mt-1 size-4 shrink-0"
                  required
                />
                <span>{t('currency.acknowledgeHistorical')}</span>
              </label>
            </div>
          )}

          {fromCurrency === toCurrency && (
            <p role="alert" className="text-destructive text-sm">
              {t('currency.sameCurrencyError')}
            </p>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm break-words">
              {error}
            </p>
          )}

          <Button
            type="submit"
            disabled={
              isSavingRate ||
              isLoading ||
              fromCurrency === toCurrency ||
              (historicalChange && (!auditNote.trim() || !acknowledged))
            }
            className="w-full sm:w-auto"
          >
            {isSavingRate ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Plus className="size-4" />
            )}
            {isSavingRate
              ? tCommon('actions.saving')
              : t(correction ? 'currency.saveCorrection' : 'currency.saveRate')}
          </Button>
        </form>

        <section
          aria-labelledby="rate-history-title"
          className="border-border space-y-2 border-t pt-5"
        >
          <div>
            <h3 id="rate-history-title" className="text-sm font-semibold">
              {t('currency.history')}
            </h3>
            <p className="text-muted-foreground mt-0.5 text-xs">
              {t('currency.historyDescription')}
            </p>
          </div>
          {displayedRates.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t('currency.emptyHistory')}</p>
          ) : (
            <ul className="divide-border min-w-0 divide-y">
              {displayedRates.map((rate) => {
                const corrected = supersededIds.has(rate.id)
                return (
                  <li
                    key={rate.id}
                    className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-2 py-3"
                  >
                    <div className="min-w-0 basis-40">
                      <p className="text-sm font-semibold break-words">
                        {rate.fromCurrency} → {rate.toCurrency}
                      </p>
                      <p className="text-muted-foreground text-xs">
                        {t('currency.effectiveLabel', { date: rate.effectiveFrom })}
                        {' · '}
                        <span
                          className={
                            corrected ? 'text-muted-foreground' : 'text-success font-medium'
                          }
                        >
                          {t(corrected ? 'currency.statusCorrected' : 'currency.statusCurrent')}
                        </span>
                      </p>
                    </div>
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="text-sm break-all tabular-nums">
                        1 {rate.fromCurrency} = {rate.rateDecimal} {rate.toCurrency}
                      </p>
                      {rate.sourceNote && (
                        <p className="text-muted-foreground text-xs break-words">
                          {rate.sourceNote}
                        </p>
                      )}
                      <p className="text-muted-foreground font-mono text-xs break-all">{rate.id}</p>
                    </div>
                    {!corrected && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => beginCorrection(rate)}
                      >
                        <Edit3 className="size-3.5" />
                        {t('currency.correct')}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </SettingsDisclosureRow>
    </>
  )
}
