// @vitest-environment node
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const state = vi.hoisted(() => ({ db: null as unknown as Database.Database }))
vi.mock('./database.js', () => ({
  query: (sql: string, params: unknown[] = []) =>
    state.db.prepare(sql.replace(/\$\d+/g, '?')).all(...params),
  execute: (sql: string, params: unknown[] = []) => {
    const result = state.db.prepare(sql.replace(/\$\d+/g, '?')).run(...params)
    return { rowsAffected: result.changes, lastInsertId: Number(result.lastInsertRowid) }
  },
  transaction: (fn: () => unknown) => state.db.transaction(fn).immediate(),
}))

import { importTransactions } from './tools/csv-import.js'
import { addTransactionInputSchema, executeAddTransaction } from './transaction-mutations.js'

let dir: string
let file: string

async function run(input: Record<string, unknown> = {}) {
  return importTransactions.execute(
    importTransactions.schema.parse({ file, account: 'Padded fixture', ...input })
  )
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shikin-csv-plan-'))
  file = join(dir, 'transactions.csv')
  state.db = new Database(':memory:')
  state.db.pragma('foreign_keys = ON')
  runHostedTestMigrations(state.db)
  state.db.exec(`
    INSERT INTO settings (key, value) VALUES ('main_currency', 'USD');
    INSERT INTO accounts (id, name, type, currency, balance)
      VALUES ('bank', 'Canonical fixture', 'checking', 'USD', 10000),
             (' bank ', 'Padded fixture', 'checking', 'USD', 20000);
    DELETE FROM categories;
    INSERT INTO categories (id, name, type) VALUES ('food', 'Food', 'expense');
    UPDATE app_data_state SET database_id = 'csv-parent-baseline', data_revision = 37 WHERE id = 1;
  `)
})

