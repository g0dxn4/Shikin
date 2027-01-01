// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const state = vi.hoisted(() => ({
  db: null as Database.Database | null,
  failSql: null as string | null,
  beforeTransaction: null as (() => void) | null,
}))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db!.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => {
    if (state.failSql && sql.includes(state.failSql)) throw new Error('Injected payment failure')
    return { rowsAffected: state.db!.prepare(sql.replace(/\$\d+/g, '?')).run(...params).changes }
  },
  transaction: (fn: () => unknown) => {
    const before = state.beforeTransaction
    state.beforeTransaction = null
    before?.()
    return state.db!.transaction(fn).immediate()
  },
  DATABASE_BACKUP_SETTING_KEY: 'database_backups',
}))
vi.mock('./notebook.js', () => ({
  readNote: vi.fn(),
  writeNote: vi.fn(),
  appendNote: vi.fn(),
  noteExists: vi.fn(),
  listNotes: vi.fn(),
}))

import { undo } from './tools/undo.js'
import { creditCardsTools } from './tools/credit-cards.js'
import { accountsTools } from './tools/accounts.js'
import { correctTransactionMetadata } from './transaction-corrections.js'

const tools = [...creditCardsTools, ...accountsTools, correctTransactionMetadata, undo]
const run = (name: string, input: Record<string, unknown>) => {
  const tool = tools.find((item) => item.name === name)!
  return tool.execute(tool.schema.parse(input))
}
const rows = (table: string) =>
  state.db!.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[]
const snapshot = () => ({
  accounts: rows('accounts'),
  transactions: rows('transactions'),
  statements: rows('credit_card_statements'),
  links: rows('card_statement_payment_links'),
  audit: rows('audit_log'),
  state: rows('app_data_state'),
})
function statement(id: string, paid = 0, balance = 1000) {
  const endDate = id === 's2' ? '2026-02-28' : '2026-01-31'
  const dueDate = id === 's2' ? '2026-03-15' : '2026-02-15'
  state
    .db!.prepare(
      `INSERT INTO credit_card_statements
      (id,account_id,statement_end_date,due_date,statement_balance,minimum_payment,paid_amount,unattributed_paid_amount,currency,status)
     VALUES (?,'card',?,?,?,0,?,?,'USD',?)`
    )
    .run(id, endDate, dueDate, balance, paid, paid, paid ? 'partial' : 'open')
}
function transfer(id: string, amount = 1000) {
  state
    .db!.prepare(
      `INSERT INTO transactions
      (id,account_id,transfer_to_account_id,type,amount,currency,description,status,ledger_treatment,reporting_treatment,transaction_kind,is_archived,date)
     VALUES (?,'bank','card','transfer',?,'USD',?,'posted','normal','normal','standard',0,'2026-02-01')`
    )
    .run(id, amount, id)
}
const linkInput = (statementId: string, transactionId: string, amount: number, extra = {}) => ({
  statementId,
  transactionId,
  amount,
  auditSource: 'operator',
  auditNote: 'verified receipt',
  ...extra,
})

beforeEach(() => {
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(
    `INSERT INTO accounts (id,name,type,currency,balance,account_mode,is_archived)
     VALUES ('bank','Synthetic bank','checking','USD',5000,'transactional',0),
            ('card','Synthetic card','credit_card','USD',-1000,'transactional',0),
            ('other-card','Other card','credit_card','USD',0,'transactional',0)`
  )
  state.failSql = null
  state.beforeTransaction = null
})
afterEach(() => state.db?.close())

