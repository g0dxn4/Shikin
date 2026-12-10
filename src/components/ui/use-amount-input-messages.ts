import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import type { AmountInputMessages } from '@/lib/amount-input'

/** Why a typed amount was refused, in the interface language. */
export function useAmountInputMessages(): AmountInputMessages {
  const { t } = useTranslation('common')
  return useMemo(
    () => ({
      empty: t('amountInput.empty'),
      format: t('amountInput.format'),
      precision: t('amountInput.precision'),
      negative: t('amountInput.negative'),
      zero: t('amountInput.zero'),
      range: t('amountInput.range'),
    }),
    [t]
  )
}
