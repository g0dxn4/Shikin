// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
}

type StatementFixture = {
  statement_balance: number
  minimum_payment: number
  paid_amount: number
  currency?: string
}

function card({ id, name, currency, balance }: CardFixture) {
  return {
    id,
    name,
    type: 'credit_card',
    currency,
    balance,
    credit_limit: 100000,
    statement_closing_day: 15,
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

describe('get-credit-card-status amounts due', () => {
  beforeEach(() => {
    mockQuery.mockReset()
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
