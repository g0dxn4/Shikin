// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tools } from './tools.js'

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }))

vi.mock('./database.js', () => ({
  query: mockQuery,
  execute: vi.fn(),
  transaction: vi.fn((fn: () => unknown) => fn()),
  close: vi.fn(),
}))

const getCreditCardStatus = tools.find((tool) => tool.name === 'get-credit-card-status')!

type CardFixture = {
  id: string
  name: string
  currency: string
  balance: number
  closingDay?: number | null
}

type StatementFixture = {
  statement_balance: number
  minimum_payment: number
  paid_amount: number
  currency?: string
  statement_end_date?: string
  due_date?: string
}

function card({ id, name, currency, balance, closingDay = 15 }: CardFixture) {
  return {
    id,
    name,
    type: 'credit_card',
    currency,
    balance,
    credit_limit: 100000,
    statement_closing_day: closingDay,
    payment_due_day: 25,
    is_archived: 0,
  }
}

function seed(
  cards: CardFixture[],
  statements: Record<string, StatementFixture>,
  mainCurrency: string | null = null
) {
  mockQuery.mockReset()
  mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
    if (sql.includes("key = 'main_currency'")) return mainCurrency ? [{ value: mainCurrency }] : []
    if (sql.includes("FROM accounts WHERE type = 'credit_card'")) return cards.map(card)
    if (sql.includes('FROM credit_card_statements s')) {
      const accountId = params?.[0] as string
      const statement = statements[accountId]
      if (!statement) return []
      return [
        {
          id: `stmt-${accountId}`,
          account_id: accountId,
          statement_start_date: '2026-04-16',
          statement_end_date: '2026-05-15',
          due_date: '2099-01-25',
          unattributed_paid_amount: statement.paid_amount,
          currency: cards.find((fixture) => fixture.id === accountId)!.currency,
          status: 'open',
          source: null,
          note: null,
          ...statement,
        },
      ]
    }
    if (sql.includes('COALESCE(SUM(t.amount), 0)')) return [{ total: 0 }]
    return []
  })
}

const run = async () => getCreditCardStatus.execute(getCreditCardStatus.schema.parse({}))

/** Local noon, so the same calendar day holds in every time zone the suite runs under. */
const setToday = (year: number, month: number, day: number) =>
  vi.setSystemTime(new Date(year, month - 1, day, 12))

