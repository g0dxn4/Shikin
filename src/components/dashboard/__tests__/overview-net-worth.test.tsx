import { useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { OverviewNetWorth } from '@/components/dashboard/overview-net-worth'
import type { NetWorthPeriod } from '@/components/dashboard/overview-account-comparison-helpers'
import type { OverviewCashFlow } from '@/components/dashboard/overview-kpi'
import { buildRecordedBalanceModel } from '@/components/charts/recorded-balance-model'
import enDashboard from '@/i18n/locales/en/dashboard.json'
import esDashboard from '@/i18n/locales/es/dashboard.json'
import type { Account } from '@/types/database'

const chartLanguage = vi.hoisted(() => ({
  resolvedLanguage: undefined as string | undefined,
  language: undefined as string | undefined,
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options ? `${key} ${Object.values(options).join(' ')}` : key,
    i18n: chartLanguage,
  }),
}))

vi.mock('@/components/dashboard/use-overview-account-comparison', () => ({
  useOverviewAccountComparison: () => ({
    firstHistory: [
      { date: '2026-01-01', balance: 10_000 },
      { date: '2026-03-01', balance: 12_000 },
    ],
    secondHistory: [
      { date: '2026-02-01', balance: 20_000 },
      { date: '2026-03-01', balance: 22_000 },
    ],
    isLoading: false,
    error: null,
  }),
}))

