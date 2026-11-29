import { describe, expect, it } from 'vitest'
import {
  reconcileSummaryComposition,
  selectSummaryVisual,
  type SummaryCompositionAccount,
  type SummaryVisualInput,
} from '@/components/dashboard/overview-summary-visual'

const checking: SummaryCompositionAccount = {
  id: 'checking',
  name: 'Checking',
  type: 'checking',
  currency: 'USD',
  convertedBalance: 80_000,
}
const idle: SummaryCompositionAccount = {
  id: 'idle',
  name: 'Idle',
  type: 'savings',
  currency: 'USD',
  convertedBalance: 0,
}
const card: SummaryCompositionAccount = {
  id: 'card',
  name: 'Card',
  type: 'credit_card',
  currency: 'MXN',
  convertedBalance: 25_000,
}

function visualInput(overrides: Partial<SummaryVisualInput> = {}): SummaryVisualInput {
  return {
    history: [],
    historyComplete: true,
    historyCurrency: 'USD',
    currentComplete: true,
    composition: reconcileSummaryComposition({
      currency: 'USD',
      totalAssets: 100_000,
      totalLiabilities: 25_000,
      totalInvestments: 20_000,
      netWorth: 75_000,
      accountAssets: [checking, idle],
      accountLiabilities: [card],
    }),
    ...overrides,
  }
}

describe('recorded snapshot validation', () => {
  it('keeps exactly two recorded points and does not add today', () => {
    const visual = selectSummaryVisual(
      visualInput({
        history: [
          { date: '2026-01-01', netWorth: 100_000 },
          { date: '2026-03-01', netWorth: 115_000 },
        ],
      })
    )
    expect(visual).toEqual({
      kind: 'line',
      currency: 'USD',
      points: [
        { date: '2026-01-01', netWorth: 100_000 },
        { date: '2026-03-01', netWorth: 115_000 },
      ],
    })
  })

  it('draws no line for one recorded snapshot', () => {
    expect(
      selectSummaryVisual(visualInput({ history: [{ date: '2026-01-01', netWorth: 100_000 }] }))
    ).toEqual({ kind: 'point', currency: 'USD', point: { date: '2026-01-01', netWorth: 100_000 } })
  })

  it('refuses incomplete, unordered, or non-integer history', () => {
    const points = [
      { date: '2026-01-01', netWorth: 12_345 },
      { date: '2026-02-01', netWorth: 67_890 },
    ]
    const unavailable = { kind: 'plain', reason: 'history-unavailable' }
    expect(selectSummaryVisual(visualInput({ history: points, historyComplete: false }))).toEqual(
      unavailable
    )
    expect(selectSummaryVisual(visualInput({ history: points, historyCurrency: null }))).toEqual(
      unavailable
    )
    expect(selectSummaryVisual(visualInput({ history: points, historyCurrency: '   ' }))).toEqual(
      unavailable
    )
    for (const history of [
      [points[1], points[0]],
      [{ date: '2026-01-01', netWorth: 12_345.5 }, points[1]],
      [{ date: 'today', netWorth: 12_345 }, points[1]],
    ]) {
      expect(selectSummaryVisual(visualInput({ history }))).toEqual(unavailable)
    }
  })
})

describe('reconcileSummaryComposition', () => {
  it('keeps holdings separate and omits zero account assets when sums match', () => {
    expect(
      reconcileSummaryComposition({
        currency: 'USD',
        totalAssets: 100_000,
        totalLiabilities: 25_000,
        totalInvestments: 20_000,
        netWorth: 75_000,
        accountAssets: [checking, idle],
        accountLiabilities: [card],
      })
    ).toEqual({
      currency: 'USD',
      segments: [
        { id: 'checking', name: 'Checking', amount: 80_000, kind: 'account' },
        { id: 'holdings', name: 'holdings', amount: 20_000, kind: 'holdings' },
      ],
      liabilities: 25_000,
      netWorth: 75_000,
      totalAssets: 100_000,
      assetGroups: {
        cashAndBank: {
          amount: 80_000,
          rows: [{ id: 'checking', name: 'Checking', amount: 80_000, kind: 'account' }],
        },
        investments: {
          amount: 20_000,
          rows: [{ id: 'holdings', name: 'holdings', amount: 20_000, kind: 'holdings' }],
        },
        cardCredit: { amount: 0, rows: [] },
        other: { amount: 0, rows: [] },
      },
      liabilityRows: [{ id: 'card', name: 'Card', amount: 25_000, kind: 'account' }],
    })
  })

  it('accepts holdings alone and a liability-only subtraction', () => {
    expect(
      reconcileSummaryComposition({
        currency: 'USD',
        totalAssets: 20_000,
        totalLiabilities: 0,
        totalInvestments: 20_000,
        netWorth: 20_000,
        accountAssets: [],
        accountLiabilities: [],
      })?.segments
    ).toEqual([{ id: 'holdings', name: 'holdings', amount: 20_000, kind: 'holdings' }])

    expect(
      reconcileSummaryComposition({
        currency: 'USD',
        totalAssets: 0,
        totalLiabilities: 25_000,
        totalInvestments: 0,
        netWorth: -25_000,
        accountAssets: [],
        accountLiabilities: [card],
      })
    ).toMatchObject({ segments: [], liabilities: 25_000, netWorth: -25_000 })
  })

  it('refuses a bar unless assets, holdings, liabilities, and net worth reconcile exactly', () => {
    const base = {
      currency: 'USD',
      totalAssets: 100_000,
      totalLiabilities: 25_000,
      totalInvestments: 20_000,
      netWorth: 75_000,
      accountAssets: [checking, idle],
      accountLiabilities: [card],
    }
    expect(reconcileSummaryComposition({ ...base, totalAssets: 100_001 })).toBeNull()
    expect(reconcileSummaryComposition({ ...base, totalInvestments: 20_001 })).toBeNull()
    expect(reconcileSummaryComposition({ ...base, totalLiabilities: 25_001 })).toBeNull()
    expect(reconcileSummaryComposition({ ...base, netWorth: 75_001 })).toBeNull()
    expect(
      reconcileSummaryComposition({
        ...base,
        accountAssets: [{ ...checking, convertedBalance: null }],
      })
    ).toBeNull()
    expect(
      reconcileSummaryComposition({
        ...base,
        accountLiabilities: [{ ...card, convertedBalance: 24_999 }],
      })
    ).toBeNull()
    expect(reconcileSummaryComposition({ ...base, currency: null })).toBeNull()
    expect(reconcileSummaryComposition({ ...base, totalInvestments: null })).toBeNull()
    expect(
      reconcileSummaryComposition({
        ...base,
        accountAssets: [checking, { ...idle, id: 'checking' }],
      })
    ).toBeNull()
    expect(
      reconcileSummaryComposition({
        ...base,
        accountAssets: [{ ...checking, convertedBalance: -1 }],
      })
    ).toBeNull()
  })
})

