import { ConflictingDailyPriceError } from '@/lib/price-service'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { InvestmentForm, type InvestmentFormValues } from './investment-form'
import {
  useInvestmentStore,
  type InvestmentWithPrice,
  type QuoteIntent,
} from '@/stores/investment-store'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { getErrorMessage } from '@/lib/errors'

/** Add or edit one holding. A new holding starts in the given account and currency. */
export function InvestmentDialog({
  open,
  onOpenChange,
  investment,
  defaultAccountId,
  defaultCurrency,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  investment?: InvestmentWithPrice
  defaultAccountId?: string
  defaultCurrency?: string
}) {
  const { t } = useTranslation('investments')
  const { t: tCommon } = useTranslation('common')
  const [isLoading, setIsLoading] = useState(false)
  const [isDirty, setIsDirty] = useState(false)
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const add = useInvestmentStore((state) => state.add)
  const update = useInvestmentStore((state) => state.update)
  const title = investment ? t('editInvestment') : t('addInvestment')

  const close = () => {
    setIsDirty(false)
    onOpenChange(false)
  }

  const handleSubmit = async (data: InvestmentFormValues, quoteIntent: QuoteIntent) => {
    setIsLoading(true)
    try {
      if (investment) {
        await update(investment.id, data, quoteIntent)
        toast.success(t('toast.updated'))
      } else {
        await add(data)
        toast.success(t('toast.created'))
      }
      close()
    } catch (error) {
      toast.error(
        error instanceof ConflictingDailyPriceError
          ? t('toast.quoteConflict')
          : getErrorMessage(error, t('toast.error'))
      )
    } finally {
      setIsLoading(false)
    }
  }

  const handleRequestClose = () => {
    if (isLoading) return
    if (isDirty) {
      setConfirmDiscardOpen(true)
      return
    }
    close()
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && handleRequestClose()}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {investment ? `${investment.symbol} · ${investment.name}` : t('form.description')}
            </DialogDescription>
          </DialogHeader>
          <InvestmentForm
            key={investment?.id ?? 'new'}
            investment={investment}
            defaultAccountId={defaultAccountId}
            defaultCurrency={defaultCurrency}
            onSubmit={handleSubmit}
            isLoading={isLoading}
            onDirtyChange={setIsDirty}
          />
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmDiscardOpen}
        onOpenChange={setConfirmDiscardOpen}
        title={t('discard.title')}
        description={t('discard.description')}
        confirmLabel={t('discard.confirm')}
        cancelLabel={tCommon('actions.cancel')}
        variant="destructive"
        onConfirm={() => {
          setConfirmDiscardOpen(false)
          close()
        }}
      />
    </>
  )
}