vi.mock('@/components/ui/safe-chart', () => ({
  SafeChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

let chartPoints: Array<{ date: string; netWorth?: number }> = []

vi.mock('recharts', () => {
  function renderAxisTicks(
    tick:
      | {
          (tickProps: {
            x?: number
            y?: number
            index?: number
            visibleTicksCount?: number
            payload?: { value?: number }
          }): React.ReactNode
        }
      | { fill?: string; fontSize?: number }
      | undefined,
    ticks: readonly number[] | undefined
  ) {
    if (typeof tick !== 'function' || !Array.isArray(ticks)) return null
    return ticks.map((value, index) => (
      <span key={`${value}-${index}`}>
        {tick({
          x: index === 0 ? 0 : 40,
          y: 16,
          index,
          visibleTicksCount: ticks.length,
          payload: { value },
        })}
      </span>
    ))
  }
  return {
    AreaChart: ({
      data,
      children,
      accessibilityLayer,
    }: {
      data?: Array<{ date: string; utcTimestamp?: number; amountCentavos?: number }>
      children?: React.ReactNode
      accessibilityLayer?: boolean
    }) => {
      chartPoints = data ?? []
      return (
        <div
          data-testid="area-chart"
          data-points={data?.map((point) => point.date).join(',') ?? ''}
          data-count={String(data?.length ?? 0)}
          data-timestamps={data?.map((point) => point.utcTimestamp ?? '').join(',') ?? ''}
          data-cents={data?.map((point) => point.amountCentavos ?? '').join(',') ?? ''}
          data-accessibility={accessibilityLayer === false ? 'off' : 'on'}
        >
          {children}
        </div>
      )
    },
    Area: ({
      type,
      connectNulls,
      fill,
      fillOpacity,
      baseValue,
      strokeWidth,
      isAnimationActive,
      dot,
    }: {
      type?: string
      connectNulls?: boolean
      fill?: string
      fillOpacity?: number
      baseValue?: number
      strokeWidth?: number
      isAnimationActive?: boolean
      dot?: (props: {
        cx?: number
        cy?: number
        index?: number
        payload?: { date?: string; netWorth?: number; sourceIndex?: number; utcTimestamp?: number }
      }) => React.ReactNode
    }) => (
      <div
        data-testid="area"
        data-type={type ?? ''}
        data-connect-nulls={connectNulls === false ? 'false' : 'true'}
        data-fill={fill ?? ''}
        data-fill-opacity={fillOpacity ?? ''}
        data-base={baseValue ?? ''}
        data-stroke-width={strokeWidth ?? ''}
        data-animation={isAnimationActive === false ? 'off' : 'on'}
      >
        {typeof dot === 'function'
          ? chartPoints.map((point, index) => (
              <span key={`${point.date}-${index}`}>
                {dot({ cx: 8 + index, cy: 12, index, payload: point })}
              </span>
            ))
          : null}
      </div>
    ),
    LineChart: ({
      data,
      children,
      accessibilityLayer,
    }: {
      data?: Array<{
        date: string
        netWorth?: number
        utcTimestamp?: number
        amountCentavos?: number
      }>
      children?: React.ReactNode
      accessibilityLayer?: boolean
    }) => {
      chartPoints = data ?? []
      return (
        <div
          data-testid="line-chart"
          data-points={data?.map((point) => point.date).join(',') ?? ''}
          data-count={String(data?.length ?? 0)}
          data-timestamps={data?.map((point) => point.utcTimestamp ?? '').join(',') ?? ''}
          data-cents={data?.map((point) => point.amountCentavos ?? '').join(',') ?? ''}
          data-accessibility={accessibilityLayer === false ? 'off' : 'on'}
        >
          {children}
        </div>
      )
    },
    Line: ({
      type,
      connectNulls,
      isAnimationActive,
      strokeWidth,
      fill,
      dot,
    }: {
      type?: string
      connectNulls?: boolean
      isAnimationActive?: boolean
      strokeWidth?: number
      fill?: string
      dot?: (props: {
        cx?: number
        cy?: number
        index?: number
        payload?: {
          date?: string
          netWorth?: number
          sourceIndex?: number
          utcTimestamp?: number
          amountCentavos?: number
        }
      }) => React.ReactNode
    }) => (
      <div
        data-testid="line"
        data-type={type ?? ''}
        data-connect-nulls={connectNulls === false ? 'false' : 'true'}
        data-animation={isAnimationActive === false ? 'off' : 'on'}
        data-stroke-width={strokeWidth ?? ''}
        data-fill={fill ?? ''}
      >
        {typeof dot === 'function'
          ? chartPoints.map((point, index) => (
              <span key={`${point.date}-${index}`}>
                {dot({ cx: 8 + index, cy: 12, index, payload: point })}
              </span>
            ))
          : null}
      </div>
    ),
    CartesianGrid: ({ vertical }: { vertical?: boolean }) => (
      <div data-testid="cartesian-grid" data-vertical={vertical === false ? 'false' : 'true'} />
    ),
    XAxis: (props: {
      dataKey?: string | number
      hide?: boolean
      type?: string
      scale?: string
      domain?: readonly number[]
      ticks?: readonly number[]
      interval?: number | string
      height?: number
      tick?:
        | { fill?: string; fontSize?: number }
        | ((tickProps: {
            x?: number
            y?: number
            index?: number
            visibleTicksCount?: number
            payload?: { value?: number }
          }) => React.ReactNode)
    }) => (
      <div
        data-testid="x-axis"
        data-key={props.dataKey === undefined ? '' : String(props.dataKey)}
        data-hide={props.hide ? 'true' : 'false'}
        data-type={props.type ?? ''}
        data-scale={props.scale ?? ''}
        data-domain={Array.isArray(props.domain) ? props.domain.join('|') : ''}
        data-ticks={Array.isArray(props.ticks) ? props.ticks.join('|') : ''}
        data-interval={props.interval ?? ''}
        data-height={props.height ?? ''}
        data-tick-fill={
          props.tick && typeof props.tick === 'object' && 'fill' in props.tick
            ? String(props.tick.fill)
            : ''
        }
        data-tick-size={
          props.tick && typeof props.tick === 'object' && 'fontSize' in props.tick
            ? String(props.tick.fontSize)
            : ''
        }
      >
        {renderAxisTicks(props.tick, props.ticks)}
      </div>
    ),
    YAxis: (props: {
      hide?: boolean
      domain?: readonly number[]
      ticks?: readonly number[]
      width?: number
      allowDataOverflow?: boolean
      interval?: number | string
      tick?:
        | { fill?: string; fontSize?: number }
        | ((tickProps: { x?: number; y?: number; payload?: { value?: number } }) => React.ReactNode)
    }) => (
      <div
        data-testid="y-axis"
        data-hide={props.hide ? 'true' : 'false'}
        data-width={props.width ?? ''}
        data-overflow={props.allowDataOverflow ? 'true' : 'false'}
        data-domain={Array.isArray(props.domain) ? props.domain.join('|') : ''}
        data-ticks={Array.isArray(props.ticks) ? props.ticks.join('|') : ''}
        data-interval={props.interval ?? ''}
      >
        {renderAxisTicks(props.tick, props.ticks)}
      </div>
    ),
    Tooltip: (props: {
      labelFormatter?: (label: unknown) => unknown
      formatter?: (value: unknown) => unknown
      content?: (contentProps: {
        active?: boolean
        payload?: ReadonlyArray<{ payload?: unknown }>
      }) => React.ReactNode
    }) => {
      if (typeof props.content === 'function') {
        return (
          <div data-testid="tooltip-binding">
            {props.content({
              active: true,
              payload: [
                {
                  payload: {
                    date: '2026-06-15',
                    amountCentavos: 123_400,
                    utcTimestamp: Date.UTC(2026, 5, 15),
                    sourceIndex: 1,
                  },
                },
              ],
            })}
          </div>
        )
      }
      const label = props.labelFormatter?.('2026-06-15')
      const formatted = props.formatter?.(123_400)
      return (
        <div
          data-testid="tooltip-binding"
          data-sample-label={typeof label === 'string' ? label : ''}
          data-sample-amount={Array.isArray(formatted) ? String(formatted[0]) : ''}
        />
      )
    },
    Legend: () => null,
    // The KPI plot internals have their own tests; here only the chart's presence and rows matter.
    ComposedChart: ({ data }: { data?: unknown[] }) => (
      <div data-testid="kpi-composed-chart" data-count={String(data?.length ?? 0)} />
    ),
    Bar: () => null,
  }
})

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture ??= () => false
  HTMLElement.prototype.setPointerCapture ??= () => {}
  HTMLElement.prototype.releasePointerCapture ??= () => {}
  HTMLElement.prototype.scrollIntoView ??= () => {}
})

const accounts = [
  { id: 'nu', name: 'Nu Card', type: 'credit_card', currency: 'USD', balance: -5_000 },
  { id: 'bbva', name: 'BBVA', type: 'checking', currency: 'USD', balance: 80_000 },
  { id: 'savings', name: 'Savings', type: 'savings', currency: 'USD', balance: 40_000 },
] as Account[]

const cashFlow: OverviewCashFlow = {
  current: { currency: 'USD', income: 1_000, expenses: 400 },
  months: [
    { key: '2026-02', income: 0, expenses: 0, net: 0 },
    { key: '2026-03', income: 2_000, expenses: 500, net: 1_500 },
    { key: '2026-04', income: 1_000, expenses: 400, net: 600 },
  ],
  monthsComplete: true,
  today: '2026-04-18',
}

function renderOverview() {
  return render(
    <OverviewNetWorth
      currentComplete
      currentAmount={115_000}
      currentCurrency="USD"
      cashFlow={cashFlow}
      monthlySummaryLabel="April 2026 to date"
      currentAsOfLabel="Current value · April 18, 2026"
      historyAsOfLabel="History through March 1, 2026"
      history={[
        { date: '2026-01-01', netWorth: 100_000 },
        { date: '2026-03-01', netWorth: 115_000 },
      ]}
      historyComplete
      period="6m"
      onPeriodChange={() => {}}
      historyCurrency="USD"
      emptyHistoryMessage="No history"
      accounts={accounts}
      preferredCurrency="USD"
    />
  )
}

function kpiTab(name: string) {
  return within(screen.getByRole('tablist', { name: 'overview.kpi.label' })).getByRole('tab', {
    name,
  })
}

describe('OverviewNetWorth comparison controls', () => {
  it('keeps comparison accounts, range, and mode across Summary and History', async () => {
    const user = userEvent.setup()
    renderOverview()
    const views = within(screen.getByRole('tablist', { name: 'overview.viewsLabel' }))
    function comparisonControls() {
      const panel = screen.getByRole('tabpanel')
      expect(panel).toHaveAttribute('id', 'overview-comparison-panel')
      const controls = within(panel)
      return {
        period: within(controls.getByRole('group', { name: 'overview.comparison.period' })),
        display: within(controls.getByRole('group', { name: 'overview.comparison.display' })),
      }
    }

    await user.click(views.getByRole('tab', { name: 'overview.views.comparison' }))
    let comparison = comparisonControls()
    expect(screen.getByLabelText('overview.comparison.firstAccount')).toHaveTextContent('Nu Card')
    expect(screen.getByLabelText('overview.comparison.secondAccount')).toHaveTextContent('BBVA')

    await user.click(screen.getByLabelText('overview.comparison.secondAccount'))
    const listbox = await screen.findByRole('listbox')
    await user.click(await within(listbox).findByRole('option', { name: 'Savings' }))
    await user.click(comparison.period.getByRole('button', { name: 'overview.period.ytd' }))
    await user.click(comparison.display.getByRole('button', { name: 'overview.comparison.change' }))

    expect(screen.getByLabelText('overview.comparison.secondAccount')).toHaveTextContent('Savings')
    expect(comparison.period.getByRole('button', { name: 'overview.period.ytd' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(
      comparison.display.getByRole('button', { name: 'overview.comparison.change' })
    ).toHaveAttribute('aria-pressed', 'true')

    await user.click(views.getByRole('tab', { name: 'overview.views.summary' }))
    expect(
      screen.queryByRole('combobox', { name: 'overview.comparison.firstAccount' })
    ).not.toBeInTheDocument()
    expect(document.getElementById('overview-comparison-panel')).toHaveAttribute('inert')
    expect(document.getElementById('overview-comparison-panel')).toHaveAttribute('hidden')
    expect(document.getElementById('overview-history-panel')).toHaveAttribute('aria-hidden', 'true')
    expect(document.getElementById('overview-history-panel')).toHaveClass('hidden')
    expect(document.getElementById('overview-summary-panel')).not.toHaveAttribute('inert')
    expect(document.getElementById('overview-summary-panel')).not.toHaveAttribute('hidden')

    await user.click(views.getByRole('tab', { name: 'overview.views.history' }))
    expect(screen.getByText('overview.netWorthHistory')).toBeInTheDocument()
    expect(document.getElementById('overview-history-panel')).not.toHaveAttribute('inert')

    await user.click(views.getByRole('tab', { name: 'overview.views.comparison' }))
    comparison = comparisonControls()
    expect(screen.getByLabelText('overview.comparison.firstAccount')).toHaveTextContent('Nu Card')
    expect(screen.getByLabelText('overview.comparison.secondAccount')).toHaveTextContent('Savings')
    expect(comparison.period.getByRole('button', { name: 'overview.period.ytd' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(
      comparison.display.getByRole('button', { name: 'overview.comparison.change' })
    ).toHaveAttribute('aria-pressed', 'true')
    expect(comparison.period.getByRole('button', { name: 'overview.period.6m' })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    expect(
      comparison.display.getByRole('button', { name: 'overview.comparison.balance' })
    ).toHaveAttribute('aria-pressed', 'false')
    expect(document.getElementById('overview-comparison-panel')).not.toHaveAttribute('inert')
    await user.click(comparison.period.getByRole('button', { name: 'overview.period.1y' }))
    expect(comparison.period.getByRole('button', { name: 'overview.period.1y' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await user.click(views.getByRole('tab', { name: 'overview.views.history' }))
    expect(screen.getByRole('button', { name: 'overview.period.1y' })).toBeVisible()
  })
})

describe('OverviewNetWorth shared panel geometry and evidence', () => {
  it('keeps all three panels in the same grid cell without exposing inactive controls', async () => {
    const user = userEvent.setup()
    renderOverview()
    const panels = ['summary', 'history', 'comparison'].map(
      (name) => document.getElementById(`overview-${name}-panel`)!
    )
    expect(new Set(panels.map((panel) => panel.parentElement))).toHaveProperty('size', 1)
    expect(panels[0].parentElement).toHaveClass('grid')
    for (const panel of panels) expect(panel).toHaveClass('col-start-1', 'row-start-1')
    expect(screen.queryByRole('button', { name: 'overview.period.ytd' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'overview.views.history' }))
    expect(screen.getByRole('button', { name: 'overview.period.ytd' })).toBeInTheDocument()
    expect(panels[0]).toHaveAttribute('inert')
    expect(panels[0]).toHaveAttribute('hidden')
    expect(panels[0]).not.toHaveClass('invisible')
    expect(panels[2]).toHaveAttribute('inert')
    expect(panels[2]).toHaveClass('hidden')
  })

  it('replaces the metric grid with one KPI module: four tabs, figures, and no colour on spending', () => {
    renderOverview()
    const summary = document.getElementById('overview-summary-panel')!
    const kpi = within(summary).getByRole('region', { name: 'overview.kpi.label' })
    expect(kpi).toHaveAttribute('data-kpi-chart')
    expect(summary.querySelector('[aria-label="overview.views.summary"]')).toBeNull()
    const tabs = within(kpi).getAllByRole('tab')
    expect(tabs.map((tab) => tab.getAttribute('data-kpi-tab'))).toEqual([
      'netWorth',
      'income',
      'spent',
      'saved',
    ])
    expect(kpiTab('overview.netWorth')).toHaveAttribute('aria-selected', 'true')
    expect(kpiTab('overview.netWorth')).toHaveTextContent('$1,150.00')
    expect(kpiTab('overview.netWorth')).toHaveTextContent('Current value · April 18, 2026')
    expect(kpiTab('overview.netWorth')).toHaveTextContent('overview.kpi.changeSince +$150.00')
    expect(kpiTab('cards.income')).toHaveTextContent('$10.00')
    expect(kpiTab('cards.income')).toHaveTextContent('April 2026 to date')
    expect(kpiTab('cards.income').querySelector('.text-income')).toBeTruthy()
    expect(kpiTab('cards.spent')).toHaveTextContent('$4.00')
    expect(kpiTab('cards.spent').querySelector('.text-income, .text-destructive')).toBeNull()
    expect(kpiTab('cards.saved')).toHaveTextContent('$6.00')
    expect(kpiTab('cards.saved')).toHaveTextContent('overview.kpi.ofIncome 60%')
    expect(kpiTab('cards.saved').querySelector('.text-income, .text-destructive')).toBeNull()
    expect(screen.queryByText('overview.cashFlow')).not.toBeInTheDocument()
  })

  it('ranges recorded net worth only; cash-flow tabs show the trend months without a range', async () => {
    const user = userEvent.setup()
    const periods: NetWorthPeriod[] = []
    function Harness() {
      const [period, setPeriod] = useState<NetWorthPeriod>('6m')
      return (
        <OverviewNetWorth
          {...baseProps}
          history={[
            { date: '2026-01-01', netWorth: 100_000 },
            { date: '2026-03-01', netWorth: 115_000 },
          ]}
          period={period}
          onPeriodChange={(next) => {
            periods.push(next)
            setPeriod(next)
          }}
        />
      )
    }
    render(<Harness />)
    const kpi = screen.getByRole('region', { name: 'overview.kpi.label' })
    expect(kpi).toHaveAttribute('data-plot-status', 'series')
    expect(kpi.querySelector('[data-kpi-plot]')).toHaveAttribute('data-shape', 'balance')
    expect(kpi.querySelector('[data-kpi-plot]')).toHaveAccessibleName(
      'kpi.caption overview.summaryChartTitle USD'
    )

    const range = within(kpi).getByRole('group', { name: 'overview.summaryRange.label' })
    for (const item of ['month', '3m', '6m', '1y', 'all']) {
      const button = within(range).getByRole('button', {
        name: `overview.summaryRange.names.${item}`,
      })
      // Compact text on screen, the full range name for assistive technology.
      expect(button).toHaveTextContent(`overview.summaryRange.labels.${item}`)
    }
    expect(
      within(range).queryByRole('button', { name: 'overview.period.ytd' })
    ).not.toBeInTheDocument()
    await user.click(
      within(range).getByRole('button', { name: 'overview.summaryRange.names.month' })
    )
    expect(periods).toEqual(['month'])
    expect(
      within(range).getByRole('button', { name: 'overview.summaryRange.names.month' })
    ).toHaveAttribute('aria-pressed', 'true')

    await user.click(kpiTab('cards.spent'))
    expect(kpi).toHaveAttribute('data-selected-tab', 'spent')
    expect(kpi.querySelector('[data-kpi-plot]')).toHaveAttribute('data-shape', 'bars')
    expect(kpi.querySelector('[data-kpi-plot]')).toHaveAccessibleName(
      'kpi.caption overview.kpi.spentCaption · overview.kpi.lastTwelveMonths USD'
    )
    // Two months carry spending; the empty February draws no bar, whatever the snapshot range.
    expect(within(kpi).getByTestId('kpi-composed-chart')).toHaveAttribute('data-count', '2')
    expect(
      within(kpi).queryByRole('group', { name: 'overview.summaryRange.label' })
    ).not.toBeInTheDocument()
  })

  it('never shows zero for unavailable figures or an unproven trend', () => {
    render(
      <OverviewNetWorth
        {...baseProps}
        currentComplete={false}
        currentAmount={null}
        currentCurrency={null}
        unavailableMessage="Missing rate evidence"
        cashFlow={{ ...cashFlow, current: null, unavailableReason: 'Missing dated rates' }}
        history={[
          { date: '2026-01-01', netWorth: 12_345 },
          { date: '2026-02-01', netWorth: 67_890 },
        ]}
        historyComplete={false}
        historyCurrency={null}
      />
    )
    const kpi = screen.getByRole('region', { name: 'overview.kpi.label' })
    expect(kpiTab('overview.netWorth')).toHaveTextContent('Missing rate evidence')
    for (const name of ['cards.income', 'cards.spent', 'cards.saved']) {
      expect(kpiTab(name)).toHaveTextContent('Missing dated rates')
      expect(kpiTab(name)).not.toHaveTextContent('$0.00')
    }
    expect(kpi).not.toHaveTextContent('$0.00')
    expect(kpi).not.toHaveTextContent('$123.45')
    expect(kpi).not.toHaveTextContent('$678.90')
    expect(kpi).toHaveAttribute('data-plot-status', 'unavailable')

    cleanup()
    render(<OverviewNetWorth {...baseProps} cashFlow={{ ...cashFlow, monthsComplete: false }} />)
    expect(kpiTab('cards.income')).toHaveTextContent('$10.00')
    fireEvent.click(kpiTab('cards.income'))
    expect(screen.getByRole('region', { name: 'overview.kpi.label' })).toHaveAttribute(
      'data-plot-status',
      'incomplete'
    )
  })

  it('shows a loading net worth and recorded-history state without inventing a line', () => {
    render(
      <OverviewNetWorth
        {...baseProps}
        currentComplete={false}
        currentAmount={null}
        currentPending
        history={[]}
        historyComplete={false}
        historyPending
      />
    )
    const kpi = screen.getByRole('region', { name: 'overview.kpi.label' })
    expect(kpiTab('overview.netWorth')).toHaveTextContent('kpi.loading')
    expect(kpi).toHaveAttribute('data-plot-status', 'loading')
    expect(kpi.querySelector('[data-kpi-plot]')).toBeNull()
  })
})

const baseProps = {
  currentComplete: true,
  currentAmount: 75_000,
  currentCurrency: 'USD',
  cashFlow,
  monthlySummaryLabel: 'April 2026 to date',
  currentAsOfLabel: 'Current value · April 18, 2026',
  historyAsOfLabel: '',
  history: [] as Array<{ date: string; netWorth: number }>,
  historyComplete: true,
  period: '6m' as const,
  onPeriodChange: () => {},
  historyCurrency: 'USD',
  emptyHistoryMessage: 'No history',
  accounts,
  preferredCurrency: 'USD',
  totalAssets: 100_000,
  totalLiabilities: 25_000,
  totalInvestments: 20_000,
  accountAssets: [
    {
      id: 'checking',
      name: 'Checking',
      type: 'checking',
      currency: 'USD',
      convertedBalance: 80_000,
    },
    { id: 'idle', name: 'Idle', type: 'savings', currency: 'EUR', convertedBalance: 0 },
  ],
  accountLiabilities: [
    { id: 'card', name: 'Card', type: 'credit_card', currency: 'MXN', convertedBalance: 25_000 },
  ],
}

describe('Overview chart tick and locale contract', () => {
  const ticks = {
    2: '1767225600000|1767571200000',
    3: '1767225600000|1767398400000|1767571200000',
    5: '1767225600000|1767312000000|1767398400000|1767484800000|1767571200000',
  } as const
  const history = [
    { date: '2026-01-01', netWorth: 100_000 },
    { date: '2026-01-05', netWorth: 115_000 },
  ]

  it.each([
    [Number.NaN, 5],
    [Infinity, 5],
    [-Infinity, 5],
    [-1, 5],
    [-0, 5],
    [0, 5],
    [1, 2],
    [329.999, 2],
    [330, 3],
    [767.999, 3],
    [768, 5],
    [1600, 5],
  ] as const)('keeps history model/render ticks at width %s', (width, budget) => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    try {
      render(<OverviewNetWorth {...baseProps} history={history} />)
      const plot = screen.getByTestId('overview-history-plot')
      expect(plot).toHaveAttribute('data-tick-budget', String(budget))
      expect(plot).toHaveAttribute('data-max-date-ticks', String(budget))
      expect(plot.querySelector('[data-testid="x-axis"]')).toHaveAttribute(
        'data-ticks',
        ticks[budget]
      )
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    }
  })

  it.each([
    [undefined, undefined, 'Jan 1, 2026'],
    [undefined, '', 'Jan 1, 2026'],
    [undefined, '  ', 'Jan 1, 2026'],
    [undefined, ' es-MX ', '1 ene 2026'],
    ['', 'es', '1 ene 2026'],
    ['  ', 'es', '1 ene 2026'],
    [' es-MX ', 'en', '1 ene 2026'],
  ] as const)(
    'keeps history locale for resolved %s and language %s',
    (resolved, language, date) => {
      chartLanguage.resolvedLanguage = resolved
      chartLanguage.language = language
      try {
        render(<OverviewNetWorth {...baseProps} history={history} />)
        const table = document.getElementById('overview-history-recorded-snapshots')
        expect(table?.querySelector('time[datetime="2026-01-01"]')).toHaveTextContent(date)
        expect(
          screen.getByTestId('overview-history-plot').querySelector('[data-testid="x-axis"] text')
        ).toHaveAttribute('data-full', date)
      } finally {
        chartLanguage.resolvedLanguage = undefined
        chartLanguage.language = undefined
      }
    }
  )
})

describe('Overview view tabs and history shape', () => {
  it('draws history as a linear area on zero without a gradient', () => {
    render(
      <OverviewNetWorth
        {...baseProps}
        currentAmount={115_000}
        history={[
          { date: '2026-01-01', netWorth: 100_000 },
          { date: '2026-03-01', netWorth: 115_000 },
        ]}
      />
    )
    const historyArea = document
      .getElementById('overview-history-panel')
      ?.querySelector('[data-testid="area"]')
    expect(historyArea).toHaveAttribute('data-type', 'linear')
    expect(historyArea).toHaveAttribute('data-base', '0')
    expect(historyArea).toHaveAttribute('data-connect-nulls', 'false')
    expect(historyArea).toHaveAttribute('data-animation', 'off')
    expect(historyArea?.getAttribute('data-fill') ?? '').not.toContain('url(')
    expect(
      document.getElementById('overview-history-panel')?.querySelector('linearGradient')
    ).toBeNull()
    expect(document.getElementById('overview-summary-recorded-snapshots')).toBeNull()
  })

  it('states a flat recorded balance in History without a fake line', () => {
    render(
      <OverviewNetWorth
        {...baseProps}
        history={[
          { date: '2025-12-31', netWorth: 50_000 },
          { date: '2026-01-02', netWorth: 50_000 },
        ]}
      />
    )
    const historyPanel = document.getElementById('overview-history-panel')
    expect(historyPanel?.querySelector('[data-testid="y-axis"]')).toBeNull()
    expect(historyPanel?.querySelector('[data-testid="area-chart"]')).toBeNull()
    expect(historyPanel?.querySelector('[data-testid="overview-history-flat"]')).toHaveTextContent(
      'overview.summaryUnchanged'
    )
    expect(historyPanel?.querySelector('[data-testid="overview-history-plot"]')).toBeNull()
  })

  it('keeps all three overview tabs readable in a three-column wrap grid', () => {
    renderOverview()
    const tablist = screen.getByRole('tablist', { name: 'overview.viewsLabel' })
    expect(tablist).toHaveClass('grid', 'grid-cols-3', 'w-full')
    expect(tablist.className).not.toContain('overflow-x-auto')
    for (const name of [
      'overview.views.summary',
      'overview.views.history',
      'overview.views.comparison',
    ]) {
      const tab = screen.getByRole('tab', { name })
      expect(tab).toHaveClass('min-h-11', 'break-words', 'whitespace-normal', 'min-w-0')
      expect(tab).not.toHaveClass('truncate', 'shrink-0', 'overflow-hidden', 'whitespace-nowrap')
      expect(tab).toHaveTextContent(name)
    }
  })
  it('names the KPI range compactly in both languages', () => {
    expect(enDashboard.overview.summaryRange.label).toBe('Chart range')
    expect(esDashboard.overview.summaryRange.label).toBe('Rango del gráfico')
    expect(enDashboard.overview.summaryRange.labels.month).toBe('MTD')
    expect(enDashboard.overview.summaryRange.labels['1y']).toBe('1Y')
    expect(enDashboard.overview.summaryRange.labels.all).toBe('MAX')
    expect(enDashboard.overview.summaryRange.labels).not.toHaveProperty('1m')
    expect(esDashboard.overview.summaryRange.labels.month).toBe('MTD')
    expect(esDashboard.overview.summaryRange.names['1y']).toBe('1 año')
    expect(Object.keys(esDashboard.overview.kpi).sort()).toEqual(
      Object.keys(enDashboard.overview.kpi).sort()
    )
  })

  it('shares the KPI range with History and keeps Compare independent', async () => {
    const user = userEvent.setup()
    function Harness() {
      const [period, setPeriod] = useState<NetWorthPeriod>('6m')
      return (
        <OverviewNetWorth
          {...baseProps}
          history={[
            { date: '2026-01-01', netWorth: 100_000 },
            { date: '2026-03-01', netWorth: 115_000 },
          ]}
          period={period}
          onPeriodChange={setPeriod}
        />
      )
    }
    render(<Harness />)
    await user.click(screen.getByRole('tab', { name: 'overview.views.comparison' }))
    await user.click(screen.getByRole('button', { name: 'overview.period.ytd' }))
    await user.click(screen.getByRole('tab', { name: 'overview.views.summary' }))
    await user.click(screen.getByRole('button', { name: 'overview.summaryRange.names.all' }))
    expect(kpiTab('overview.netWorth')).toHaveTextContent('$750.00')
    await user.click(screen.getByRole('tab', { name: 'overview.views.comparison' }))
    expect(screen.getByRole('button', { name: 'overview.period.ytd' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await user.click(screen.getByRole('tab', { name: 'overview.views.history' }))
    expect(screen.getByRole('button', { name: 'overview.period.all' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it('keeps three overview tabs mounted and moves them from the keyboard', async () => {
    const user = userEvent.setup()
    renderOverview()
    const tabs = [
      screen.getByRole('tab', { name: 'overview.views.summary' }),
      screen.getByRole('tab', { name: 'overview.views.history' }),
      screen.getByRole('tab', { name: 'overview.views.comparison' }),
    ]
    expect(document.getElementById('overview-summary-panel')).toBeTruthy()
    expect(document.getElementById('overview-history-panel')).toBeTruthy()
    expect(document.getElementById('overview-comparison-panel')).toBeTruthy()
    tabs[0]!.focus()
    await user.keyboard('{ArrowRight}')
    expect(tabs[1]).toHaveFocus()
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true')
    expect(document.getElementById('overview-summary-panel')).toHaveAttribute('inert')
    expect(document.getElementById('overview-history-panel')).not.toHaveAttribute('inert')
    await user.keyboard('{ArrowRight}')
    expect(tabs[2]).toHaveFocus()
    expect(document.getElementById('overview-comparison-panel')).not.toHaveAttribute('hidden')
    await user.keyboard('{Home}')
    expect(tabs[0]).toHaveFocus()
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(document.getElementById('overview-history-panel')).toHaveAttribute('hidden')
    expect(document.getElementById('overview-comparison-panel')).toHaveAttribute('inert')
  })
})

describe('Overview history recorded chart', () => {
  const history = [
    { date: '2026-01-31', netWorth: 1_888_150 },
    { date: '2026-04-30', netWorth: 2_744_850 },
    { date: '2026-07-31', netWorth: 3_520_770 },
    { date: '2026-10-18', netWorth: -4_265_840 },
  ]

  function renderHistory(width: number) {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    render(
      <OverviewNetWorth
        {...baseProps}
        history={history}
        historyCurrency="USD"
        onPeriodChange={() => {}}
      />
    )
    return document.getElementById('overview-history-panel')!
  }

  it('plots original centavos on a UTC currency axis without a gradient or invented rows', () => {
    const originalWidth = window.innerWidth
    const panel = renderHistory(1280)
    const model = buildRecordedBalanceModel(
      history.map((point) => ({ date: point.date, amountCentavos: point.netWorth })),
      'USD',
      { includeZero: true, maxDateTicks: 5, locale: 'en' }
    )
    expect(model.status).toBe('series')
    if (model.status !== 'series') return
    const chart = panel.querySelector('[data-testid="area-chart"]')
    expect(chart).toHaveAttribute('data-points', history.map((point) => point.date).join(','))
    expect(chart).toHaveAttribute('data-count', String(history.length))
    expect(chart).toHaveAttribute('data-cents', history.map((point) => point.netWorth).join(','))
    expect(chart).toHaveAttribute(
      'data-timestamps',
      model.points.map((point) => point.utcTimestamp).join(',')
    )
    expect(chart).toHaveAttribute('data-accessibility', 'off')
    const axis = chart?.querySelector('[data-testid="x-axis"]')
    expect(axis).toHaveAttribute('data-key', 'utcTimestamp')
    expect(axis).toHaveAttribute('data-type', 'number')
    expect(axis).toHaveAttribute('data-scale', 'utc')
    expect(axis).toHaveAttribute('data-domain', model.xDomain.join('|'))
    expect(axis).toHaveAttribute('data-ticks', model.dateTicks.join('|'))
    expect(axis).toHaveAttribute('data-interval', '0')
    expect(model.dateTicks[0]).toBe(model.xDomain[0])
    expect(model.dateTicks[model.dateTicks.length - 1]).toBe(model.xDomain[1])
    expect(new Set(model.dateTicks).size).toBe(model.dateTicks.length)
    const anchors = [...(axis?.querySelectorAll('text') ?? [])].map((node) =>
      node.getAttribute('data-anchor')
    )
    expect(anchors[0]).toBe('start')
    expect(anchors[anchors.length - 1]).toBe('end')
    const tickText = axis?.querySelector('text')
    expect(tickText?.getAttribute('fill')).toBe('var(--color-foreground)')
    // Tick size comes from the shared axis token, never a hard-coded attribute.
    expect(tickText?.getAttribute('font-size') ?? tickText?.getAttribute('fontsize')).toBeNull()
    const yAxis = chart?.querySelector('[data-testid="y-axis"]')
    expect(Number(yAxis?.getAttribute('data-width'))).toBeGreaterThanOrEqual(64)
    expect(yAxis).toHaveAttribute('data-domain', model.yDomain.join('|'))
    expect(yAxis).toHaveAttribute('data-ticks', model.yTicks.join('|'))
    expect(Number(model.yDomain[0])).toBeLessThan(0)
    expect(Number(model.yDomain[1])).toBeGreaterThan(0)
    const moneyTitles = [...(yAxis?.querySelectorAll('text') ?? [])].map((node) =>
      node.getAttribute('data-full')
    )
    expect(moneyTitles.length).toBeGreaterThan(1)
    expect(new Set(moneyTitles).size).toBe(moneyTitles.length)
    expect(
      moneyTitles.some(
        (title) => title?.includes('-') || title?.includes('−') || title?.includes('(')
      )
    ).toBe(true)
    expect(panel.querySelector('[data-testid="overview-history-plot"]')).toHaveAttribute(
      'data-chart-box',
      '300'
    )
    expect(
      Number(panel.querySelector('[data-plot-inner]')?.getAttribute('data-plot-inner'))
    ).toBeGreaterThanOrEqual(220)
    expect(panel.querySelector('linearGradient')).toBeNull()
    expect(document.getElementById('overviewNetWorthFill')).toBeNull()
    expect(document.querySelectorAll('#overview-summary-recorded-snapshots')).toHaveLength(0)
    expect(document.querySelectorAll('#overview-history-recorded-snapshots')).toHaveLength(1)
    const table = document.getElementById('overview-history-recorded-snapshots')
    expect(table?.closest('[role="img"]')).toBeNull()
    expect(table?.closest('details')).toBeTruthy()
    expect(table?.querySelector('time[datetime="2026-01-31"]')).toHaveTextContent('2026')
    expect(table).toHaveTextContent('−$42,658.40')
    expect(table).toHaveTextContent('$18,881.50')
    const tooltip = chart?.querySelector('[data-testid="tooltip-binding"]')
    expect(tooltip).toHaveTextContent('Jun 15, 2026')
    expect(tooltip).toHaveTextContent('$1,234.00')
    expect(tooltip?.textContent).not.toMatch(/\$1\.2K|\$1K/i)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
  })

  it('anchors two date ticks at 320 and three at 375, with the range under the plot', async () => {
    const user = userEvent.setup()
    const originalWidth = window.innerWidth
    const periods: string[] = []
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 })
    const { unmount } = render(
      <OverviewNetWorth
        {...baseProps}
        history={history}
        historyCurrency="USD"
        onPeriodChange={(next) => periods.push(next)}
      />
    )
    const narrow = buildRecordedBalanceModel(
      history.map((point) => ({ date: point.date, amountCentavos: point.netWorth })),
      'USD',
      { includeZero: true, maxDateTicks: 2, locale: 'en' }
    )
    expect(narrow.status).toBe('series')
    if (narrow.status !== 'series') return
    const panel = document.getElementById('overview-history-panel')!
    expect(panel.querySelector('[data-testid="x-axis"]')).toHaveAttribute(
      'data-ticks',
      narrow.dateTicks.join('|')
    )
    expect(narrow.dateTicks).toHaveLength(2)
    expect(panel.querySelector('[data-testid="overview-history-plot"]')).toHaveAttribute(
      'data-tick-budget',
      '2'
    )
    unmount()

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    render(
      <OverviewNetWorth
        {...baseProps}
        history={history}
        historyCurrency="USD"
        onPeriodChange={(next) => periods.push(next)}
      />
    )
    const mid = buildRecordedBalanceModel(
      history.map((point) => ({ date: point.date, amountCentavos: point.netWorth })),
      'USD',
      { includeZero: true, maxDateTicks: 3, locale: 'en' }
    )
    expect(mid.status).toBe('series')
    if (mid.status !== 'series') return
    const phone = document.getElementById('overview-history-panel')!
    expect(phone.querySelector('[data-testid="x-axis"]')).toHaveAttribute(
      'data-ticks',
      mid.dateTicks.join('|')
    )
    expect(mid.dateTicks).toHaveLength(3)
    expect(new Set(mid.dateTicks).size).toBe(3)
    expect(phone.querySelector('[data-testid="overview-history-plot"]')).toHaveAttribute(
      'data-tick-budget',
      '3'
    )

    await user.click(screen.getByRole('tab', { name: 'overview.views.history' }))
    const plot = phone.querySelector('[data-testid="overview-history-plot"]')!
    const range = phone.querySelector('[data-testid="overview-history-range"]')!
    expect(plot.compareDocumentPosition(range) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(range).toHaveClass('native-segmented', 'flex-wrap', 'max-w-full')
    expect(range.parentElement).toHaveClass('justify-end')
    expect(range.className.split(/\s+/)).not.toContain('w-full')
    expect(range.className).not.toContain('overflow-x-auto')
    expect(range.className).not.toContain('bg-muted')
    for (const item of ['month', '3m', '6m', 'ytd', '1y', 'all']) {
      const button = screen.getByRole('button', { name: `overview.period.${item}` })
      expect(button).toHaveClass('min-h-11', 'min-w-11', 'sm:min-h-8', 'sm:min-w-8')
    }
    await user.click(screen.getByRole('button', { name: 'overview.period.ytd' }))
    expect(periods).toEqual(['ytd'])
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
  })

  it('does not reserve a plot for one snapshot or invalid dates', () => {
    const { rerender } = render(
      <OverviewNetWorth
        {...baseProps}
        history={[{ date: '2026-04-02', netWorth: 10_000 }]}
        historyCurrency="USD"
      />
    )
    const panel = document.getElementById('overview-history-panel')!
    expect(panel.querySelector('[data-testid="overview-history-plot"]')).toBeNull()
    expect(panel.querySelector('[data-testid="area-chart"]')).toBeNull()
    expect(panel.querySelector('[data-testid="overview-history-single"]')).toHaveTextContent(
      'overview.summaryOneSnapshot'
    )
    expect(panel.querySelector('[data-testid="overview-history-single"]')).toHaveTextContent(
      '$100.00'
    )
    expect(panel.querySelector('[class*="h-48"]')).toBeNull()

    rerender(
      <OverviewNetWorth
        {...baseProps}
        history={[{ date: 'not-a-date', netWorth: 75_000 }]}
        historyCurrency="USD"
      />
    )
    expect(panel.querySelector('[data-testid="area-chart"]')).toBeNull()
    expect(panel.querySelector('[data-testid="overview-history-invalid"]')).toBeTruthy()
    expect(panel.querySelector('time[datetime="not-a-date"]')).toHaveTextContent('not-a-date')
    expect(panel).toHaveTextContent('$750.00')
  })
})
