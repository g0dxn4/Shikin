import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import i18n from '@/i18n'
import { KpiChart, KpiDeltaChip, type KpiRange, type KpiTab } from './kpi-chart'
import type { KpiSeries } from './kpi-chart-model'

vi.mock('@/components/ui/safe-chart', () => ({
  SafeChart: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

const captured = vi.hoisted(() => ({
  series: [] as Record<string, unknown>[],
  x: null as null | Record<string, unknown>,
}))

vi.mock('recharts', () => {
  const series = (kind: string) => (props: Record<string, unknown>) => {
    captured.series.push({ kind, ...props })
    return <div data-testid={`${kind}-${String(props.dataKey)}`} />
  }
  return {
    ComposedChart: ({ children, data }: { children: React.ReactNode; data?: unknown[] }) => (
      <div data-testid="chart" data-count={data?.length ?? 0}>
        {children}
      </div>
    ),
    CartesianGrid: () => null,
    Tooltip: () => null,
    XAxis: (props: Record<string, unknown>) => {
      captured.x = props
      return null
    },
    YAxis: () => null,
    Area: series('area'),
    Line: series('line'),
    Bar: series('bar'),
  }
})

const NOV = { start: '2026-11-01', end: '2026-11-07' }

function spendingSeries(overrides: Partial<KpiSeries> = {}): KpiSeries {
  return {
    shape: 'cumulative',
    unit: 'money',
    state: { status: 'ready' },
    window: NOV,
    byCurrency: [
      {
        currency: 'USD',
        points: [
          { date: '2026-11-02', value: -6_197 },
          { date: '2026-11-04', value: -100 },
        ],
      },
      {
        currency: 'MXN',
        points: [
          { date: '2026-11-03', value: 1_000_000 },
          { date: '2026-11-05', value: 1_140_895 },
        ],
      },
    ],
    caption: 'Cumulative spending',
    emptyText: 'No spending in this period',
    ...overrides,
  }
}

function tabs(
  overrides: Partial<Record<'spending' | 'income' | 'matching', Partial<KpiTab>>> = {}
) {
  return [
    {
      id: 'spending',
      label: 'Spending',
      figure: {
        status: 'amounts',
        amounts: [
          { currency: 'USD', centavos: -6_197 },
          { currency: 'MXN', centavos: -2_140_895 },
        ],
      },
      detail: <KpiDeltaChip>6% less than Oct 1–29</KpiDeltaChip>,
      series: spendingSeries(),
      ...overrides.spending,
    },
    {
      id: 'income',
      label: 'Income',
      tone: 'income',
      figure: { status: 'amounts', amounts: [{ currency: 'MXN', centavos: 5_700_000 }] },
      series: spendingSeries({ caption: 'Cumulative income' }),
      ...overrides.income,
    },
    {
      id: 'matching',
      label: 'Matching',
      figure: { status: 'count', n: 74, text: 'transactions' },
      series: {
        shape: 'bars',
        unit: 'count',
        state: { status: 'ready' },
        window: NOV,
        byCurrency: [
          {
            currency: null,
            points: [
              { date: '2026-11-01', value: 3 },
              { date: '2026-11-02', value: 5 },
            ],
          },
        ],
        caption: 'Transactions per day',
        emptyText: 'No transactions',
      },
      ...overrides.matching,
    },
  ] satisfies KpiTab[]
}

function renderChart(props: Partial<React.ComponentProps<typeof KpiChart>> = {}) {
  return render(
    <KpiChart
      label="Totals for the filtered scope"
      preferredCurrency="MXN"
      tabs={tabs()}
      {...props}
    />
  )
}

beforeEach(async () => {
  captured.series = []
  captured.x = null
  await i18n.changeLanguage('en')
})

afterEach(async () => {
  await i18n.changeLanguage('en')
})

describe('KpiChart tabs', () => {
  it('renders a labelled region with equal tabs named by their label and described by their figure', () => {
    renderChart()
    const region = screen.getByRole('region', { name: 'Totals for the filtered scope' })
    const tablist = within(region).getByRole('tablist')
    expect(tablist.className).toContain('@xl:grid-cols-[repeat(var(--kpi-tabs),minmax(0,1fr))]')
    expect(tablist.style.getPropertyValue('--kpi-tabs')).toBe('3')

    const spending = screen.getByRole('tab', { name: 'Spending' })
    expect(spending).toHaveAttribute('aria-selected', 'true')
    // One currency mark per amount: the symbol names it, so no code is repeated.
    expect(spending).toHaveAccessibleDescription(/^−MX\$21,408\.95 −\$61\.97 .*6% less/)
    expect(screen.getByRole('tab', { name: 'Matching' })).toHaveAccessibleDescription(
      '74 transactions'
    )
    expect(screen.getByRole('tabpanel', { name: 'Spending' })).toBeInTheDocument()
  })

  it('moves selection and focus with arrows, Home and End, with one tab in the tab order', async () => {
    const user = userEvent.setup()
    renderChart()
    const [spending, income, matching] = screen.getAllByRole('tab')
    expect(spending).toHaveAttribute('tabindex', '0')
    expect(income).toHaveAttribute('tabindex', '-1')

    await user.click(spending)
    await user.keyboard('{ArrowRight}')
    expect(income).toHaveFocus()
    expect(income).toHaveAttribute('aria-selected', 'true')
    expect(income).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('tabpanel', { name: 'Income' })).toBeInTheDocument()

    await user.keyboard('{End}')
    expect(matching).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(spending).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(matching).toHaveFocus()
    await user.keyboard('{Home}')
    expect(spending).toHaveFocus()
    expect(spending).toHaveAttribute('aria-selected', 'true')
  })

  it('starts on initialTab', () => {
    renderChart({ initialTab: 'income' })
    expect(screen.getByRole('tab', { name: 'Income' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('KpiChart figures', () => {
  it('lists each currency on its own line, main currency first, never summed', () => {
    renderChart()
    const figure = screen.getByRole('tab', { name: 'Spending' })
    const text = figure.textContent ?? ''
    expect(text.indexOf('−MX$21,408.95')).toBeLessThan(text.indexOf('−$61.97'))
    expect(text).not.toMatch(/21,470|21,347/)
  })

  it('colours income green and leaves expenses plain', () => {
    renderChart()
    const income = within(screen.getByRole('tab', { name: 'Income' })).getByText('+MX$57,000.00')
    expect(income.className).toContain('text-income')
    const spending = within(screen.getByRole('tab', { name: 'Spending' })).getByText(
      '−MX$21,408.95'
    )
    expect(spending.className).toContain('text-foreground')
    expect(spending.className).not.toMatch(/destructive|expense/)
  })

  it('shows incomplete, unavailable, none and loading without ever showing 0', () => {
    renderChart({
      tabs: tabs({
        spending: { figure: { status: 'incomplete', reason: 'Missing FX for Nov 3' } },
        income: { figure: { status: 'unavailable', reason: 'Ledger could not be read' } },
        matching: { figure: { status: 'none' } },
      }),
    })
    expect(screen.getByRole('tab', { name: 'Spending' })).toHaveAccessibleDescription(
      /Incomplete.*Missing FX for Nov 3/
    )
    expect(screen.getByRole('tab', { name: 'Income' })).toHaveAccessibleDescription(
      /Unavailable.*Ledger could not be read/
    )
    expect(screen.getByRole('tab', { name: 'Matching' })).toHaveAccessibleDescription(
      'Nothing recorded'
    )
    for (const tab of screen.getAllByRole('tab')) expect(tab.textContent).not.toMatch(/\b0\b/)
  })

  it('shows a loading placeholder for a loading figure', () => {
    renderChart({ tabs: tabs({ spending: { figure: { status: 'loading' } } }) })
    expect(screen.getByRole('tab', { name: 'Spending' })).toHaveAccessibleDescription(/Loading/)
  })
})

describe('KpiChart plot', () => {
  it('plots the main currency first, names it in the caption and offers currency chips', async () => {
    const user = userEvent.setup()
    renderChart()
    expect(screen.getByRole('img', { name: 'Cumulative spending · MXN' })).toBeInTheDocument()
    const chips = screen.getByRole('group', { name: 'Chart currency' })
    expect(within(chips).getByRole('button', { name: 'MXN' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )

    await user.click(within(chips).getByRole('button', { name: 'USD' }))
    expect(screen.getByRole('img', { name: 'Cumulative spending · USD' })).toBeInTheDocument()
    expect(
      screen.getByRole('table', { name: /Cumulative spending · USD: exact values/ })
    ).toHaveTextContent('−$61.97 USD')
    expect(screen.queryByText(/1,000,000|10,000\.00 MXN/)).not.toBeInTheDocument()
  })

  it('hides currency chips when there is one currency and draws counts without a code', async () => {
    const user = userEvent.setup()
    renderChart()
    await user.click(screen.getByRole('tab', { name: 'Matching' }))
    expect(screen.queryByRole('group', { name: 'Chart currency' })).not.toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Transactions per day' })).toBeInTheDocument()
    expect(screen.getByTestId('bar-value')).toBeInTheDocument()
  })

  it('backs the plot with an exact data table and never animates', () => {
    renderChart()
    const plot = screen.getByRole('img', { name: 'Cumulative spending · MXN' })
    const table = screen.getByRole('table', { name: /exact values/ })
    expect(plot).toHaveAttribute('aria-describedby', table.id)
    const rows = within(table).getAllByRole('row')
    expect(rows.map((row) => row.textContent)).toEqual([
      'DateAmountRunning total',
      'Nov 3, 2026MX$10,000.00 MXNMX$10,000.00 MXN',
      'Nov 5, 2026MX$11,408.95 MXNMX$21,408.95 MXN',
    ])
    expect(captured.series.length).toBeGreaterThan(0)
    expect(captured.series.every((props) => props.isAnimationActive === false)).toBe(true)
    expect(captured.x?.ticks).toEqual(
      expect.arrayContaining([
        Date.parse('2026-11-01T00:00:00Z'),
        Date.parse('2026-11-07T00:00:00Z'),
      ])
    )
  })

  it('draws the previous period dashed and the even-pace guide, with legend and tables', () => {
    renderChart({
      tabs: tabs({
        spending: {
          series: spendingSeries({
            byCurrency: [
              {
                currency: 'MXN',
                points: [
                  { date: '2026-11-03', value: 10_000 },
                  { date: '2026-11-05', value: 5_000 },
                ],
                previous: {
                  start: '2026-10-01',
                  end: '2026-10-31',
                  points: [{ date: '2026-10-02', value: 7_000 }],
                },
                guide: [
                  { date: '2026-11-01', value: 0 },
                  { date: '2026-11-07', value: 70_000 },
                ],
              },
            ],
          }),
        },
      }),
    })
    const previous = captured.series.find((props) => props.dataKey === 'previous')
    const guide = captured.series.find((props) => props.dataKey === 'guide')
    expect(previous?.strokeDasharray).toBe('4 4')
    expect(previous?.stroke).toBe('var(--color-chart-previous)')
    expect(guide?.strokeDasharray).toBe('1 4')
    expect(screen.getByText('Even pace')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: /previous period, Oct 1\s–\s7/ })).toHaveTextContent(
      'Oct 2, 2026'
    )
    expect(screen.getByRole('table', { name: /even pace/ })).toHaveTextContent('MX$700.00 MXN')
  })

  it('shows emptyText instead of a flat line', () => {
    renderChart({
      tabs: tabs({
        spending: { series: spendingSeries({ byCurrency: [{ currency: 'MXN', points: [] }] }) },
      }),
    })
    expect(screen.getByText('No spending in this period')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chart')).not.toBeInTheDocument()
  })

  it('shows a message and no plot for an incomplete or unavailable series', () => {
    const { rerender } = renderChart({
      tabs: tabs({
        spending: {
          series: spendingSeries({
            state: { status: 'incomplete', reason: '2 rows lack a currency' },
          }),
        },
      }),
    })
    expect(screen.getByText('Some data is incomplete, so no chart is drawn.')).toBeInTheDocument()
    expect(screen.getByText('2 rows lack a currency')).toBeInTheDocument()
    expect(screen.queryByTestId('chart')).not.toBeInTheDocument()

    rerender(
      <KpiChart
        label="Totals"
        preferredCurrency="MXN"
        tabs={tabs({
          spending: { series: spendingSeries({ state: { status: 'unavailable' } }) },
        })}
      />
    )
    expect(screen.getByText('Chart unavailable')).toBeInTheDocument()
    expect(screen.queryByTestId('chart')).not.toBeInTheDocument()
  })

  it('draws one point as a dot with its date', () => {
    renderChart({
      tabs: tabs({
        spending: {
          series: spendingSeries({
            byCurrency: [{ currency: 'MXN', points: [{ date: '2026-11-03', value: 10_000 }] }],
          }),
        },
      }),
    })
    const dot = captured.series.find((props) => props.kind === 'line' && props.dataKey === 'value')
    expect(dot?.dot).toMatchObject({ r: 4 })
    expect(screen.getByText('Only Nov 3, 2026 has a value.')).toBeInTheDocument()
    expect(captured.x?.ticks).toEqual([Date.parse('2026-11-03T00:00:00Z')])
  })

  it('offers a range control below the plot', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    renderChart({
      range: {
        options: [
          { value: '3m', label: '3M' },
          { value: '6m', label: '6M' },
        ],
        value: '6m',
        onChange,
      },
    })
    const range = screen.getByRole('group', { name: 'Chart range' })
    expect(within(range).getByRole('button', { name: '6M' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await user.click(within(range).getByRole('button', { name: '3M' }))
    expect(onChange).toHaveBeenCalledWith('3m')
  })

  it('names compact range options for screen readers', () => {
    renderChart({
      range: {
        options: [
          { value: 'mtd', label: 'MTD', accessibleLabel: 'Month to date' },
          { value: '3m', label: '3M', accessibleLabel: '3 months' },
          { value: 'max', label: 'Max' },
        ],
        value: 'mtd',
        onChange: vi.fn(),
      },
    })
    const range = screen.getByRole('group', { name: 'Chart range' })
    expect(within(range).getByRole('button', { name: 'Month to date' })).toHaveTextContent('MTD')
    expect(within(range).getByRole('button', { name: '3 months' })).toHaveTextContent('3M')
    expect(within(range).getByRole('button', { name: 'Max' })).toBeInTheDocument()
  })

  it('shows a tab range only on its tab and lets it override the module range', async () => {
    const user = userEvent.setup()
    const tabRange = vi.fn<(value: '6m' | '1y') => void>()
    // A narrowly typed range is accepted as a tab range.
    const netWorthRange: KpiRange<'6m' | '1y'> = {
      label: 'Net worth range',
      options: [{ value: '6m', label: '6M', accessibleLabel: '6 months' }],
      value: '6m',
      onChange: tabRange,
    }
    const base = tabs()
    renderChart({
      tabs: [{ ...base[0], range: netWorthRange }, base[1], base[2]],
    })
    await user.click(
      within(screen.getByRole('group', { name: 'Net worth range' })).getByRole('button', {
        name: '6 months',
      })
    )
    expect(tabRange).toHaveBeenCalledWith('6m')

    await user.click(screen.getByRole('tab', { name: 'Income' }))
    expect(screen.queryByRole('group', { name: 'Net worth range' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Chart range' })).not.toBeInTheDocument()
  })

  it('falls back to the module range on tabs without their own', async () => {
    const user = userEvent.setup()
    const base = tabs()
    renderChart({
      tabs: [
        {
          ...base[0],
          range: { label: 'Own range', options: [], value: 'a', onChange: vi.fn() },
        },
        base[1],
        base[2],
      ],
      range: { options: [{ value: '3m', label: '3M' }], value: '3m', onChange: vi.fn() },
    })
    expect(screen.getByRole('group', { name: 'Own range' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Chart range' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Income' }))
    expect(screen.getByRole('group', { name: 'Chart range' })).toBeInTheDocument()
  })

  it('reports tab changes from clicks and keys, not from reselecting the current tab', async () => {
    const user = userEvent.setup()
    const onTabChange = vi.fn()
    renderChart({ onTabChange })
    await user.click(screen.getByRole('tab', { name: 'Spending' }))
    expect(onTabChange).not.toHaveBeenCalled()
    await user.click(screen.getByRole('tab', { name: 'Income' }))
    await user.keyboard('{End}')
    expect(onTabChange.mock.calls).toEqual([['income'], ['matching']])
  })
})

describe('KpiChart narrow layout', () => {
  it('stacks tabs as rows and keeps the plot behind "Show chart" below 36rem or 900px tall', async () => {
    const user = userEvent.setup()
    renderChart()
    const region = screen.getByRole('region', { name: 'Totals for the filtered scope' })
    expect(region.className).toContain('@container')
    expect(screen.getByRole('tablist').className).toMatch(/(^| )grid-cols-1( |$)/)

    const toggle = screen.getByRole('button', { name: 'Show chart' })
    // Wide and tall modules show the chart; narrow or short ones keep the toggle.
    expect(toggle.className).toContain('@xl:[@media(min-height:900px)]:hidden')
    expect(toggle.className).not.toMatch(/(^| )@xl:hidden( |$)/)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const body = document.getElementById(toggle.getAttribute('aria-controls') ?? '')
    expect(body?.className).toMatch(/(^| )hidden( |$)/)
    expect(body?.className).toContain('@xl:[@media(min-height:900px)]:block')
    expect(body?.className).not.toMatch(/(^| )@xl:block( |$)/)
    expect(body).toContainElement(screen.getByRole('img'))
    // The exact table stays outside the collapsed body for screen readers.
    expect(body).not.toContainElement(screen.getByRole('table', { name: /exact values/ }))

    await user.click(toggle)
    expect(screen.getByRole('button', { name: 'Hide chart' })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
    expect(body?.className).toMatch(/(^| )block( |$)/)
    // Once opened, the caption and currency switch show at every width and height.
    expect(screen.getByText('Cumulative spending · MXN').className).not.toMatch(/(^| )hidden( |$)/)
    expect(screen.getByRole('group', { name: 'Chart currency' }).className).not.toMatch(
      /(^| )hidden( |$)/
    )
  })
})

describe('KpiChart in Spanish', () => {
  it('uses Spanish labels and Mexican number formats with each code once', async () => {
    await i18n.changeLanguage('es')
    renderChart()
    expect(screen.getByRole('button', { name: 'Mostrar gráfico' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Moneda del gráfico' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Spending' })).toHaveAccessibleDescription(
      /^−21,408\.95\sMXN −61\.97\sUSD (?!USD)/
    )
  })

  it('formats in the trimmed resolved language, then the trimmed language', () => {
    i18n.resolvedLanguage = ' es-MX '
    i18n.language = 'en'
    const { unmount } = renderChart()
    expect(screen.getByRole('tab', { name: 'Spending' })).toHaveAccessibleDescription(
      /^−21,408\.95\sMXN −61\.97\sUSD /
    )
    unmount()

    i18n.resolvedLanguage = '  '
    i18n.language = ' es '
    renderChart()
    expect(screen.getByRole('tab', { name: 'Spending' })).toHaveAccessibleDescription(
      /^−21,408\.95\sMXN /
    )
  })

  it('falls back to English when both languages are blank', () => {
    i18n.resolvedLanguage = '  '
    i18n.language = ''
    renderChart()
    expect(screen.getByRole('tab', { name: 'Spending' })).toHaveAccessibleDescription(
      /^−MX\$21,408\.95 −\$61\.97 /
    )
  })
})