describe('get-credit-card-status amounts due', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    setToday(2026, 5, 20)
    mockQuery.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reports a card without a statement as unknown, never as a 0.00 due', async () => {
    seed([{ id: 'cc-1', name: 'Gold', currency: 'MXN', balance: -20000 }], {}, 'MXN')

    const result = await run()

    expect(result.cards[0]).toMatchObject({
      currentBalance: 200,
      dueKnown: false,
      dueNote: 'Statement missing; amount due unknown.',
      amountToPay: null,
      minimumPaymentDue: null,
      latestStatement: null,
    })
    expect(result.summary).toMatchObject({
      totalAmountToPay: null,
      totalMinimumDue: null,
      dueComplete: false,
      cardsWithUnknownDue: [{ id: 'cc-1', name: 'Gold', reason: 'statement_missing' }],
      totalsByCurrency: [
        expect.objectContaining({
          currency: 'MXN',
          totalAmountToPay: null,
          totalMinimumDue: null,
          dueComplete: false,
        }),
      ],
    })
    expect(result.mainConversion.amountToPay).toMatchObject({
      complete: false,
      reason: 'statement_missing',
      totalCentavos: null,
      unresolvedIds: ['cc-1'],
    })
    expect(result.mainConversion.minimumDue).toMatchObject({ complete: false, totalCentavos: null })
    expect(result.message).toContain('Statements due: unknown.')
    expect(result.message).toContain('Amount due unknown for: Gold (statement missing).')
    expect(result.message).not.toContain('MXN 0.00')
  })

  it('totals a known statement due and keeps it complete', async () => {
    seed(
      [{ id: 'cc-1', name: 'Gold', currency: 'MXN', balance: -20000 }],
      { 'cc-1': { statement_balance: 12345, minimum_payment: 2500, paid_amount: 500 } },
      'MXN'
    )

    const result = await run()

    expect(result.cards[0]).toMatchObject({ dueKnown: true, dueNote: null, amountToPay: 118.45 })
    expect(result.summary).toMatchObject({
      totalAmountToPay: 118.45,
      totalMinimumDue: 20,
      dueComplete: true,
      cardsWithUnknownDue: [],
    })
    expect(result.mainConversion.amountToPay).toMatchObject({
      complete: true,
      totalCentavos: 11845,
    })
    expect(result.message).toContain('Statements due: MXN 118.45 total, MXN 20.00 minimum.')
  })

  it('shows an overpaid card with no statement as a credit, never as debt or a payment due', async () => {
    seed([{ id: 'cc-1', name: 'Gold', currency: 'USD', balance: 5000 }], {})

    const result = await run()

    expect(result.cards[0]).toMatchObject({
      currentBalance: 0,
      creditBalance: 50,
      utilizationPercent: 0,
      dueKnown: false,
      amountToPay: null,
    })
    expect(result.summary).toMatchObject({
      totalBalance: 0,
      totalCreditBalance: 50,
      totalAmountToPay: null,
      dueComplete: false,
    })
    expect(result.mainConversion.balance).toMatchObject({ unresolvedIds: ['cc-1'] })
    expect(result.message).toContain('Gold has a credit balance of USD 50.00')
    expect(result.message).toContain('Total balance: USD 0.00')
    expect(result.message).toContain('Statements due: unknown.')
  })

  it('keeps dues per currency and flags only the currency whose card has no statement', async () => {
    seed(
      [
        { id: 'cc-mxn', name: 'Peso Card', currency: 'MXN', balance: -20000 },
        { id: 'cc-usd', name: 'Dollar Card', currency: 'USD', balance: -10000 },
      ],
      { 'cc-mxn': { statement_balance: 20000, minimum_payment: 3000, paid_amount: 1000 } },
      'MXN'
    )

    const result = await run()

    expect(result.summary).toMatchObject({
      currency: null,
      mixedCurrency: true,
      totalAmountToPay: null,
      totalMinimumDue: null,
      dueComplete: false,
      cardsWithUnknownDue: [{ id: 'cc-usd', name: 'Dollar Card', reason: 'statement_missing' }],
      totalsByCurrency: [
        expect.objectContaining({
          currency: 'MXN',
          totalAmountToPay: 190,
          totalMinimumDue: 20,
          dueComplete: true,
          cardsWithUnknownDue: [],
        }),
        expect.objectContaining({
          currency: 'USD',
          totalAmountToPay: null,
          totalMinimumDue: null,
          dueComplete: false,
          cardsWithUnknownDue: [{ id: 'cc-usd', name: 'Dollar Card', reason: 'statement_missing' }],
        }),
      ],
    })
    expect(result.mainConversion.amountToPay).toMatchObject({
      complete: false,
      totalCentavos: null,
      unresolvedIds: expect.arrayContaining(['cc-usd']),
    })
    expect(result.message).toContain(
      'MXN: balance 200.00. Statements due: 190.00 total, 20.00 minimum.'
    )
    expect(result.message).toContain(
      'USD: balance 100.00. Statements due: unknown. Amount due unknown for: Dollar Card (statement missing).'
    )
  })

  it('labels a currency total as known-only when another card of that currency has no statement', async () => {
    seed(
      [
        { id: 'cc-a', name: 'Card A', currency: 'MXN', balance: -20000 },
        { id: 'cc-b', name: 'Card B', currency: 'MXN', balance: -5000 },
      ],
      { 'cc-a': { statement_balance: 20000, minimum_payment: 3000, paid_amount: 0 } },
      'MXN'
    )

    const result = await run()

    expect(result.summary).toMatchObject({
      currency: 'MXN',
      totalAmountToPay: 200,
      totalMinimumDue: 30,
      dueComplete: false,
      cardsWithUnknownDue: [{ id: 'cc-b', name: 'Card B', reason: 'statement_missing' }],
    })
    expect(result.mainConversion.amountToPay).toMatchObject({
      complete: false,
      reason: 'statement_missing',
      totalCentavos: null,
    })
    expect(result.message).toContain(
      'Statements due (known only; incomplete): MXN 200.00 total, MXN 30.00 minimum. Amount due unknown for: Card B (statement missing).'
    )
  })
})

