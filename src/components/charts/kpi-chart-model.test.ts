import { describe, expect, it } from 'vitest'
import {
  buildKpiFigureView,
  buildKpiPlotModel,
  chooseKpiCurrency,
  kpiSeriesCurrencies,
  orderKpiAmounts,
  type KpiPlotModel,
  type KpiPlotted,
  type KpiSeries,
} from './kpi-chart-model'

const DAY = 86_400_000
const utc = (date: string) => Date.parse(`${date}T00:00:00Z`)

function series(overrides: Partial<KpiSeries> = {}): KpiSeries {
  return {
    shape: 'cumulative',
    unit: 'money',
    state: { status: 'ready' },
    window: { start: '2026-11-01', end: '2026-11-07' },
    byCurrency: [
      {
        currency: 'MXN',
        points: [
          { date: '2026-11-03', value: 10_000 },
          { date: '2026-11-05', value: 25_000 },
        ],
      },
      {
        currency: 'USD',
        points: [
          { date: '2026-11-02', value: 900_000_00 },
          { date: '2026-11-04', value: 1 },
        ],
      },
    ],
    caption: 'Cumulative spending',
    emptyText: 'No spending in this period',
    ...overrides,
  }
}

function plotted(model: KpiPlotModel): KpiPlotted {
  if (model.status !== 'series' && model.status !== 'single') {
    throw new Error(`expected a plot, got ${model.status}`)
  }
  return model
}

const options = { locale: 'en', maxDateTicks: 5 } as const

