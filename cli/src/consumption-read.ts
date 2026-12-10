import {
  projectDatedNetConsumption,
  selectReportRepayments,
  type ScopedReportDataset,
} from '@shikin/finance-core'
import { readDatedAmounts } from './dated-read.js'
import {
  consumptionCoverage,
  netConsumption,
  validateConsumptionClassification,
  owningAllocation,
  type ConsumptionAllocationSelection,
} from '@shikin/finance-core/corrections'
import { readConsumptionEvidence } from './transaction-corrections.js'
import { query } from './database.js'
import { loadActiveReportPaymentLinks } from './scoped-report-read.js'

/** Explicit coverage only; transaction dates cannot prove statement coverage. */
export function readNetConsumption(start: string, end: string) {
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
  const result = netConsumption(evidence, start, end, selectAllocation)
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
  // Reuse the core's explicit classification/reference validation, never infer roles.
  const parentIds = new Set<string>()
  for (const item of evidence.classifications) {
    if (repaymentIds.has(item.transaction_id)) continue
    try {
      validateConsumptionClassification(item, evidence)
      const owner = owningAllocation(item, evidence)
      if (
        owner.row.date &&
        owner.row.date >= start &&
        owner.row.date <= end &&
        !result.unresolvedIds.includes(item.split_id ?? item.transaction_id)
      )
        parentIds.add(item.transaction_id)
    } catch {
      // Invalid evidence is already included in native classification completeness.
    }
  }
  const parents = evidence.transactions.filter((row) => parentIds.has(row.id))
  const conversion = readDatedAmounts(
    parents.map((row) => ({
      id: row.id,
      amountCentavos: row.amount,
      currency: row.currency!.trim().toUpperCase(),
      date: row.date!,
    }))
  )
  const hasAmbiguousRepayments = ambiguousRepaymentIds.length > 0
  const projection = projectDatedNetConsumption({
    evidence,
    start,
    end,
    conversion: hasAmbiguousRepayments
      ? { ...conversion, complete: false, reason: conversion.reason ?? 'ambiguous_repayment' }
      : conversion,
    coverageComplete,
    selectAllocation,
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
