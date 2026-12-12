// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { close, query } from './database.js'
import { coerceInput } from './cli-options.js'
import { seedMcpFixtureLedger } from './mcp-ledger.sqlite-test-helper.js'
import { toCentavos } from './money.js'
import { parseToolInput } from './tool-input.js'
import { builtInTools } from './tools/index.js'

/** Tool results are open records; these tests read only the created transaction's ID directly. */
type Result = Record<string, unknown> & { transaction: { id: string } }

/** MCP passes JSON numbers; the CLI passes option text through the same schema. */
async function run(name: string, input: Record<string, unknown>, via: 'mcp' | 'cli' = 'mcp') {
  const tool = builtInTools.find((candidate) => candidate.name === name)!
  const raw =
    via === 'cli'
      ? coerceInput(
          Object.fromEntries(
            Object.entries(input).map(([key, value]) => [
              key,
              typeof value === 'number' ? String(value) : value,
            ])
          ),
          tool.schema
        )
      : input
  return (await tool.execute(parseToolInput(tool.schema, raw))) as Result
}

function ledgerState() {
  return {
    transactions: query('SELECT id, amount, is_placeholder FROM transactions ORDER BY id'),
    splits: query('SELECT * FROM transaction_splits ORDER BY id'),
    accounts: query('SELECT id, balance FROM accounts ORDER BY id'),
    subscriptions: query('SELECT * FROM subscriptions ORDER BY id'),
    goals: query('SELECT * FROM goals ORDER BY id'),
    recurringRules: query('SELECT * FROM recurring_rules ORDER BY id'),
    statements: query('SELECT * FROM credit_card_statements ORDER BY id'),
    audits: query<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')[0]!.n,
  }
}

const bankBalance = () =>
  query<{ balance: number }>("SELECT balance FROM accounts WHERE id = 'bank'")[0]!.balance

function storedAmount(id: string) {
  return query<{ amount: number }>('SELECT amount FROM transactions WHERE id = $1', [id])[0]!.amount
}

function auditedAfterAmount(id: string) {
  const row = query<{ after_json: string }>(
    'SELECT after_json FROM audit_log WHERE entity_id = $1 ORDER BY created_at DESC, rowid DESC LIMIT 1',
    [id]
  )[0]!
  return JSON.parse(row.after_json).transaction.amountCentavos
}

/** Refused through MCP and CLI, in preview and apply where the tool has a dry run. */
async function expectRefusedWithoutWrites(
  name: string,
  input: Record<string, unknown>,
  { hasDryRun = true } = {}
) {
  for (const via of ['mcp', 'cli'] as const) {
    for (const dryRun of hasDryRun ? [true, false] : [undefined]) {
      const before = ledgerState()
      const attempt = dryRun === undefined ? input : { ...input, dryRun }
      expect(await run(name, attempt, via)).toMatchObject({
        success: false,
        reason: 'amount_below_one_centavo',
      })
      expect(ledgerState()).toEqual(before)
    }
  }
}

beforeAll(() => {
  seedMcpFixtureLedger()
})
afterAll(() => close())

describe('toCentavos', () => {
  it.each([
    // Decimal halves whose binary float times 100 lands just under the half.
    [1.005, 101],
    [1.015, 102],
    [1.025, 103],
    [0.285, 29],
    [2.675, 268],
    [8.345, 835],
    [123456.785, 12345679],
    [999999999.995, 100000000000],
    [0.005, 1],
    // Neighbours of the half stay on their side.
    [1.004, 100],
    [1.0049, 100],
    [1.0051, 101],
    [1.006, 101],
    [1.0050000001, 101],
    [10.999, 1100],
    [12.5, 1250],
    [1000000000, 100000000000],
    // Under half a centavo is zero, including values below the decimal parser's scale.
    [0.0049, 0],
    [0.004, 0],
    [1e-7, 0],
    [1e-50, 0],
    [0, 0],
    // Negative halves round toward +Infinity like Math.round on the written decimal.
    [-0.125, -12],
    [-1.005, -100],
    [-1.015, -101],
    [-8.345, -834],
    [-2.675, -267],
    [-1.0051, -101],
    [-5.5, -550],
    [-0.005, 0],
    [-0.004, 0],
  ])('%s is %s centavos', (amount, centavos) => {
    expect(Object.is(toCentavos(amount), centavos)).toBe(true)
  })
})

