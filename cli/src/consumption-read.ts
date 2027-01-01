import {
  projectResolvedNetConsumption,
  selectReportRepayments,
  type ScopedReportDataset,
} from '@shikin/finance-core'
import { readDatedAmounts } from './dated-read.js'
import {
  consumptionCoverage,
  resolveNetConsumption,
  type ConsumptionAllocationSelection,
} from '@shikin/finance-core/corrections'
import { readConsumptionEvidence } from './transaction-corrections.js'
import { query, transaction } from './database.js'
import { loadActiveReportPaymentLinks } from './scoped-report-read.js'

/** Explicit coverage only; transaction dates cannot prove statement coverage. */
export function readNetConsumption(start: string, end: string) {
  return transaction(() => readNetConsumptionSnapshot(start, end))
}

function readNetConsumptionSnapshot(start: string, end: string) {
  const evidence = readConsumptionEvidence()
  const accounts = query<ScopedReportDataset['accounts'][number]>('SELECT * FROM accounts')
  const { repaymentIds, repayments } = selectReportRepayments(
    { ...evidence, accounts, activePaymentLinks: loadActiveReportPaymentLinks() },
    (row) => row.date !== undefined && row.date >= start && row.date <= end
  )
  const ambiguousRepaymentIds = repayments.flatMap(({ transactionId, status }) =>
    status === 'ambiguous' ? [transactionId] : []
  )
  const selectAllocation: ConsumptionAllocationSelection = ({ transaction }) =>
    !transaction || !repaymentIds.has(transaction.id)
  const selected = resolveNetConsumption(evidence, start, end, selectAllocation)
  const result = selected.native
  const coverage = query<ScopedReportDataset['coverage'][number]>('SELECT * FROM source_coverage')
  const { coverageComplete, uncoveredAccountIds } = consumptionCoverage(
    accounts
      .filter((account) => (account.account_mode ?? 'transactional') === 'transactional')
      .map((account) => account.id),
    coverage,
    start,
    end,
    evidence.transactions
  )
  const conversion = readDatedAmounts(
    selected.parents.map((row) => ({
      id: row.id,
      amountCentavos: row.amount,
      currency: row.currency!.trim().toUpperCase(),
      date: row.date!,
    }))
  )
  const hasAmbiguousRepayments = ambiguousRepaymentIds.length > 0
  const projection = projectResolvedNetConsumption(selected, {
    conversion: hasAmbiguousRepayments
      ? { ...conversion, complete: false, reason: conversion.reason ?? 'ambiguous_repayment' }
      : conversion,
    coverageComplete,
  })
  const { native: nativeProjection, ...datedProjection } = projection
  void nativeProjection
  const mainConversion = {
    ...datedProjection,
    conversion,
    uncoveredAccountIds,
  }
  const classifiedAndCovered = result.classificationComplete && coverageComplete
  const complete = classifiedAndCovered && !hasAmbiguousRepayments
  const message = complete
    ? 'Explicit net consumption, native currencies; no FX conversion.'
    : [
        'Known net consumption subtotals only.',
        classifiedAndCovered
          ? ''
          : 'Classification or independently verified source coverage is incomplete.',
        hasAmbiguousRepayments
          ? `Ambiguous card repayments: ${ambiguousRepaymentIds.sort().join(', ')}.`
          : '',
      ]
        .filter(Boolean)
        .join(' ')
  return {
    success: true,
    mainConversion,
    ...result,
    complete,
    coverageComplete,
    uncoveredAccountIds,
    period: { start, end },
    currencyScope: 'all' as const,
    message,
  }
}