describe('get-credit-card-status with an outdated or mismatched statement', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    mockQuery.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const paid = (overrides: Partial<StatementFixture> = {}): StatementFixture => ({
    statement_balance: 100000,
    minimum_payment: 5000,
    paid_amount: 100000,
    ...overrides,
  })

  it('treats a paid statement older than the last closing date as unknown, not a 0.00 due', async () => {
    setToday(2026, 12, 9)
    seed(
      [{ id: 'cc-1', name: 'Gold', currency: 'MXN', balance: -3931319, closingDay: 10 }],
      { 'cc-1': paid({ statement_end_date: '2026-10-10', due_date: '2026-10-25' }) },
      'MXN'
    )

    const result = await run()

    expect(result.cards[0]).toMatchObject({
      currentBalance: 39313.19,
      dueKnown: false,
      dueNote: expect.stringContaining('older than the last closing date'),
      amountToPay: null,
      minimumPaymentDue: null,
      nextPaymentDueDate: '2026-12-25',
      statementDueDate: '2026-10-25',
    })
    expect(result.summary).toMatchObject({
      totalAmountToPay: null,
      totalMinimumDue: null,
      dueComplete: false,
      cardsWithUnknownDue: [{ id: 'cc-1', name: 'Gold', reason: 'statement_outdated' }],
    })
    expect(result.mainConversion.amountToPay).toMatchObject({
      complete: false,
      totalCentavos: null,
      unresolvedIds: ['cc-1'],
    })
    expect(result.message).toContain('Statements due: unknown.')
    expect(result.message).toContain('Gold (latest statement is outdated)')
    expect(result.message).not.toContain('MXN 0.00')
  })

  it('keeps a statement that closed on the last closing date as a known due', async () => {
    setToday(2026, 12, 9)
    seed(
      [{ id: 'cc-1', name: 'Gold', currency: 'MXN', balance: -3931319, closingDay: 10 }],
      { 'cc-1': paid({ statement_end_date: '2026-11-10', due_date: '2026-11-25' }) },
      'MXN'
    )

    const result = await run()

    expect(result.cards[0]).toMatchObject({
      dueKnown: true,
      amountToPay: 0,
      nextPaymentDueDate: '2026-12-25',
    })
    expect(result.summary).toMatchObject({ dueComplete: true, totalAmountToPay: 0 })
  })

  it('without a closing day, treats a paid and past-due statement as unknown while the card owes', async () => {
    setToday(2026, 12, 9)
    seed(
      [{ id: 'cc-1', name: 'Gold', currency: 'MXN', balance: -3931319, closingDay: null }],
      { 'cc-1': paid({ statement_end_date: '2026-10-10', due_date: '2026-10-25' }) },
      'MXN'
    )

    const result = await run()

    expect(result.cards[0]).toMatchObject({
      dueKnown: false,
      amountToPay: null,
      nextPaymentDueDate: '2026-12-25',
    })
    expect(result.summary).toMatchObject({
      dueComplete: false,
      cardsWithUnknownDue: [{ id: 'cc-1', name: 'Gold', reason: 'statement_outdated' }],
    })
  })

  it('without a closing day, keeps a paid past-due statement known when the card owes nothing', async () => {
    setToday(2026, 12, 9)
    seed(
      [{ id: 'cc-1', name: 'Gold', currency: 'MXN', balance: 0, closingDay: null }],
      { 'cc-1': paid({ statement_end_date: '2026-10-10', due_date: '2026-10-25' }) },
      'MXN'
    )

    const result = await run()

    expect(result.cards[0]).toMatchObject({
      dueKnown: true,
      amountToPay: 0,
      nextPaymentDueDate: '2026-12-25',
    })
  })

  it('without a closing day, keeps an unpaid past-due statement as an overdue known due', async () => {
    setToday(2026, 12, 9)
    seed(
      [{ id: 'cc-1', name: 'Gold', currency: 'MXN', balance: -100000, closingDay: null }],
      {
        'cc-1': paid({ paid_amount: 0, statement_end_date: '2026-11-10', due_date: '2026-11-25' }),
      },
      'MXN'
    )

    const result = await run()

    expect(result.cards[0]).toMatchObject({
      dueKnown: true,
      amountToPay: 1000,
      paymentStatus: 'overdue',
      nextPaymentDueDate: '2026-11-25',
    })
    expect(result.summary).toMatchObject({ dueComplete: true, totalAmountToPay: 1000 })
  })

  it.each([
    ['the day after a short month closed', [2026, 3, 1], '2026-02-28', null],
    [
      'the day after a short month, one day early',
      [2026, 3, 1],
      '2026-02-27',
      'statement_outdated',
    ],
    ['on the closing day of a long month', [2026, 3, 31], '2026-03-31', null],
    ['the day before a long month closing', [2026, 3, 30], '2026-02-28', null],
    ['a long month that missed its closing', [2026, 3, 31], '2026-02-28', 'statement_outdated'],
  ] as const)(
    'clamps closing day 31 to the month length: %s',
    async (_name, [year, month, day], statementEnd, reason) => {
      setToday(year, month, day)
      seed(
        [{ id: 'cc-1', name: 'Gold', currency: 'MXN', balance: -100000, closingDay: 31 }],
        {
          'cc-1': paid({
            paid_amount: 0,
            statement_end_date: statementEnd,
            due_date: '2099-01-25',
          }),
        },
        'MXN'
      )

      const result = await run()

      expect(result.cards[0]).toMatchObject({ dueKnown: reason === null })
      expect(result.summary.cardsWithUnknownDue).toEqual(
        reason ? [{ id: 'cc-1', name: 'Gold', reason }] : []
      )
    }
  )

  it('names the cards when the statement currency differs from the card currency, never an empty list', async () => {
    setToday(2026, 5, 20)
    seed(
      [{ id: 'cc-1', name: 'Gold', currency: 'USD', balance: -10000 }],
      {
        'cc-1': {
          statement_balance: 20000,
          minimum_payment: 3000,
          paid_amount: 0,
          currency: 'MXN',
          due_date: '2099-01-25',
        },
      },
      'MXN'
    )

    const result = await run()

    expect(result.message).toContain(
      'USD: balance 100.00. Statements due: no statement recorded in this currency.'
    )
    expect(result.message).toContain(
      'MXN: balance 0.00. Statements due: 200.00 total, 30.00 minimum.'
    )
    expect(result.message).not.toContain('unknown for: .')
  })
})