describe('selectSummaryVisual', () => {
  it('prefers a complete recorded line over composition', () => {
    const visual = selectSummaryVisual(
      visualInput({
        history: [
          { date: '2026-01-01', netWorth: 60_000 },
          { date: '2026-02-01', netWorth: 73_000 },
        ],
      })
    )
    expect(visual.kind).toBe('line')
    if (visual.kind === 'line') {
      expect(visual.points).toHaveLength(2)
      expect(visual.points.map((point) => point.date)).toEqual(['2026-01-01', '2026-02-01'])
    }
  })

  it('does not chart stale or incomplete history, even when points are present', () => {
    const history = [
      { date: '2026-01-01', netWorth: 12_345 },
      { date: '2026-02-01', netWorth: 67_890 },
    ]
    expect(
      selectSummaryVisual(visualInput({ history, historyComplete: false, currentComplete: false }))
    ).toEqual({ kind: 'plain', reason: 'history-unavailable' })
    expect(
      selectSummaryVisual(
        visualInput({
          history,
          historyCurrency: null,
          currentComplete: false,
        })
      )
    ).toEqual({ kind: 'plain', reason: 'history-unavailable' })
  })

  it('uses reconciled composition only when the settled range has no snapshots', () => {
    expect(selectSummaryVisual(visualInput({ history: [] })).kind).toBe('composition')
    expect(
      selectSummaryVisual(visualInput({ history: [{ date: '2026-01-01', netWorth: 1 }] }))
    ).toEqual({
      kind: 'point',
      point: { date: '2026-01-01', netWorth: 1 },
      currency: 'USD',
    })
  })

  it('does not borrow the current mix for a pending, incomplete, or invalid range', () => {
    const history = [
      { date: '2026-01-01', netWorth: 12_345 },
      { date: '2026-02-01', netWorth: 67_890 },
    ]
    expect(selectSummaryVisual(visualInput({ history, historyPending: true }))).toEqual({
      kind: 'plain',
      reason: 'history-loading',
    })
    expect(selectSummaryVisual(visualInput({ history, historyComplete: false })).kind).not.toBe(
      'composition'
    )
    expect(selectSummaryVisual(visualInput({ history, historyComplete: false }))).toEqual({
      kind: 'plain',
      reason: 'history-unavailable',
    })
    expect(
      selectSummaryVisual(
        visualInput({
          history: [{ date: 'not-a-date', netWorth: 1 }],
        })
      )
    ).toEqual({ kind: 'plain', reason: 'one-snapshot' })
  })

  it('states why a bar is withheld when reconciliation fails', () => {
    expect(selectSummaryVisual(visualInput({ composition: null }))).toEqual({
      kind: 'plain',
      reason: 'composition-unproven',
    })
    expect(
      selectSummaryVisual(
        visualInput({
          history: [{ date: '2026-01-01', netWorth: 1 }],
          composition: null,
        })
      )
    ).toEqual({
      kind: 'point',
      point: { date: '2026-01-01', netWorth: 1 },
      currency: 'USD',
    })
    expect(
      selectSummaryVisual(
        visualInput({
          history: [],
          composition: reconcileSummaryComposition({
            currency: 'USD',
            totalAssets: 0,
            totalLiabilities: 0,
            totalInvestments: 0,
            netWorth: 0,
            accountAssets: [],
            accountLiabilities: [],
          }),
        })
      )
    ).toEqual({ kind: 'plain', reason: 'current-only' })
  })
})