describe('KPI figures', () => {
  it('lists one line per currency, main currency first, and never sums them', () => {
    const view = buildKpiFigureView(
      {
        status: 'amounts',
        amounts: [
          { currency: 'USD', centavos: -6_197 },
          { currency: 'MXN', centavos: -2_140_895 },
        ],
      },
      { mainCurrency: 'MXN', locale: 'en', tone: 'plain' }
    )
    expect(view).toEqual({
      kind: 'figure',
      primary: { key: 'MXN', text: '−MX$21,408.95', unit: '' },
      others: [{ key: 'USD', text: '−$61.97', unit: '' }],
    })
    expect(JSON.stringify(view)).not.toMatch(/21,470|21,347/)
  })

  it('shows the currency once, adding the code only when the symbol does not identify it', () => {
    const context = { mainCurrency: 'USD', locale: 'es', tone: 'plain' } as const
    // Spanish writes the code after the figure: never "USD USD".
    expect(
      buildKpiFigureView(
        { status: 'amounts', amounts: [{ currency: 'USD', centavos: 251_793 }] },
        context
      )
    ).toEqual({
      kind: 'figure',
      primary: { key: 'USD', text: '2,517.93\u00a0USD', unit: '' },
      others: [],
    })
    // Two currencies drawn with the same symbol ("FCFA") are told apart by their codes.
    const shared = buildKpiFigureView(
      {
        status: 'amounts',
        amounts: [
          { currency: 'XAF', centavos: -100_000 },
          { currency: 'XOF', centavos: 250_000 },
        ],
      },
      { mainCurrency: 'XAF', locale: 'en', tone: 'plain' }
    )
    expect(shared.kind === 'figure' && [shared.primary.unit, shared.others[0].unit]).toEqual([
      'XAF',
      'XOF',
    ])
    // An asset code Intl cannot format leaves a bare number, so the code is the only mark.
    const asset = buildKpiFigureView(
      { status: 'amounts', amounts: [{ currency: 'USDT', centavos: 1_050 }] },
      { mainCurrency: 'USDT', locale: 'en', tone: 'plain' }
    )
    expect(asset.kind === 'figure' && asset.primary).toEqual({
      key: 'USDT',
      text: '10.50',
      unit: 'USDT',
    })
  })

  it('keeps reader order after the main currency and refuses repeated or broken amounts', () => {
    expect(
      orderKpiAmounts(
        [
          { currency: 'EUR', centavos: 1 },
          { currency: 'USD', centavos: 2 },
          { currency: 'MXN', centavos: 3 },
        ],
        'MXN'
      )?.map((amount) => amount.currency)
    ).toEqual(['MXN', 'EUR', 'USD'])
    expect(
      orderKpiAmounts(
        [
          { currency: 'MXN', centavos: 1 },
          { currency: 'MXN', centavos: 2 },
        ],
        'MXN'
      )
    ).toBeNull()
    for (const amounts of [
      [{ currency: 'MXN', centavos: 1.5 }],
      [{ currency: '', centavos: 1 }],
      [{ currency: 'MXN', centavos: Number.NaN }],
    ]) {
      expect(
        buildKpiFigureView(
          { status: 'amounts', amounts },
          { mainCurrency: 'MXN', locale: 'en', tone: 'plain' }
        )
      ).toEqual({ kind: 'unavailable', reason: null })
    }
  })

  it('never turns incomplete, unavailable or loading into 0', () => {
    const context = { mainCurrency: 'MXN', locale: 'en', tone: 'plain' } as const
    expect(
      buildKpiFigureView({ status: 'incomplete', reason: 'Missing FX for Nov 3' }, context)
    ).toEqual({ kind: 'incomplete', reason: 'Missing FX for Nov 3' })
    expect(buildKpiFigureView({ status: 'unavailable' }, context)).toEqual({
      kind: 'unavailable',
      reason: null,
    })
    expect(buildKpiFigureView({ status: 'loading' }, context)).toEqual({ kind: 'loading' })
    expect(buildKpiFigureView({ status: 'amounts', amounts: [] }, context)).toEqual({
      kind: 'none',
    })
    expect(buildKpiFigureView({ status: 'count', n: -1, text: 'transactions' }, context)).toEqual({
      kind: 'unavailable',
      reason: null,
    })
  })

  it('marks income with a plus and leaves expenses plain', () => {
    const amounts = [{ currency: 'MXN', centavos: 5_700_000 }]
    const income = buildKpiFigureView(
      { status: 'amounts', amounts },
      { mainCurrency: 'MXN', locale: 'en', tone: 'income' }
    )
    const plain = buildKpiFigureView(
      { status: 'amounts', amounts },
      { mainCurrency: 'MXN', locale: 'en', tone: 'plain' }
    )
    expect(income.kind === 'figure' && income.primary.text).toBe('+MX$57,000.00')
    expect(plain.kind === 'figure' && plain.primary.text).toBe('MX$57,000.00')
  })

  it('formats counts in the locale with their noun as the unit', () => {
    expect(
      buildKpiFigureView(
        { status: 'count', n: 1_204, text: 'movimientos' },
        { mainCurrency: null, locale: 'es', tone: 'plain' }
      )
    ).toEqual({
      kind: 'figure',
      primary: { key: 'count', text: '1,204', unit: 'movimientos' },
      others: [],
    })
  })
})

describe('KPI chart currency', () => {
  it('starts in the preferred currency, otherwise the first ISO code', () => {
    expect(chooseKpiCurrency(['USD', 'MXN'], 'MXN')).toBe('MXN')
    expect(chooseKpiCurrency(['btc', 'USD', 'MXN'], 'EUR')).toBe('USD')
    expect(chooseKpiCurrency(['USD', 'MXN'], null)).toBe('USD')
    expect(chooseKpiCurrency([], 'MXN')).toBeNull()
    expect(kpiSeriesCurrencies(series())).toEqual(['MXN', 'USD'])
    expect(kpiSeriesCurrencies(series({ unit: 'count' }))).toEqual([])
  })
})

