import { readCurrentAmountsWithUnknown, sumCentavos } from '../dated-read.js'
import {
  z,
  query,
  fromCentavos,
  toCentavos,
  currencyCode,
  nonNegativeMoneyAmount,
  normalizeCurrencyCode,
  type ToolDefinition,
} from './shared.js'

type DebtAccountRow = {
  id: string
  name: string
  currency: string | null
  balance: number
}

type DebtPlanRow = {
  id: string
  name: string
  currency: string | null
  balance: number
  apr: number
  estimatedMinPayment: number
}

const APR_LIMITATION =
  'MVP limitation: APR defaults to 0% because accounts do not store APR yet, so interest is excluded from this estimate.'

const MIN_PAYMENT_ESTIMATE =
  'Monthly minimums are estimates (2% of the balance, at least 25.00 in the card currency), not statement minimums or amounts due.'

function describePayoff(currency: string, totalDebt: number, monthsToPayoff: number | null) {
  const debt = `${currency} ${totalDebt.toFixed(2)}`
  return monthsToPayoff === null
    ? `No payoff horizon at the estimated monthly payment for ${debt}`
    : `~${monthsToPayoff} months to pay off ${debt}`
}

/** One payoff plan per currency; balances and payments are never added across currencies. */
function planForCurrency(
  currency: string,
  debts: DebtPlanRow[],
  strategy: 'snowball' | 'avalanche',
  extraCentavos: number
) {
  const sorted = [...debts].sort((a, b) => {
    if (strategy === 'avalanche') {
      return b.apr - a.apr || a.balance - b.balance
    }
    return a.balance - b.balance
  })
  const totalDebt = sumCentavos(debts.map((debt) => debt.balance))
  const totalEstimatedMinPayment = sumCentavos(debts.map((debt) => debt.estimatedMinPayment))
  const monthlyPayment = totalEstimatedMinPayment + extraCentavos

  return {
    currency,
    totalDebt: fromCentavos(totalDebt),
    // Simple estimate: total / monthly (no interest since APR defaults to 0)
    monthsToPayoff: monthlyPayment > 0 ? Math.ceil(totalDebt / monthlyPayment) : null,
    estimatedTotalMinimumPayment: fromCentavos(totalEstimatedMinPayment),
    extraMonthlyPayment: fromCentavos(extraCentavos),
    payoffOrder: sorted.map((debt) => debt.name),
  }
}

