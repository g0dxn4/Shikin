import { describe, expect, it, vi } from 'vitest'
import i18next from 'i18next'
import { TransactionWriteRefusalError } from '@shikin/finance-core'
import { resources } from '@/i18n'
import { transactionErrorMessage } from '../transaction-error-message'

vi.mock('@/stores/account-store', () => ({
  useAccountStore: {
    getState: () => ({
      getById: (id: string) => (id === 'card' ? { id, name: 'Old card' } : undefined),
    }),
  },
}))

async function translator(lng: 'en' | 'es') {
  const instance = i18next.createInstance()
  await instance.init({
    lng,
    resources,
    ns: ['transactions'],
    interpolation: { escapeValue: false },
  })
  return instance.getFixedT(lng, 'transactions')
}

const refusal = (reason: TransactionWriteRefusalError['reason'], accountIds: string[] = []) =>
  new TransactionWriteRefusalError({ success: false, reason, message: 'core', accountIds })

describe('transactionErrorMessage', () => {
  it.each([
    ['en', 'invalid_date', "That date doesn't exist. Pick a real date."],
    ['en', 'amount_out_of_range', 'Amounts must be above 0 and at most 1,000,000,000.00.'],
    ['en', 'split_financial_edit', 'In a split transaction you can only change the date here.'],
    ['en', 'split_parts_minimum', 'A split needs at least two parts.'],
    [
      'en',
      'recurring_rule_mismatch',
      "This transaction is linked to a recurring rule that doesn't match it. Ask the assistant to unlink it, then try again.",
    ],
    ['es', 'invalid_date', 'Esa fecha no existe. Elige una fecha real.'],
    ['es', 'amount_out_of_range', 'El monto debe ser mayor que 0 y como máximo 1,000,000,000.00.'],
    [
      'es',
      'split_financial_edit',
      'En una transacción dividida aquí solo puedes cambiar la fecha.',
    ],
    ['es', 'split_parts_minimum', 'Una división necesita al menos dos partes.'],
    [
      'es',
      'recurring_rule_mismatch',
      'Esta transacción está vinculada a una regla recurrente que no coincide. Pide al asistente que la desvincule e inténtalo de nuevo.',
    ],
  ] as const)('translates %s %s', async (lng, reason, message) => {
    expect(transactionErrorMessage(refusal(reason), await translator(lng))).toBe(message)
  })

  it('names one archived account in the singular', async () => {
    const error = refusal('archived_account_balance_mutation', ['card'])
    expect(transactionErrorMessage(error, await translator('en'))).toBe(
      'This would change the balance of the archived account Old card. Restore the account first (Accounts → Restore Account).'
    )
    expect(transactionErrorMessage(error, await translator('es'))).toBe(
      'Esto cambiaría el saldo de la cuenta archivada Old card. Restaura la cuenta primero (Cuentas → Restaurar Cuenta).'
    )
  })

  it('names several archived accounts in the plural, falling back to the id', async () => {
    const error = refusal('archived_account_balance_mutation', ['card', 'gone'])
    expect(transactionErrorMessage(error, await translator('en'))).toBe(
      'This would change the balances of the archived accounts Old card, gone. Restore the accounts first (Accounts → Restore Account).'
    )
    expect(transactionErrorMessage(error, await translator('es'))).toBe(
      'Esto cambiaría los saldos de las cuentas archivadas Old card, gone. Restaura las cuentas primero (Cuentas → Restaurar Cuenta).'
    )
  })

  it('keeps other errors on the existing message path', async () => {
    const t = await translator('es')
    expect(transactionErrorMessage(new Error('DB error'), t)).toBe('DB error')
    expect(transactionErrorMessage(null, t)).toBe('Algo salio mal')
  })
})