describe('KPI plot model', () => {
  it('plots one currency and never reads the others', () => {
    const mxn = plotted(buildKpiPlotModel(series(), 'MXN', options))
    expect(mxn.currency).toBe('MXN')
    expect(mxn.rows.every((row) => row.value === null || row.value <= 35_000)).toBe(true)
    expect(mxn.yDomain[1]).toBeLessThan(100_000)
    expect(mxn.table.current.map((row) => row.value)).toEqual([10_000, 25_000])

    const usd = plotted(buildKpiPlotModel(series(), 'USD', options))
    expect(usd.table.current.map((row) => row.value)).toEqual([900_000_00, 1])
    expect(buildKpiPlotModel(series(), 'EUR', options)).toEqual({
      status: 'empty',
      text: 'No spending in this period',
    })
  })

  it('accumulates per-bucket values from 0 at the window start to the window end', () => {
    const model = plotted(buildKpiPlotModel(series(), 'MXN', options))
    expect(model.status).toBe('series')
    expect(model.rows.map((row) => [row.utcTimestamp, row.value])).toEqual([
      [utc('2026-11-01'), 0],
      [utc('2026-11-03'), 10_000],
      [utc('2026-11-05'), 35_000],
      [utc('2026-11-07'), 35_000],
    ])
    expect(model.xDomain).toEqual([utc('2026-11-01'), utc('2026-11-07')])
    expect(model.yDomain[0]).toBe(0)
    // Anchors are chart positions; the table lists only the reader's buckets.
    expect(model.table.current).toEqual([
      { date: '2026-11-03', value: 10_000, total: 10_000 },
      { date: '2026-11-05', value: 25_000, total: 35_000 },
    ])
    expect(model.dateTicks[0]).toBe(utc('2026-11-01'))
    expect(model.dateTicks[model.dateTicks.length - 1]).toBe(utc('2026-11-07'))
    expect(model.dateTickLabels[0]).toBe('Nov 1')
    expect(model.legend.current).toMatch(/^Nov 1\s–\s7$/)
  })

  it('keeps bars per bucket and pads the x domain by half a bucket', () => {
    const model = plotted(buildKpiPlotModel(series({ shape: 'bars' }), 'MXN', options))
    expect(model.rows.map((row) => row.value)).toEqual([10_000, 25_000])
    expect(model.xDomain).toEqual([utc('2026-11-01') - DAY / 2, utc('2026-11-07') + DAY / 2])
    expect(model.table.current.every((row) => row.total === null)).toBe(true)
  })

  it('plots balances as given, without a zero anchor', () => {
    const model = plotted(
      buildKpiPlotModel(
        series({
          shape: 'balance',
          window: undefined,
          byCurrency: [
            {
              currency: 'MXN',
              points: [
                { date: '2026-06-01', value: 15_400_000 },
                { date: '2026-11-01', value: 17_045_253 },
              ],
            },
          ],
        }),
        'MXN',
        options
      )
    )
    expect(model.rows.map((row) => row.value)).toEqual([15_400_000, 17_045_253])
    expect(model.yDomain[0]).toBeGreaterThan(0)
  })

  it('reads month buckets with month labels and rejects mid-month buckets', () => {
    const monthly = series({
      shape: 'bars',
      granularity: 'month',
      window: { start: '2025-12-01', end: '2026-03-15' },
      byCurrency: [
        {
          currency: 'MXN',
          points: [
            { date: '2025-12-01', value: 100 },
            { date: '2026-01-01', value: 200 },
            { date: '2026-03-01', value: 300 },
          ],
        },
      ],
    })
    const model = plotted(buildKpiPlotModel(monthly, 'MXN', options))
    expect(model.granularity).toBe('month')
    expect(model.dateTicks).toEqual([
      utc('2025-12-01'),
      utc('2026-01-01'),
      utc('2026-02-01'),
      utc('2026-03-01'),
    ])
    expect(model.dateTickLabels).toEqual(['Dec 2025', 'Jan 2026', 'Feb 2026', 'Mar 2026'])
    expect(model.formatDate(utc('2026-01-01'))).toBe('Jan 2026')

    const midMonth = {
      ...monthly,
      byCurrency: [{ currency: 'MXN', points: [{ date: '2026-01-15', value: 1 }] }],
    }
    expect(buildKpiPlotModel(midMonth, 'MXN', options)).toEqual({
      status: 'unavailable',
      reason: null,
    })
  })

  it('dates cumulative month totals at each month end and lists them on the same days', () => {
    const model = plotted(
      buildKpiPlotModel(
        series({
          granularity: 'month',
          window: { start: '2026-09-01', end: '2026-11-22' },
          byCurrency: [
            {
              currency: 'MXN',
              points: [
                { date: '2026-09-01', value: 50_000 },
                { date: '2026-10-01', value: 30_000 },
                { date: '2026-11-01', value: 20_000 },
              ],
              previous: {
                start: '2026-06-01',
                end: '2026-08-22',
                points: [
                  { date: '2026-06-01', value: 1_000 },
                  { date: '2026-07-01', value: 2_000 },
                  { date: '2026-08-01', value: 3_000 },
                ],
              },
            },
          ],
        }),
        'MXN',
        options
      )
    )
    // 0 on Sep 1, then each running total by its month's last covered day: never all on the 1st.
    expect(model.rows.map((row) => [row.utcTimestamp, row.value, row.previous])).toEqual([
      [utc('2026-09-01'), 0, 0],
      [utc('2026-09-30'), 50_000, 1_000],
      [utc('2026-10-31'), 80_000, 3_000],
      [utc('2026-11-22'), 100_000, 6_000],
    ])
    expect(model.xDomain).toEqual([utc('2026-09-01'), utc('2026-11-22')])
    expect(model.dateTicks).toEqual([utc('2026-09-01'), utc('2026-10-01'), utc('2026-11-01')])
    // The table lists the same dated totals the line draws.
    expect(model.table.current).toEqual([
      { date: '2026-09-30', value: 50_000, total: 50_000 },
      { date: '2026-10-31', value: 30_000, total: 80_000 },
      { date: '2026-11-22', value: 20_000, total: 100_000 },
    ])
    expect(model.table.previous.map((row) => row.date)).toEqual([
      '2026-06-30',
      '2026-07-31',
      '2026-08-22',
    ])
    expect(model.formatDate(utc('2026-09-30'))).toBe('Sep 30, 2026')
    expect(model.legend.previous).toMatch(/^Jun\s–\sAug 2026$/)
  })

  it('aligns the previous period to the window start and clips it to the same days', () => {
    const model = plotted(
      buildKpiPlotModel(
        series({
          byCurrency: [
            {
              currency: 'MXN',
              points: [
                { date: '2026-11-03', value: 10_000 },
                { date: '2026-11-05', value: 25_000 },
              ],
              previous: {
                start: '2026-10-01',
                end: '2026-10-31',
                points: [
                  { date: '2026-10-02', value: 5_000 },
                  { date: '2026-10-06', value: 7_000 },
                  { date: '2026-10-20', value: 99_999_999 },
                ],
              },
            },
          ],
        }),
        'MXN',
        options
      )
    )
    expect(model.hasPrevious).toBe(true)
    expect(
      model.rows
        .filter((row) => row.previous !== null)
        .map((row) => [row.utcTimestamp, row.previous])
    ).toEqual([
      [utc('2026-11-01'), 0],
      [utc('2026-11-02'), 5_000],
      [utc('2026-11-06'), 12_000],
      [utc('2026-11-07'), 12_000],
    ])
    // October 20 is beyond Nov 1–7 and never stretches the axis.
    expect(model.yDomain[1]).toBeLessThan(1_000_000)
    expect(model.table.previous.map((row) => row.date)).toEqual(['2026-10-02', '2026-10-06'])
    expect(model.legend.previous).toMatch(/^Oct 1\s–\s7$/)
  })

  it('ignores a previous period when there is no window to align it to', () => {
    const model = plotted(
      buildKpiPlotModel(
        series({
          window: undefined,
          byCurrency: [
            {
              currency: 'MXN',
              points: [
                { date: '2026-11-03', value: 1 },
                { date: '2026-11-04', value: 1 },
              ],
              previous: { start: '2026-10-01', end: '2026-10-31', points: [] },
            },
          ],
        }),
        'MXN',
        options
      )
    )
    expect(model.hasPrevious).toBe(false)
    expect(model.legend.previous).toBeNull()
  })

  it('draws the even-pace guide across its own extent and fits it in the axis', () => {
    const model = plotted(
      buildKpiPlotModel(
        series({
          window: { start: '2026-11-01', end: '2026-11-15' },
          byCurrency: [
            {
              currency: 'MXN',
              points: [
                { date: '2026-11-02', value: 50_000 },
                { date: '2026-11-10', value: 50_000 },
              ],
              guide: [
                { date: '2026-11-01', value: 0 },
                { date: '2026-11-30', value: 900_000 },
              ],
            },
          ],
        }),
        'MXN',
        options
      )
    )
    expect(model.hasGuide).toBe(true)
    expect(model.xDomain).toEqual([utc('2026-11-01'), utc('2026-11-30')])
    expect(model.yDomain[1]).toBeGreaterThanOrEqual(900_000)
    expect(model.rows.find((row) => row.utcTimestamp === utc('2026-11-30'))).toMatchObject({
      value: null,
      guide: 900_000,
    })
    // The spending line stops at the last covered day.
    const drawn = model.rows.filter((row) => row.value !== null)
    expect(drawn[drawn.length - 1]?.utcTimestamp).toBe(utc('2026-11-15'))
  })

  it('shows emptyText for no points and a dated dot for one point', () => {
    const empty = series({ byCurrency: [{ currency: 'MXN', points: [] }] })
    expect(buildKpiPlotModel(empty, 'MXN', options)).toEqual({
      status: 'empty',
      text: 'No spending in this period',
    })

    const single = plotted(
      buildKpiPlotModel(
        series({
          byCurrency: [{ currency: 'MXN', points: [{ date: '2026-11-03', value: 10_000 }] }],
        }),
        'MXN',
        options
      )
    )
    expect(single.status).toBe('single')
    expect(single.rows).toEqual([
      { utcTimestamp: utc('2026-11-03'), value: 10_000, previous: null, guide: null },
    ])
    expect(single.dateTicks).toEqual([utc('2026-11-03')])
    expect(single.dateTickLabels).toEqual(['Nov 3'])
    expect(single.xDomain[0]).toBeLessThan(single.xDomain[1])
    expect(single.yDomain).toEqual([0, 10_000])
  })

  it('reports series states without a plot, never as 0', () => {
    expect(
      buildKpiPlotModel(
        series({ state: { status: 'incomplete', reason: '2 rows lack a currency' } }),
        'MXN',
        options
      )
    ).toEqual({ status: 'incomplete', reason: '2 rows lack a currency' })
    expect(buildKpiPlotModel(series({ state: { status: 'loading' } }), 'MXN', options)).toEqual({
      status: 'loading',
    })
    expect(
      buildKpiPlotModel(series({ state: { status: 'unavailable', reason: ' ' } }), 'MXN', options)
    ).toEqual({ status: 'unavailable', reason: null })
  })

  it('treats malformed input as unavailable', () => {
    const cases: KpiSeries['byCurrency'][] = [
      [
        {
          currency: 'MXN',
          points: [
            { date: '2026-11-05', value: 1 },
            { date: '2026-11-03', value: 1 },
          ],
        },
      ],
      [{ currency: 'MXN', points: [{ date: '2026-12-01', value: 1 }] }],
      [{ currency: 'MXN', points: [{ date: '2026-02-30', value: 1 }] }],
      [{ currency: 'MXN', points: [{ date: '2026-11-03', value: 0.5 }] }],
      [
        { currency: 'MXN', points: [{ date: '2026-11-03', value: 1 }] },
        { currency: 'MXN', points: [{ date: '2026-11-04', value: 1 }] },
      ],
    ]
    for (const byCurrency of cases) {
      expect(buildKpiPlotModel(series({ byCurrency }), 'MXN', options)).toEqual({
        status: 'unavailable',
        reason: null,
      })
    }
  })

  it('plots counts on whole-number ticks without a currency', () => {
    const model = plotted(
      buildKpiPlotModel(
        series({
          shape: 'bars',
          unit: 'count',
          byCurrency: [
            {
              currency: null,
              points: [
                { date: '2026-11-01', value: 3 },
                { date: '2026-11-02', value: 23 },
              ],
            },
          ],
        }),
        null,
        options
      )
    )
    expect(model.currency).toBeNull()
    expect(model.yTicks).toEqual([0, 5, 10, 15, 20])
    expect(model.yTicks.every(Number.isInteger)).toBe(true)
    expect(model.formatExact(1_204)).toBe('1,204')
  })
})