describe('direct numeric money entry against SQLite', () => {
  it('stores the nearest centavo of the written amount through MCP and CLI add', async () => {
    for (const via of ['mcp', 'cli'] as const) {
      for (const [amount, centavos] of [
        [1.005, 101],
        [0.285, 29],
        [0.005, 1],
      ] as const) {
        const balanceBefore = bankBalance()
        const preview = await run(
          'add-transaction',
          {
            amount,
            type: 'expense',
            description: `Exact ${via} ${amount}`,
            accountId: 'bank',
            date: '2026-05-20',
            dryRun: true,
          },
          via
        )
        expect(preview).toMatchObject({ success: true, dryRun: true })
        expect(JSON.stringify(preview)).toContain(`"amountCentavos":${centavos}`)
        expect(bankBalance()).toBe(balanceBefore)

        const result = await run(
          'add-transaction',
          {
            amount,
            type: 'expense',
            description: `Exact ${via} ${amount}`,
            accountId: 'bank',
            date: '2026-05-20',
          },
          via
        )
        expect(result).toMatchObject({
          success: true,
          transaction: { amount: centavos / 100, amountCentavos: centavos },
        })
        const id = result.transaction.id
        expect(storedAmount(id)).toBe(centavos)
        expect(auditedAfterAmount(id)).toBe(centavos)
        expect(bankBalance()).toBe(balanceBefore - centavos)
      }
    }
  })

  it('refuses positive amounts that would store as zero on add, update and placeholders', async () => {
    const entry = { type: 'expense', description: 'Dust', accountId: 'bank', date: '2026-05-21' }
    for (const amount of [0.004, 0.0049, 1e-50]) {
      await expectRefusedWithoutWrites('add-transaction', { ...entry, amount })
      await expectRefusedWithoutWrites('update-transaction', { transactionId: 'purchase', amount })
      await expectRefusedWithoutWrites('create-placeholder-transaction', { ...entry, amount })
    }
    expect(storedAmount('purchase')).toBe(1250)
  })

  it('updates to the nearest centavo and moves the balance by the exact difference', async () => {
    const balanceBefore = bankBalance()
    const result = await run('update-transaction', { transactionId: 'purchase', amount: 1.005 })
    expect(result).toMatchObject({ success: true, transaction: { amountCentavos: 101 } })
    expect(storedAmount('purchase')).toBe(101)
    expect(auditedAfterAmount('purchase')).toBe(101)
    expect(bankBalance()).toBe(balanceBefore + 1250 - 101)
  })

  it('creates, resolves and splits placeholders on exact centavos and refuses zero parts', async () => {
    const created = await run('create-placeholder-transaction', {
      amount: 1.015,
      type: 'expense',
      description: 'Pending card hold',
      accountId: 'bank',
      date: '2026-05-22',
    })
    expect(created).toMatchObject({ success: true, transaction: { amountCentavos: 102 } })
    const placeholderId = created.transaction.id
    expect(storedAmount(placeholderId)).toBe(102)

    await expectRefusedWithoutWrites('resolve-placeholder-transaction', {
      transactionId: placeholderId,
      amount: 0.004,
    })
    // A zero part would make the parts still total the placeholder; it is refused instead.
    await expectRefusedWithoutWrites('split-placeholder-transaction', {
      transactionId: placeholderId,
      splits: [
        { amount: 1.015, description: 'Whole hold' },
        { amount: 0.004, description: 'Dust part' },
      ],
    })

    const split = await run('split-placeholder-transaction', {
      transactionId: placeholderId,
      splits: [
        { amount: 0.515, description: 'First part' },
        { amount: 0.5, description: 'Second part' },
      ],
    })
    expect(split).toMatchObject({ success: true })
    expect(
      query<{ amount: number }>(
        'SELECT amount FROM transactions WHERE placeholder_parent_transaction_id = $1 ORDER BY amount',
        [placeholderId]
      ).map((row) => row.amount)
    ).toEqual([50, 52])
  })

  it('splits ordinary transactions on exact centavos and refuses zero parts', async () => {
    const added = await run('add-transaction', {
      amount: 12.5,
      type: 'expense',
      description: 'Split groceries',
      accountId: 'bank',
      category: 'Fixture Food',
      date: '2026-05-23',
    })
    const transactionId = added.transaction.id
    await expectRefusedWithoutWrites('split-transaction', {
      transactionId,
      splits: [
        { categoryId: 'fixture-food', amount: 12.5 },
        { categoryId: 'fixture-food', amount: 0.004 },
      ],
    })

    // Each 6.245 is 624.4999… as a float product; the written halves make 12.50 exactly.
    expect(
      await run('split-transaction', {
        transactionId,
        splits: [
          { categoryId: 'fixture-food', amount: 6.245 },
          { categoryId: 'fixture-food', amount: 6.245 },
        ],
      })
    ).toMatchObject({ success: true })
    expect(
      query<{ amount: number }>('SELECT amount FROM transaction_splits WHERE transaction_id = $1', [
        transactionId,
      ]).map((row) => row.amount)
    ).toEqual([625, 625])
  })

  it('keeps signed balance entry on the written decimal and zero balances allowed', async () => {
    for (const [balance, centavos] of [
      [1.005, 101],
      [-0.125, -12],
      [-8.345, -834],
      [-0.004, 0],
      [0.004, 0],
    ] as const) {
      const result = await run('create-account', {
        name: `Balance ${balance}`,
        type: 'checking',
        currency: 'USD',
        balance,
      })
      expect(result).toMatchObject({ success: true })
      expect(
        query<{ balance: number }>('SELECT balance FROM accounts WHERE name = $1', [
          `Balance ${balance}`,
        ])[0]!.balance
      ).toBe(centavos)
    }
  })

  it('refuses sub-centavo subscription, recurring, goal and card-payment amounts', async () => {
    const created = await run('create-subscription', {
      name: 'Exact plan',
      amount: 1.005,
      nextBillingDate: '2026-06-01',
    })
    expect(created).toMatchObject({ success: true })
    const subscription = query<{ id: string; amount: number }>(
      "SELECT id, amount FROM subscriptions WHERE name = 'Exact plan'"
    )[0]!
    expect(subscription.amount).toBe(101)

    expect(
      await run('manage-recurring-transaction', {
        action: 'create',
        description: 'Exact rent',
        amount: 1.015,
        type: 'expense',
        frequency: 'monthly',
        nextDate: '2026-06-01',
        accountId: 'bank',
      })
    ).toMatchObject({ success: true })
    const rule = query<{ id: string; amount: number }>(
      "SELECT id, amount FROM recurring_rules WHERE description = 'Exact rent'"
    )[0]!
    expect(rule.amount).toBe(102)

    expect(await run('create-goal', { name: 'Exact goal', targetAmount: 1.025 })).toMatchObject({
      success: true,
    })
    expect(
      query("SELECT target_amount, current_amount FROM goals WHERE name = 'Exact goal'")
    ).toEqual([{ target_amount: 103, current_amount: 0 }])

    for (const amount of [0.004, 1e-50]) {
      await expectRefusedWithoutWrites('create-subscription', {
        name: 'Dust plan',
        amount,
        nextBillingDate: '2026-06-01',
      })
      await expectRefusedWithoutWrites('create-subscription-from-transaction', {
        transactionId: 'purchase',
        amount,
      })
      await expectRefusedWithoutWrites('update-subscription', {
        subscriptionId: subscription.id,
        amount,
      })
      await expectRefusedWithoutWrites('manage-recurring-transaction', {
        action: 'create',
        description: 'Dust rent',
        amount,
        type: 'expense',
        frequency: 'monthly',
        nextDate: '2026-06-01',
        accountId: 'bank',
      })
      await expectRefusedWithoutWrites('manage-recurring-transaction', {
        action: 'update',
        ruleId: rule.id,
        amount,
      })
      await expectRefusedWithoutWrites(
        'create-goal',
        { name: 'Dust goal', targetAmount: amount },
        { hasDryRun: false }
      )
      for (const field of ['targetAmount', 'addAmount', 'withdrawAmount']) {
        await expectRefusedWithoutWrites(
          'update-goal',
          { goalId: 'goal', [field]: amount },
          { hasDryRun: false }
        )
      }
      await expectRefusedWithoutWrites('record-card-payment', {
        fromAccount: 'bank',
        cardAccount: 'card',
        amount,
        date: '2026-05-20',
      })
    }

    // Zero stays a valid saved amount where the field permits it.
    expect(await run('update-goal', { goalId: 'goal', currentAmount: 0.004 })).toMatchObject({
      success: true,
    })
    expect(query("SELECT current_amount FROM goals WHERE id = 'goal'")).toEqual([
      { current_amount: 0 },
    ])
  })

  it('reports the stored centavos, not the typed float, in outputs and messages', async () => {
    const goal = await run('create-goal', {
      name: 'Shown goal',
      targetAmount: 1.025,
      currentAmount: 1.005,
    })
    expect(goal).toMatchObject({
      success: true,
      goal: { targetAmount: 1.03, currentAmount: 1.01, progress: 98 },
      message: expect.stringMatching(/USD 1\.03\b.*USD 1\.01\b/),
    })

    const rule = {
      action: 'create',
      description: 'Shown rent',
      amount: 1.005,
      type: 'expense',
      frequency: 'monthly',
      nextDate: '2026-06-01',
      accountId: 'bank',
    }
    expect(await run('manage-recurring-transaction', { ...rule, dryRun: true })).toMatchObject({
      wouldCreate: { amount: 1.01, amountCentavos: 101 },
    })
    expect(await run('manage-recurring-transaction', rule)).toMatchObject({
      rule: { amount: 1.01 },
      message: expect.stringContaining('USD 1.01 '),
    })
    expect(
      await run('manage-recurring-transaction', {
        action: 'update',
        ruleId: query<{ id: string }>(
          "SELECT id FROM recurring_rules WHERE description = 'Shown rent'"
        )[0]!.id,
        amount: 1.015,
        dryRun: true,
      })
    ).toMatchObject({ wouldUpdate: { after: { amount: 1.02, amountCentavos: 102 } } })

    await run('create-bucket', { name: 'Shown bucket', currency: 'USD' })
    const bucketId = query<{ id: string }>(
      "SELECT id FROM cashflow_buckets WHERE name = 'Shown bucket'"
    )[0]!.id
    expect(await run('allocate-income', { bucketId, amount: 1.005, dryRun: true })).toMatchObject({
      message: expect.stringContaining(' 1.01 USD '),
    })
    expect(await run('allocate-income', { bucketId, amount: 1.005 })).toMatchObject({
      message: expect.stringContaining(' 1.01 USD '),
    })

    expect(
      await run('manage-receivable', {
        action: 'create',
        payer: 'Shown client',
        amount: 1.015,
        dueDate: '2026-06-15',
        apply: true,
      })
    ).toMatchObject({ success: true, message: expect.stringMatching(/USD 1\.02\b/) })

    for (const [creditLimit, shown, stored, message] of [
      [1.005, 1.01, 101, /credit limit: USD 1\.01\b/],
      [0, 0, 0, /credit limit: USD 0\.00\b/],
      [null, undefined, null, /^(?!.*credit limit)/],
    ] as const) {
      const name = `Shown card ${creditLimit}`
      const created = await run('create-account', {
        name,
        type: 'credit_card',
        currency: 'USD',
        creditLimit,
      })
      expect(created).toMatchObject({ success: true, message: expect.stringMatching(message) })
      expect(created.account).toEqual(expect.objectContaining({ creditLimit: shown }))
      expect(query('SELECT credit_limit FROM accounts WHERE name = $1', [name])).toEqual([
        { credit_limit: stored },
      ])
    }

    const payment = { fromAccount: 'bank', cardAccount: 'card', amount: 1.005, date: '2026-05-24' }
    expect(await run('record-card-payment', { ...payment, dryRun: true })).toMatchObject({
      amount: 1.01,
      amountCentavos: 101,
      wouldCreateTransactions: [{ amount: 1.01, amountCentavos: 101 }],
    })
    expect(await run('record-card-payment', payment)).toMatchObject({
      success: true,
      transactions: [{ amount: 1.01, amountCentavos: 101 }],
    })
    expect(query("SELECT amount FROM transactions WHERE date = '2026-05-24'")).toEqual([
      { amount: 101 },
    ])
  })

  it('keeps the legacy average-cost mirror the app writes for a half-centavo decimal', async () => {
    const result = await run('manage-investment', {
      action: 'add',
      name: 'Fixture Fund',
      symbol: 'FXF',
      type: 'etf',
      quantityDecimal: '2',
      avgCostDecimal: '0.285',
      currency: 'USD',
    })
    expect(result).toMatchObject({ success: true })
    expect(
      query("SELECT avg_cost_basis, avg_cost_basis_decimal FROM investments WHERE symbol = 'FXF'")
    ).toEqual([{ avg_cost_basis: 28, avg_cost_basis_decimal: '0.285' }])
  })
})