const getDebtPayoffPlan: ToolDefinition = {
  name: 'get-debt-payoff-plan',
  effects: { readOnly: true, writesTo: [] },
  description:
    'Calculate a debt payoff plan using snowball or avalanche strategy. Pulls credit card debts from accounts automatically and plans each currency separately; MVP projections use 0% APR because accounts do not store APR yet.',
  schema: z.object({
    strategy: z
      .enum(['snowball', 'avalanche'])
      .optional()
      .default('avalanche')
      .describe(
        'Payoff strategy. Avalanche uses highest APR first when APR data exists; in this MVP accounts do not store APR, so avalanche falls back to smallest balance first. Snowball = smallest balance first.'
      ),
    extraPayment: nonNegativeMoneyAmount(
      'Extra monthly payment on top of minimums, in the plan currency. Pass currency when debts span several currencies.'
    )
      .optional()
      .default(0),
    currency: currencyCode(
      'Plan only credit card debts in this currency. Required with extraPayment when debts span several currencies.'
    ).optional(),
  }),
  execute: async ({ strategy, extraPayment, currency }) => {
    const accounts = await query<DebtAccountRow>(
      `SELECT * FROM accounts WHERE type = 'credit_card' AND is_archived = 0 AND balance < 0`
    )

    const allDebts: DebtPlanRow[] = accounts.map((a) => ({
      id: a.id,
      name: a.name,
      // No stored currency is reported as unknown, never relabeled.
      currency: normalizeCurrencyCode(a.currency) || null,
      balance: Math.abs(a.balance),
      apr: 0, // MVP: accounts have no APR column, so CLI projections exclude interest.
      // Estimate only: 2% of the balance or 25.00, whichever is larger, in the card's currency.
      estimatedMinPayment: Math.max(Math.round(Math.abs(a.balance) * 0.02), 2500),
    }))
    const debts = currency ? allDebts.filter((debt) => debt.currency === currency) : allDebts

    if (debts.length === 0) {
      return {
        success: true,
        message: currency
          ? `No ${currency} credit card debts found.`
          : 'No credit card debts found. All credit card balances are zero or positive.',
        debts: [],
      }
    }

    const knownDebts = debts.filter(
      (debt): debt is DebtPlanRow & { currency: string } => debt.currency !== null
    )
    const unknownCurrencyDebts = debts
      .filter((debt) => debt.currency === null)
      .map((debt) => ({ id: debt.id, name: debt.name, balance: fromCentavos(debt.balance) }))
    const currencies = [...new Set(knownDebts.map((debt) => debt.currency))].sort()
    const extraCentavos = toCentavos(extraPayment ?? 0)
    if (extraCentavos !== 0 && currencies.length > 1) {
      return {
        success: false,
        reason: 'currency_required_for_extra_payment',
        currencies,
        message: `Credit card debts span ${currencies.join(', ')}. Pass currency to say which currency extraPayment is in; amounts are never added across currencies.`,
      }
    }

    const resolvedStrategy = strategy ?? 'avalanche'
    const plansByCurrency = currencies.map((planCurrency) =>
      planForCurrency(
        planCurrency,
        knownDebts.filter((debt) => debt.currency === planCurrency),
        resolvedStrategy,
        extraCentavos
      )
    )
    const single =
      plansByCurrency.length === 1 && unknownCurrencyDebts.length === 0 ? plansByCurrency[0] : null
    const mainConversion = readCurrentAmountsWithUnknown(
      debts.map((debt) => ({ id: debt.id, amountCentavos: debt.balance, currency: debt.currency }))
    )

    return {
      success: true,
      strategy: resolvedStrategy,
      currency: single?.currency ?? null,
      debts: debts.map((d) => ({
        name: d.name,
        currency: d.currency,
        balance: fromCentavos(d.balance),
        apr: d.apr,
        estimatedMinPayment: fromCentavos(d.estimatedMinPayment),
      })),
      totalDebt: single?.totalDebt ?? null,
      monthsToPayoff: single?.monthsToPayoff ?? null,
      estimatedTotalMinimumPayment: single?.estimatedTotalMinimumPayment ?? null,
      extraMonthlyPayment: extraPayment ?? 0,
      payoffOrder: single?.payoffOrder ?? null,
      plansByCurrency,
      unknownCurrencyDebts,
      mainConversion,
      message: single
        ? `${resolvedStrategy} strategy: ${describePayoff(single.currency, single.totalDebt, single.monthsToPayoff)} in debt.${extraPayment ? ` With ${single.currency} ${single.extraMonthlyPayment.toFixed(2)}/month extra payment.` : ''} ${MIN_PAYMENT_ESTIMATE} ${APR_LIMITATION}`
        : [
            `${resolvedStrategy} strategy, planned separately per currency because amounts are never added across currencies:`,
            ...plansByCurrency.map(
              (plan) =>
                `${plan.currency}: ${describePayoff(plan.currency, plan.totalDebt, plan.monthsToPayoff)}${plan.extraMonthlyPayment ? ` with ${plan.currency} ${plan.extraMonthlyPayment.toFixed(2)}/month extra` : ''}.`
            ),
            unknownCurrencyDebts.length > 0
              ? `${unknownCurrencyDebts.length} debt(s) have no stored currency and are not planned${extraPayment ? '; the extra payment is not applied to them' : ''}.`
              : '',
            mainConversion.complete && mainConversion.totalCentavos !== null
              ? `Combined debt in main currency: ${mainConversion.toCurrency} ${fromCentavos(mainConversion.totalCentavos).toFixed(2)} at today's dated rates.`
              : `No combined main-currency debt: incomplete (${mainConversion.reason}).`,
            MIN_PAYMENT_ESTIMATE,
            APR_LIMITATION,
          ]
            .filter(Boolean)
            .join(' '),
    }
  },
}

// ---------------------------------------------------------------------------
// 39. get-debt-payoff-plan
// ---------------------------------------------------------------------------

export const debtTools: ToolDefinition[] = [getDebtPayoffPlan]