describe('card statement payment links on real SQLite', () => {
  it('credits only the exact statement selected by ID', async () => {
    statement('s1')
    statement('s2')
    state.db!.exec("UPDATE credit_card_statements SET id=' s1 ' WHERE id='s2'")
    expect(
      await run('record-card-payment', {
        cardAccount: 'card',
        statementId: ' s1 ',
        mode: 'statement-payment-only',
        amount: 1.75,
        source: 'fixture',
        note: 'paid by receipt',
      })
    ).toMatchObject({ success: true })
    expect(rows('credit_card_statements')).toMatchObject([
      { id: 's1', paid_amount: 0 },
      { id: ' s1 ', paid_amount: 175 },
    ])
  })

  it('refuses a trimmed statement audit even if the other ID exists', async () => {
    statement('s1')
    statement('s2')
    state.db!.exec("UPDATE credit_card_statements SET id=' s1 ' WHERE id='s2'")
    expect(
      await run('update-credit-card-statement', { statementId: ' s1 ', minimumPayment: 4.5 })
    ).toMatchObject({ success: true })
    expect.soft(rows('audit_log')).toMatchObject([{ entity_id: ' s1 ' }])
    // An older writer stripped whitespace on the audit key alone.
    state.db!.exec("UPDATE audit_log SET entity_id='s1' WHERE action='update'")
    const before = snapshot()
    for (const apply of [false, true]) {
      expect(await run('undo', { statementId: 's1', apply })).toMatchObject({
        success: false,
        reason: 'unsupported_undo_snapshot',
      })
      expect(snapshot()).toEqual(before)
    }
  })

  it('declares exact trigger-maintained effects and read-only listing', () => {
    for (const name of ['link-card-statement-payment', 'unlink-card-statement-payment']) {
      expect(tools.find((tool) => tool.name === name)?.effects?.writesTo).toEqual([
        'card_statement_payment_links',
        'credit_card_statements',
        'audit_log',
        'app_data_state',
      ])
    }
    expect(
      tools.find((tool) => tool.name === 'list-card-statement-payment-links')?.effects
    ).toEqual({ readOnly: true, writesTo: [] })
    expect(tools.find((tool) => tool.name === 'list-credit-card-statements')?.effects).toEqual({
      readOnly: true,
      writesTo: [],
    })
    for (const name of ['create-credit-card-statement', 'update-credit-card-statement']) {
      expect(tools.find((tool) => tool.name === name)?.effects?.writesTo).toEqual([
        'credit_card_statements',
        'audit_log',
        'app_data_state',
      ])
    }
    expect(
      tools.find((tool) => tool.name === 'delete-credit-card-statement')?.effects?.writesTo
    ).toEqual([
      'credit_card_statements',
      'card_statement_payment_links',
      'audit_log',
      'app_data_state',
    ])
  })
  it('applies and unlinks evidence without financial writes and retains immutable originals', async () => {
    statement('s1')
    transfer('pay')
    const financialBefore = {
      accounts: rows('accounts'),
      transactions: rows('transactions'),
    }
    const result = await run('link-card-statement-payment', linkInput('s1', 'pay', 4))
    expect(result).toMatchObject({ success: true, link: { amountCentavos: 400 } })
    expect(rows('credit_card_statements')[0]).toMatchObject({
      paid_amount: 400,
      unattributed_paid_amount: 0,
      status: 'partial',
    })
    expect({ accounts: rows('accounts'), transactions: rows('transactions') }).toEqual(
      financialBefore
    )
    const linkId = String((result.link as { id: string }).id)
    expect(
      await run('list-card-statement-payment-links', {
        statementId: 's1',
        status: 'active',
      })
    ).toMatchObject({ success: true, count: 1, links: [{ id: linkId }] })
    expect(
      await run('unlink-card-statement-payment', {
        linkId,
        auditSource: 'operator',
        auditNote: 'wrong statement',
        apply: true,
      })
    ).toMatchObject({ success: true })
    expect(rows('credit_card_statements')[0]).toMatchObject({
      paid_amount: 0,
      unattributed_paid_amount: 0,
      status: 'overdue',
    })
    expect(
      await run('list-card-statement-payment-links', {
        transactionId: 'pay',
        status: 'voided',
      })
    ).toMatchObject({ success: true, count: 1, links: [{ id: linkId }] })
    state.db!.exec(
      "DELETE FROM transactions WHERE id='pay'; DELETE FROM credit_card_statements WHERE id='s1'"
    )
    expect(rows('card_statement_payment_links')[0]).toMatchObject({
      original_statement_id: 's1',
      original_transaction_id: 'pay',
      statement_id: null,
      transaction_id: null,
    })
  })

  it('attributes existing baseline and exactly reverses it', async () => {
    statement('s1', 600)
    transfer('pay')
    const result = await run(
      'link-card-statement-payment',
      linkInput('s1', 'pay', 4, { mode: 'attribute_existing' })
    )
    expect(rows('credit_card_statements')[0]).toMatchObject({
      paid_amount: 600,
      unattributed_paid_amount: 200,
    })
    await run('unlink-card-statement-payment', {
      linkId: (result.link as { id: string }).id,
      auditSource: 'operator',
      auditNote: 'reverse attribution',
      apply: true,
    })
    expect(rows('credit_card_statements')[0]).toMatchObject({
      paid_amount: 600,
      unattributed_paid_amount: 600,
    })
  })

  it('enforces canonical capacity across statements under locked revalidation', async () => {
    statement('s1')
    statement('s2')
    transfer('pay')
    expect(await run('link-card-statement-payment', linkInput('s1', 'pay', 6))).toMatchObject({
      success: true,
    })
    expect(await run('link-card-statement-payment', linkInput('s2', 'pay', 4))).toMatchObject({
      success: true,
    })
    const before = snapshot()
    expect(await run('link-card-statement-payment', linkInput('s2', 'pay', 0.01))).toMatchObject({
      success: false,
      reason: 'payment_link_invalid',
    })
    expect(snapshot()).toEqual(before)
  })

  it('revalidates stale capacity rows when the write transaction acquires its lock', async () => {
    statement('s1')
    statement('s2')
    transfer('pay')
    state.beforeTransaction = () => {
      state.db!.exec(
        `UPDATE credit_card_statements SET paid_amount=600 WHERE id='s2';
         INSERT INTO card_statement_payment_links
          (id,statement_id,transaction_id,original_statement_id,original_transaction_id,amount,mode)
         VALUES ('concurrent','s2','pay','s2','pay',600,'apply_to_unpaid')`
      )
    }
    const beforeFinancial = { accounts: rows('accounts'), transactions: rows('transactions') }
    expect(await run('link-card-statement-payment', linkInput('s1', 'pay', 5))).toMatchObject({
      success: false,
    })
    expect(rows('card_statement_payment_links')).toHaveLength(1)
    expect(rows('credit_card_statements').find((row) => row.id === 's1')).toMatchObject({
      paid_amount: 0,
    })
    expect({ accounts: rows('accounts'), transactions: rows('transactions') }).toEqual(
      beforeFinancial
    )
  })

  it('canonicalizes a validated archived mirror and rejects wrong destination or broken aliases', async () => {
    statement('s1')
    transfer('source')
    state.db!.exec(
      `INSERT INTO transactions
        (id,account_id,type,amount,currency,description,status,ledger_treatment,reporting_treatment,transaction_kind,is_archived,matched_transaction_id,date)
       VALUES ('mirror','card','income',1000,'USD','mirror','cleared','normal','exclude_from_cashflow','archived_transfer_mirror',1,'source','2026-02-02');
       UPDATE transactions SET matched_transaction_id='mirror', reporting_treatment='exclude_from_cashflow' WHERE id='source'`
    )
    const linked = await run('link-card-statement-payment', linkInput('s1', 'mirror', 5))
    expect(linked).toMatchObject({
      success: true,
      link: { originalTransactionId: 'source', requestedTransactionId: 'mirror' },
    })
    await run('unlink-card-statement-payment', {
      linkId: (linked.link as { id: string }).id,
      auditSource: 'operator',
      auditNote: 'test',
      apply: true,
    })
    state.db!.exec("UPDATE transactions SET amount=999 WHERE id='mirror'")
    expect(await run('link-card-statement-payment', linkInput('s1', 'mirror', 1))).toMatchObject({
      success: false,
    })
    transfer('wrong')
    state.db!.exec("UPDATE transactions SET transfer_to_account_id='other-card' WHERE id='wrong'")
    expect(await run('link-card-statement-payment', linkInput('s1', 'wrong', 1))).toMatchObject({
      success: false,
    })
  })

  it('keeps report exclusion separate from repayment eligibility in the active correction guard', async () => {
    statement('s1')
    state.db!.exec(
      `INSERT INTO transactions
        (id,account_id,type,amount,currency,description,status,ledger_treatment,reporting_treatment,transaction_kind,is_archived,date)
       VALUES ('ordinary','bank','expense',1000,'USD','manual payment','posted','normal','normal','standard',0,'2026-02-01')`
    )
    expect(
      await run(
        'link-card-statement-payment',
        linkInput('s1', 'ordinary', 4, { confirmRepaymentToCard: true })
      )
    ).toMatchObject({ success: true })
    await expect(
      run('correct-transaction-metadata', {
        transactionId: 'ordinary',
        reportingTreatment: 'exclude_from_cashflow',
        auditSource: 'operator',
        auditNote: 'reporting only',
      })
    ).resolves.toMatchObject({ success: true })
    expect(
      state.db!.prepare("SELECT reporting_treatment FROM transactions WHERE id='ordinary'").get()
    ).toEqual({ reporting_treatment: 'exclude_from_cashflow' })
  })

  it('requires explicit confirmation for ordinary evidence and excludes purchase/refund allocations', async () => {
    statement('s1')
    state.db!.exec(
      `INSERT INTO transactions
        (id,account_id,type,amount,currency,description,status,ledger_treatment,reporting_treatment,transaction_kind,is_archived,date)
       VALUES ('expense','bank','expense',1000,'USD','manual payment','posted','normal','normal','standard',0,'2026-02-01'),
              ('refund','card','income',1000,'USD','refund','posted','normal','normal','standard',0,'2026-02-01');
       INSERT INTO transaction_consumption_classifications
        (id,transaction_id,role,referenced_purchase_id)
       VALUES ('purchase','expense','purchase',NULL), ('refund-role','refund','refund','purchase')`
    )
    expect(await run('link-card-statement-payment', linkInput('s1', 'expense', 1))).toMatchObject({
      success: false,
    })
    expect(
      await run(
        'link-card-statement-payment',
        linkInput('s1', 'expense', 1, { confirmRepaymentToCard: true })
      )
    ).toMatchObject({ success: false })
    expect(
      await run(
        'link-card-statement-payment',
        linkInput('s1', 'refund', 1, { confirmRepaymentToCard: true })
      )
    ).toMatchObject({ success: false })
  })

  it('enforces explicit statement totals, deletion and account-type guards while preserving legacy overpayment', async () => {
    statement('s1')
    transfer('pay')
    const linked = await run('link-card-statement-payment', linkInput('s1', 'pay', 4))
    expect(
      await run('update-credit-card-statement', { statementId: 's1', paidAmount: 3 })
    ).toMatchObject({ success: false, reason: 'statement_paid_below_links' })
    expect(
      await run('update-credit-card-statement', { statementId: 's1', statementBalance: 3 })
    ).toMatchObject({ success: false, reason: 'statement_balance_below_links' })
    expect(await run('delete-credit-card-statement', { statementId: 's1' })).toMatchObject({
      success: false,
      reason: 'active_payment_links',
    })
    await expect(run('update-account', { accountId: 'card', type: 'checking' })).rejects.toThrow(
      /Unlink/
    )
    await run('unlink-card-statement-payment', {
      linkId: (linked.link as { id: string }).id,
      auditSource: 'operator',
      auditNote: 'remove evidence',
      apply: true,
    })
    expect(
      await run('update-credit-card-statement', { statementId: 's1', paidAmount: 8 })
    ).toMatchObject({ success: true })
    expect(rows('credit_card_statements')[0]).toMatchObject({
      paid_amount: 800,
      unattributed_paid_amount: 800,
    })
    state.db!.exec(
      "UPDATE credit_card_statements SET paid_amount=1200, unattributed_paid_amount=1200 WHERE id='s1'"
    )
    expect(
      await run('update-credit-card-statement', { statementId: 's1', note: 'legacy retained' })
    ).toMatchObject({ success: true })
    expect(rows('credit_card_statements')[0]).toMatchObject({ paid_amount: 1200 })
    expect(
      await run('update-credit-card-statement', { statementId: 's1', paidAmount: 13 })
    ).toMatchObject({ success: false, reason: 'statement_payment_exceeds_balance' })
    expect(
      await run('update-credit-card-statement', { statementId: 's1', paidAmount: 11 })
    ).toMatchObject({ success: true })
    expect(rows('credit_card_statements')[0]).toMatchObject({
      paid_amount: 1100,
      unattributed_paid_amount: 1100,
    })
  })

  it('records statement-only payment into the unattributed baseline without fake evidence', async () => {
    statement('s1')
    const beforeTransactions = rows('transactions')
    expect(
      await run('record-card-payment', {
        cardAccount: 'card',
        amount: 2,
        statementId: 's1',
        mode: 'statement-payment-only',
        source: 'operator',
        note: 'legacy statement receipt',
      })
    ).toMatchObject({ success: true, transactions: [], paymentLinks: [] })
    expect(rows('transactions')).toEqual(beforeTransactions)
    expect(rows('card_statement_payment_links')).toEqual([])
    expect(rows('credit_card_statements')[0]).toMatchObject({
      paid_amount: 200,
      unattributed_paid_amount: 200,
    })
  })

  it('rejects statement-only payments in a different or unknown currency without writes', async () => {
    statement('s1')
    const input = {
      cardAccount: 'card',
      statementId: 's1',
      amount: 2,
      mode: 'statement-payment-only',
    }
    for (const [currency, reason] of [
      ['EUR', 'statement_currency_mismatch'],
      ['', 'statement_currency_invalid'],
    ]) {
      state
        .db!.prepare("UPDATE credit_card_statements SET currency = ? WHERE id = 's1'")
        .run(currency)
      const before = snapshot()
      for (const dryRun of [true, false]) {
        expect(await run('record-card-payment', { ...input, dryRun })).toMatchObject({
          success: false,
          reason,
        })
        expect(snapshot()).toEqual(before)
      }
    }
  })

  it('rechecks the card currency inside a statement-only payment transaction', async () => {
    statement('s1')
    let afterConcurrentChange: Record<string, unknown> | undefined
    state.beforeTransaction = () => {
      state.db!.exec("UPDATE accounts SET currency = 'EUR' WHERE id = 'card'")
      afterConcurrentChange = snapshot()
    }
    await expect(
      run('record-card-payment', {
        cardAccount: 'card',
        statementId: 's1',
        amount: 2,
        mode: 'statement-payment-only',
      })
    ).rejects.toThrow(/statement.*currenc/i)
    expect(snapshot()).toEqual(afterConcurrentChange)
  })

  it('rejects moves that would relabel a statement while allowing same-currency moves', async () => {
    statement('s1', 100, 4000)
    state.db!.exec("UPDATE accounts SET currency = 'EUR' WHERE id = 'other-card'")
    state.db!.exec("UPDATE credit_card_statements SET minimum_payment = 2500 WHERE id = 's1'")
    const before = snapshot()
    const input = { statementId: 's1', accountId: 'other-card' }
    for (const dryRun of [true, false]) {
      expect(
        await run('update-credit-card-statement', { ...input, currency: 'EUR', dryRun })
      ).toMatchObject({ success: false, reason: 'statement_currency_mismatch' })
      expect(snapshot()).toEqual(before)
    }

    state.db!.exec("UPDATE accounts SET currency = 'USD' WHERE id = 'other-card'")
    expect(await run('update-credit-card-statement', input)).toMatchObject({ success: true })
    expect(rows('credit_card_statements')[0]).toMatchObject({
      account_id: 'other-card',
      currency: 'USD',
      statement_balance: 4000,
      paid_amount: 100,
      minimum_payment: 2500,
    })
  })

  it('rejects a statement move if its destination currency changes before the write', async () => {
    statement('s1')
    let afterConcurrentChange: Record<string, unknown> | undefined
    state.beforeTransaction = () => {
      state.db!.exec("UPDATE accounts SET currency = 'EUR' WHERE id = 'other-card'")
      afterConcurrentChange = snapshot()
    }
    await expect(
      run('update-credit-card-statement', { statementId: 's1', accountId: 'other-card' })
    ).rejects.toThrow(/statement.*currenc/i)
    expect(snapshot()).toEqual(afterConcurrentChange)
  })

  it.each([
    { account: 'bank', sign: -1, mode: 'transfer' },
    { account: 'card', sign: 1, mode: 'transfer' },
    { account: 'bank', sign: -1, mode: 'cleanup-expense' },
  ])(
    'checks the $account balance boundary before previewing or applying a $mode',
    async ({ account, sign, mode }) => {
      state.db!.exec("INSERT INTO categories (id,name,type) VALUES ('fees','Fees','expense')")
      const payment = {
        fromAccount: 'bank',
        cardAccount: 'card',
        amount: 0.02,
        mode,
        ...(mode === 'cleanup-expense' ? { category: 'fees' } : {}),
      }
      const setBalance = state.db!.prepare('UPDATE accounts SET balance=? WHERE id=?')
      for (const room of [0, 1]) {
        setBalance.run(sign * (Number.MAX_SAFE_INTEGER - room), account)
        const before = snapshot()
        for (const dryRun of [true, false]) {
          expect(await run('record-card-payment', { ...payment, dryRun })).toMatchObject({
            success: false,
            reason: 'unsafe_amount',
          })
          expect(snapshot()).toEqual(before)
        }
      }
      setBalance.run(sign * (Number.MAX_SAFE_INTEGER - 2), account)
      expect(await run('record-card-payment', payment)).toMatchObject({ success: true })
      expect(rows('accounts').find((row) => row.id === account)?.balance).toBe(
        sign * Number.MAX_SAFE_INTEGER
      )
    }
  )

  it('checks for duplicate card payments after concurrent description corrections', async () => {
    statement('s1')
    transfer('prior', 200)
    const payment = {
      fromAccount: 'bank',
      cardAccount: 'card',
      statementId: 's1',
      amount: 2,
      date: '2026-02-01',
      description: 'Credit card payment',
    }
    expect(await run('record-card-payment', { ...payment, dryRun: true })).toMatchObject({
      duplicatePolicy: { applyBlocked: false },
    })
    let competingWrite: ReturnType<typeof snapshot> | undefined
    state.beforeTransaction = () => {
      state
        .db!.prepare("UPDATE transactions SET description = ? WHERE id = 'prior'")
        .run(payment.description)
      competingWrite = snapshot()
    }
    const duplicate = {
      success: false,
      reason: 'duplicate_transaction',
      duplicate: { existingTransactionId: 'prior' },
    }
    expect(await run('record-card-payment', payment)).toMatchObject(duplicate)
    expect(snapshot()).toEqual(competingWrite)
    expect(await run('record-card-payment', payment)).toMatchObject(duplicate)
    expect(snapshot()).toEqual(competingWrite)
    expect(await run('record-card-payment', { ...payment, allowDuplicate: true })).toMatchObject({
      success: true,
      duplicateWarnings: [{ type: 'exact_duplicate', existingTransactionId: 'prior' }],
    })
    expect(rows('transactions')).toHaveLength(2)
    expect(rows('credit_card_statements')).toMatchObject([{ paid_amount: 200 }])
  })

  it.each([
    {
      command: 'delete-credit-card-statement',
      input: { statementId: 's1', apply: true },
      change: `UPDATE credit_card_statements SET paid_amount=125, unattributed_paid_amount=125,
               status='partial', note='competing receipt' WHERE id='s1'`,
    },
    {
      command: 'update-credit-card-statement',
      input: { statementId: 's1', minimumPayment: 4.5 },
      change: "UPDATE credit_card_statements SET minimum_payment=321 WHERE id='s1'",
    },
    {
      command: 'record-card-payment',
      input: {
        cardAccount: 'card',
        statementId: 's1',
        mode: 'statement-payment-only',
        amount: 1.75,
        source: 'operator',
        note: 'paper payment',
      },
      change: "UPDATE credit_card_statements SET statement_end_date='2026-01-30' WHERE id='s1'",
    },
    {
      command: 'create-credit-card-statement',
      input: {
        accountId: 'card',
        statementEndDate: '2026-02-28',
        dueDate: '2026-03-15',
        statementBalance: 5,
      },
      change: "UPDATE accounts SET currency='EUR' WHERE id='card'",
    },
  ])('refuses stale $command even with a tied timestamp', async ({ command, input, change }) => {
    statement('s1')
    let competingWrite: ReturnType<typeof snapshot> | undefined
    state.beforeTransaction = () => {
      state.db!.exec(change)
      competingWrite = snapshot()
    }
    await expect(run(command, input)).rejects.toThrow(/changed/i)
    expect(snapshot()).toEqual(competingWrite)
    if (command === 'delete-credit-card-statement') {
      expect(await run(command, input)).toMatchObject({ success: true })
      expect(JSON.parse(String(rows('audit_log')[0].before_json)).statement).toMatchObject({
        paidAmountCentavos: 125,
        unattributedPaidAmountCentavos: 125,
        note: 'competing receipt',
      })
    }
  })

  it('refuses to pay a statement moved to another card before taking the lock', async () => {
    statement('s1')
    state.db!.exec("INSERT INTO categories (id,name,type) VALUES ('fees','Fees','expense')")
    let competingWrite: ReturnType<typeof snapshot> | undefined
    state.beforeTransaction = () => {
      state.db!.exec("UPDATE credit_card_statements SET account_id = 'other-card' WHERE id = 's1'")
      competingWrite = snapshot()
    }
    const payment = {
      mode: 'cleanup-expense',
      category: 'fees',
      fromAccount: 'bank',
      cardAccount: 'card',
      statementId: 's1',
      amount: 2,
    }
    await expect(run('record-card-payment', payment)).rejects.toThrow(/statement.*changed/i)
    expect(snapshot()).toEqual(competingWrite)
    expect(await run('record-card-payment', payment)).toMatchObject({
      success: false,
      reason: 'statement_card_mismatch',
    })
    expect(snapshot()).toEqual(competingWrite)
  })

  it.each([false, true])(
    'rechecks the latest statement under the lock (previous statement present: %s)',
    async (present) => {
      if (present) statement('s1')
      let competingWrite: ReturnType<typeof snapshot> | undefined
      state.beforeTransaction = () => {
        statement('s2')
        competingWrite = snapshot()
      }
      const payment = {
        fromAccount: 'bank',
        cardAccount: 'card',
        applyToLatestStatement: true,
        amount: 2,
      }
      await expect(run('record-card-payment', payment)).rejects.toThrow(/statement.*changed/i)
      expect(snapshot()).toEqual(competingWrite)
      expect(await run('record-card-payment', payment)).toMatchObject({
        success: true,
        paymentLinks: [{ statementId: 's2', amountCentavos: 200 }],
      })
      expect(rows('transactions')).toHaveLength(1)
    }
  )

  it('reports the stored centavos on the link, preview and audit for a decimal tie', async () => {
    statement('s1')
    const payment = { fromAccount: 'bank', cardAccount: 'card', statementId: 's1', amount: 1.005 }
    const amount = { amount: 1.01, amountCentavos: 101 }
    expect(await run('record-card-payment', { ...payment, dryRun: true })).toMatchObject({
      wouldCreatePaymentLinks: [amount],
      auditPreview: expect.arrayContaining([
        expect.objectContaining({
          after: expect.objectContaining({ link: expect.objectContaining(amount) }),
        }),
      ]),
    })
    expect(await run('record-card-payment', payment)).toMatchObject({
      success: true,
      paymentLinks: [amount],
    })
    expect(rows('card_statement_payment_links')).toMatchObject([{ amount: 101 }])
  })

  it('revalidates payment accounts and statement-only totals after acquiring the write lock', async () => {
    statement('s1')
    state.beforeTransaction = () => {
      state.db!.prepare("UPDATE accounts SET balance = balance - 1 WHERE id = 'bank'").run()
    }
    await expect(
      run('record-card-payment', {
        fromAccount: 'bank',
        cardAccount: 'card',
        amount: 1,
        statementId: 's1',
        source: 'operator',
        note: 'receipt',
      })
    ).rejects.toThrow(/account changed/i)
    expect(rows('transactions')).toEqual([])
    expect(rows('card_statement_payment_links')).toEqual([])

    state.beforeTransaction = () => {
      state
        .db!.prepare("UPDATE credit_card_statements SET statement_balance = 50 WHERE id = 's1'")
        .run()
    }
    await expect(
      run('record-card-payment', {
        cardAccount: 'card',
        amount: 1,
        statementId: 's1',
        mode: 'statement-payment-only',
        source: 'operator',
        note: 'paper receipt',
      })
    ).rejects.toThrow(/statement.*changed/i)
    expect(rows('credit_card_statements')[0]).toMatchObject({
      statement_balance: 50,
      paid_amount: 0,
      unattributed_paid_amount: 0,
    })
  })

  it('makes dry runs exact no-writes and rolls back record-card-payment transaction, balances, audit and revision', async () => {
    statement('s1')
    transfer('pay')
    const beforeDry = snapshot()
    expect(
      await run('link-card-statement-payment', { ...linkInput('s1', 'pay', 2), dryRun: true })
    ).toMatchObject({
      success: true,
      dryRun: true,
      balanceImpact: { affectsBalances: false },
      transactionImpact: { creates: [], updates: [], deletes: [] },
    })
    expect(snapshot()).toEqual(beforeDry)

    state.failSql = 'INSERT INTO card_statement_payment_links'
    const before = snapshot()
    await expect(
      run('record-card-payment', {
        fromAccount: 'bank',
        cardAccount: 'card',
        amount: 3,
        statementId: 's1',
        source: 'operator',
        note: 'receipt',
      })
    ).rejects.toThrow(/Injected payment failure/)
    expect(snapshot()).toEqual(before)
    state.failSql = null
    expect(
      await run('record-card-payment', {
        fromAccount: 'bank',
        cardAccount: 'card',
        amount: 3,
        statementId: 's1',
        source: 'operator',
        note: 'receipt',
      })
    ).toMatchObject({ success: true, paymentLinks: [{ amountCentavos: 300 }] })
    expect(rows('transactions')).toHaveLength(2)
    expect(rows('card_statement_payment_links')).toHaveLength(1)
    expect(rows('credit_card_statements')[0]).toMatchObject({
      paid_amount: 300,
      unattributed_paid_amount: 0,
    })
  })
})