afterEach(() => {
  state.db.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('CSV balance limits', () => {
  const limit = Number.MAX_SAFE_INTEGER

  function fixture(opening: number, amounts: number[]) {
    state.db.prepare("UPDATE accounts SET balance=? WHERE id=' bank '").run(opening)
    writeFileSync(
      file,
      'date,description,amount,externalId\n' +
        amounts
          .map((amount, i) => `2026-05-01,Fixture,${(amount / 100).toFixed(2)},bank-${i}\n`)
          .join('')
    )
  }

  it.each([
    { opening: limit - 2, amounts: [2], final: limit, staged: false },
    { opening: limit, amounts: [-2, 2], final: limit, staged: false },
    { opening: -limit, amounts: [2, -2], final: -limit, staged: false },
    { opening: limit, amounts: [2, -2], final: limit, staged: true },
  ])(
    'applies safe rows in order and skips exact replays (%j)',
    async ({ opening, amounts, final, staged }) => {
      fixture(opening, amounts)
      const options = staged
        ? { ledgerTreatment: 'staged_no_balance_impact', stagingBatchId: 'batch' }
        : {}
      const preview = await run(options)
      expect(preview).toMatchObject({ success: true, summary: { importedRows: amounts.length } })
      expect(preview.applyBlocked).not.toBe(true)
      expect(
        await run({ ...options, apply: true, previewToken: preview.previewToken })
      ).toMatchObject({
        success: true,
        summary: { importedRows: amounts.length },
      })
      expect(state.db.prepare("SELECT balance FROM accounts WHERE id=' bank '").pluck().get()).toBe(
        final
      )
      const after = state.db.serialize()
      const replay = await run(options)
      expect(replay).toMatchObject({
        success: true,
        rows: amounts.map(() => expect.objectContaining({ status: 'idempotent' })),
      })
      expect(replay.applyBlocked).not.toBe(true)
      expect(
        await run({ ...options, apply: true, previewToken: replay.previewToken })
      ).toMatchObject({
        success: true,
        summary: { importedRows: 0, skippedRows: amounts.length },
      })
      expect(state.db.serialize().equals(after)).toBe(true)
    }
  )

  it.each([
    { opening: limit, amounts: [2, -2] },
    { opening: limit, amounts: [1, -1] },
    { opening: limit - 2, amounts: [2, 1] },
    { opening: -limit, amounts: [-2, 2] },
  ])(
    'blocks unsafe intermediate balances in preview and apply (%j)',
    async ({ opening, amounts }) => {
      fixture(opening, amounts)
      const before = state.db.serialize()
      const preview = await run()
      expect(preview).toMatchObject({
        success: true,
        mode: 'preview',
        applyBlocked: true,
        reason: 'unsafe_amount',
        applyRequired: false,
      })
      for (const previewToken of [preview.previewToken, undefined]) {
        expect(await run({ apply: true, previewToken })).toMatchObject({
          success: false,
          message: expect.stringMatching(/safe integer/i),
        })
      }
      expect(state.db.serialize().equals(before)).toBe(true)
    }
  )

  it('keeps the ordinary add guard for a projection that would round', () => {
    fixture(limit, [2])
    const before = state.db.serialize()
    for (const dryRun of [true, false]) {
      const input = addTransactionInputSchema.parse({
        account: 'Padded fixture',
        amount: 0.02,
        type: 'income',
        description: 'Ordinary',
        date: '2026-05-01',
        dryRun,
      })
      expect(() => executeAddTransaction(input)).toThrow(/safe integer centavos/i)
    }
    expect(state.db.serialize().equals(before)).toBe(true)
  })
})

describe('CSV import plan and apply', () => {
  it.each(['account', 'accountId'])('applies CSV postings to the exact supplied %s', async (key) => {
    writeFileSync(file, 'date,description,amount,externalId\n2026-05-13,Purchase,-1.25,xyz\n')
    const input = { account: undefined, [key]: ' bank ' }
    const preview = await run(input)
    expect(await run({ ...input, apply: true, previewToken: preview.previewToken })).toMatchObject({
      success: true,
    })
    expect(state.db.prepare('SELECT id,balance FROM accounts ORDER BY id').all()).toEqual([
      { id: ' bank ', balance: 19875 },
      { id: 'bank', balance: 10000 },
    ])
    expect(state.db.prepare('SELECT account_id,amount FROM transactions').all()).toEqual([
      { account_id: ' bank ', amount: 125 },
    ])
  })

  it('binds preview identities, stored evidence and balance changes to the exact resolved account', async () => {
    writeFileSync(
      file,
      'date,description,amount,type,category,notes,status,currency,source,note,externalId\n' +
        ' 2026-05-01 , Coffee fixture ,-0.10,expense, foo , note fixture ,posted, usd , Row source , workflow note ,  opaque-01  \n' +
        '2026-05-02,Salary fixture,12345.00,income,,,pending,USD,,,\n'
    )
    const before = state.db.serialize()
    const options = { source: ' Bank CSV ', reportingTreatment: 'exclude_from_cashflow' }
    const preview = await run(options)
    expect(preview).toMatchObject({
      success: true,
      mode: 'preview',
      account: { id: ' bank ', currency: 'USD' },
      dataRevision: 37,
      databaseId: 'csv-parent-baseline',
      previewToken: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      summary: { importedRows: 2, skippedRows: 0 },
      rows: [
        {
          lineNumber: 2,
          status: 'create',
          externalId: '  opaque-01  ',
          importFingerprint: expect.stringContaining('"accountId":" bank "'),
        },
        {
          lineNumber: 3,
          status: 'create',
          externalId: null,
          importFingerprint: expect.stringContaining('"accountId":" bank "'),
        },
      ],
    })
    const otherPreview = await run({ ...options, account: 'Canonical fixture' })
    const hashes = (plan: Record<string, unknown>) =>
      (plan.rows as { contentFingerprint: string }[]).map((row) => row.contentFingerprint)
    expect(hashes(preview)).not.toEqual(hashes(otherPreview))
    expect(state.db.serialize().equals(before)).toBe(true)

    expect(
      await run({
        ...options,
        apply: true,
        previewToken: preview.previewToken,
      })
    ).toMatchObject({ success: true, mode: 'reviewed_atomic', dataRevision: 37 })
    expect(
      state.db
        .prepare(
          `SELECT account_id, category_id, type, amount, currency, description, date, notes,
                  status, source, note, ledger_treatment, reporting_treatment, import_external_id
           FROM transactions ORDER BY date`
        )
        .all()
    ).toEqual([
      {
        account_id: ' bank ',
        category_id: 'food',
        type: 'expense',
        amount: 10,
        currency: 'USD',
        description: 'Coffee fixture',
        date: '2026-05-01',
        notes: 'note fixture',
        status: 'posted',
        source: 'Row source',
        note: 'workflow note',
        ledger_treatment: 'normal',
        reporting_treatment: 'exclude_from_cashflow',
        import_external_id: '  opaque-01  ',
      },
      {
        account_id: ' bank ',
        category_id: null,
        type: 'income',
        amount: 1234500,
        currency: 'USD',
        description: 'Salary fixture',
        date: '2026-05-02',
        notes: null,
        status: 'pending',
        source: 'Bank CSV',
        note: null,
        ledger_treatment: 'normal',
        reporting_treatment: 'exclude_from_cashflow',
        import_external_id: null,
      },
    ])
    expect(state.db.prepare('SELECT id, balance FROM accounts ORDER BY id').all()).toEqual([
      { id: ' bank ', balance: 19990 },
      { id: 'bank', balance: 10000 },
    ])
  })

  it('keeps the existing identity and content fingerprints for a standard account ULID', async () => {
    state.db.exec(`
      INSERT INTO accounts (id, name, type, currency, balance)
      VALUES ('01JZAZ7F1GZNRB5D02WYHJ3CYA', 'ULID fixture', 'checking', 'USD', 10000);
    `)
    writeFileSync(
      file,
      'date,description,amount,externalId\n' +
        '2026-05-01,Coffee,-0.10,  bank-row  \n' +
        '2026-05-01,Coffee,-0.10,\n'
    )
    expect(await run({ account: 'ULID fixture' })).toMatchObject({
      success: true,
      // Captured before changing account ID handling, for both identity strategies.
      rows: [
        {
          identityKey: 'sha256:ac29f8dddec7cfc71e7c503cfc2875305c08887b2f1a9857152c2cb7c73b90f5',
          contentFingerprint:
            'sha256:8670296422342c4f86cb42dd6425a250c4647bfe0d62ca89d83106096ce90f42',
        },
        {
          identityKey: 'sha256:5d8908a13cb8f14efe404ff763d6e80f246a442a16581e1079c3d1e840ae0fd1',
          contentFingerprint:
            'sha256:3b940d6e81258c9517ecee6e9cfa8826e94b1684b537064d2e6e4697f449473b',
        },
      ],
    })
  })

  it('checks duplicates against the exact resolved account, not a similarly named ID', async () => {
    state.db.exec(`
      INSERT INTO transactions (
        id, account_id, type, amount, currency, description, date,
        import_source, import_external_id, created_at, updated_at
      ) VALUES
        ('bank-decoy', 'bank', 'expense', 10, 'USD', 'Existing canonical', '2026-05-01',
         'csv-import', 'opaque-id', '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z'),
        ('padded-duplicate', ' bank ', 'expense', 10, 'USD', 'Existing padded', '2026-05-01',
         'csv-import', 'opaque-id', '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z');
      UPDATE app_data_state SET data_revision = 37 WHERE id = 1;
    `)
    writeFileSync(
      file,
      'date,description,amount,externalId\n2026-05-01,Coffee fixture,-0.10,opaque-id\n'
    )
    const before = state.db.serialize()
    const preview = await run()
    expect(preview).toMatchObject({
      success: true,
      account: { id: ' bank ', currency: 'USD' },
      rows: [{ status: 'idempotent', existingTransactionId: 'padded-duplicate' }],
    })
    expect(await run({ apply: true, previewToken: preview.previewToken })).toMatchObject({
      success: true,
      mode: 'reviewed_atomic',
      summary: { importedRows: 0, skippedRows: 1 },
    })
    expect(state.db.serialize().equals(before)).toBe(true)
  })

  it.each([
    ['(-5.00)', /sign/i],
    ['€12.34', /EUR.*USD/i],
    ['1.005', /at most two decimal places/i],
    ['"10,0.25"', /invalid amount/i],
  ])(
    'refuses CSV amount %s on its file line without importing a prefix',
    async (amount, message) => {
      writeFileSync(
        file,
        'date,description,amount,currency\n2026-05-01,Valid,-2.00,USD\n\n' +
          `2026-05-02,Invalid,${amount},USD\n`
      )
      const before = state.db.serialize()
      expect(await run({ apply: true })).toMatchObject({
        success: false,
        reason: 'csv_validation_failed',
        errors: [{ lineNumber: 4, messages: [expect.stringMatching(message)] }],
      })
      expect(state.db.serialize().equals(before)).toBe(true)
    }
  )

  it('preserves valid accounting negatives and grouped decimal amounts', async () => {
    state.db.exec("UPDATE accounts SET currency = 'EUR' WHERE id = ' bank '")
    writeFileSync(
      file,
      'date,description,amount,currency\n' +
        '2026-05-01,European debit,"(€1.234,56)",EUR\n' +
        '2026-05-02,Grouped credit,"€1.234,57",EUR\n'
    )
    expect(await run({ apply: true })).toMatchObject({ success: true })
    expect(
      state.db.prepare('SELECT type, amount, currency FROM transactions ORDER BY date').all()
    ).toEqual([
      { type: 'expense', amount: 123456, currency: 'EUR' },
      { type: 'income', amount: 123457, currency: 'EUR' },
    ])
  })

  it.each([
    { separator: '.', grouped: '$1,234', decimal: '$1,234.56' },
    { separator: ',', grouped: '$1.234', decimal: '$1.234,56' },
  ])(
    'imports grouped integers when decimal separator "$separator" is declared or inferred',
    async ({ separator, grouped, decimal }) => {
      writeFileSync(file, `date,description,amount\n2026-05-01,Grouped,"${grouped}"\n`)
      expect(await run({ apply: true, decimalSeparator: separator })).toMatchObject({
        success: true,
      })
      writeFileSync(
        file,
        `date,description,amount\n2026-05-03,Grouped,"${grouped}"\n2026-05-04,Decimal,"${decimal}"\n`
      )
      expect(await run({ apply: true })).toMatchObject({ success: true })
      expect(state.db.prepare('SELECT amount FROM transactions ORDER BY date').all()).toEqual([
        { amount: 123400 },
        { amount: 123400 },
        { amount: 123456 },
      ])
    }
  )

  it.each([
    ['.', '10.005'],
    [',', '10,005'],
  ])('rejects excess precision under the declared separator %s', async (separator, amount) => {
    writeFileSync(file, `date,description,amount\n2026-05-01,Overprecise,"${amount}"\n`)
    expect(await run({ apply: true, decimalSeparator: separator })).toMatchObject({
      success: false,
      errors: [{ lineNumber: 2, messages: [expect.stringMatching(/at most two decimal places/i)] }],
    })
    expect(state.db.prepare('SELECT amount FROM transactions').all()).toEqual([])
  })

  it('explains an unresolved separator and refuses the whole CSV', async () => {
    writeFileSync(
      file,
      'date,description,amount\n2026-05-01,Whole,20\n\n2026-05-02,Ambiguous,"$1,234"\n'
    )
    const before = state.db.serialize()
    expect(await run({ apply: true })).toMatchObject({
      success: false,
      errors: [
        {
          lineNumber: 4,
          messages: [
            expect.stringMatching(/line 4.*1,234.*thousands.*decimals.*decimalSeparator/i),
          ],
        },
      ],
    })
    expect(state.db.serialize().equals(before)).toBe(true)
  })

  it('refuses contradictory decimal formats before importing any row', async () => {
    writeFileSync(
      file,
      'date,description,amount\n2026-05-01,Point,"1,234.56"\n\n2026-05-02,Comma,"1.234,56"\n'
    )
    const before = state.db.serialize()
    expect(await run({ apply: true })).toMatchObject({
      success: false,
      errors: [
        { lineNumber: 4, messages: [expect.stringMatching(/line 4.*line 2.*one.*separator/i)] },
      ],
    })
    expect(state.db.serialize().equals(before)).toBe(true)
  })

  it('binds the declared decimal separator to the preview token', async () => {
    writeFileSync(file, 'date,description,amount\n2026-05-01,Whole,20\n')
    const preview = await run({ decimalSeparator: '.' })
    expect(preview).toMatchObject({ success: true, previewToken: expect.any(String) })
    expect(
      await run({ apply: true, decimalSeparator: ',', previewToken: preview.previewToken })
    ).toMatchObject({ success: false, reason: 'import_preview_stale_or_apply_failed' })
    expect(state.db.prepare('SELECT amount FROM transactions').all()).toEqual([])
  })

  it.each([false, true])(
    'refuses a currency change during file read (reviewed=%s)',
    async (reviewed) => {
      writeFileSync(file, 'date,description,amount,currency\n2026-05-01,Deposit,20.00,USD\n')
      const review = reviewed ? { previewToken: (await run()).previewToken } : {}
      const applying = run({ apply: true, ...review })
      state.db.exec("UPDATE accounts SET currency = 'EUR' WHERE id = ' bank '")
      const afterCurrencyChange = state.db.serialize()
      expect(await applying).toMatchObject({
        success: false,
        message: expect.stringMatching(/currency.*USD.*EUR/i),
      })
      expect(state.db.serialize().equals(afterCurrencyChange)).toBe(true)
    }
  )
})
