// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { close, execute } from './database.js'
import { getDiagnoseSummary } from './diagnose-command.js'
import { seedMcpFixtureLedger } from './mcp-ledger.sqlite-test-helper.js'
import { parseStrictToolInput } from './tool-input.js'
import { builtInTools } from './tools/index.js'

function run(name: string, input: Record<string, unknown>) {
  const tool = builtInTools.find((tool) => tool.name === name)!
  return tool.execute(parseStrictToolInput(tool.schema, input))
}

beforeAll(() => seedMcpFixtureLedger())
afterEach(() => close())

describe('shareable CLI and MCP tool results', () => {
  it('filters receivables without disclosing payer or search text in redacted output', async () => {
    const payer = 'Synthetic private payer'
    const search = 'Synthetic opaque invoice'
    expect(
      await run('manage-receivable', {
        action: 'create',
        amount: 50,
        dueDate: '2026-05-20',
        payer,
        invoiceReference: search,
        apply: true,
      })
    ).toMatchObject({ success: true })

    const plain = await run('list-receivables', { payer, search })
    const redacted = await run('list-receivables', { payer, search, redacted: true })

    expect(plain).toMatchObject({ count: 1, filters: { payer, search } })
    expect(redacted).toMatchObject({ success: true, count: 1, redacted: true })
    const serialized = JSON.stringify(redacted)
    expect(serialized).not.toContain(payer)
    expect(serialized).not.toContain(search)
  })

  it('keeps duplicate witnesses but hides nested source labels and external IDs', async () => {
    const source = 'SyntheticSensitiveLabel'
    const externalId = 'SyntheticOpaqueId'
    execute(
      `INSERT INTO transactions (id, account_id, type, amount, currency, description, date, source, note)
       VALUES ('dupe-1', 'bank', 'expense', 100, 'USD', 'duplicate', '2026-05-20', $1, $2),
              ('dupe-2', 'bank', 'expense', 100, 'USD', 'duplicate', '2026-05-20', $3, $4)`,
      [source, `externalId=${externalId}`, source, `externalId=${externalId}`]
    )
    const asOf = '2026-05-20'
    const plain = await run('finance-sanity-check', { asOf })
    const redacted = await run('finance-sanity-check', { asOf, redacted: true })

    expect(JSON.stringify(plain)).toContain(source)
    expect(JSON.stringify(plain)).toContain(externalId)
    expect(redacted).toMatchObject({
      findings: expect.arrayContaining([
        expect.objectContaining({
          type: 'duplicate_looking_transactions',
          transactionIds: ['dupe-1', 'dupe-2'],
          duplicateSignals: expect.arrayContaining(['same_external_id']),
        }),
      ]),
    })
    const serialized = JSON.stringify(redacted)
    expect(serialized).not.toContain(source)
    expect(serialized).not.toContain(externalId)
  })
})

it('deep diagnose reports real drift but ignores staged, pending, archived and snapshot-only balances', () => {
  execute(
    `INSERT INTO accounts (id, name, type, account_mode, currency, balance)
     VALUES ('diagnose-source', 'Source', 'checking', 'transactional', 'MXN', -1000),
            ('diagnose-target', 'Target', 'checking', 'transactional', 'MXN', 1001),
            ('diagnose-snapshot', 'Snapshot', 'investment', 'snapshot_only', 'MXN', 12345)`
  )
  execute(
    `INSERT INTO transactions (id, account_id, transfer_to_account_id, type, amount, currency, description, date, status, ledger_treatment, transaction_kind, is_archived)
     VALUES ('diagnose-transfer', 'diagnose-source', 'diagnose-target', 'transfer', 1000, 'MXN', 'Active transfer', '2026-05-20', 'cleared', 'normal', 'standard', 0),
            ('diagnose-staged', 'diagnose-source', NULL, 'expense', 500, 'MXN', 'Staged expense', '2026-05-20', 'posted', 'staged_no_balance_impact', 'standard', 0),
            ('diagnose-pending', 'diagnose-source', NULL, 'expense', 600, 'MXN', 'Pending expense', '2026-05-20', 'pending', 'normal', 'standard', 0),
            ('diagnose-archive', 'diagnose-source', NULL, 'income', 700, 'MXN', 'Archived income', '2026-05-20', 'posted', 'normal', 'standard', 1),
            ('diagnose-mirror', 'diagnose-target', NULL, 'income', 1000, 'MXN', 'Archived mirror', '2026-05-20', 'posted', 'normal', 'archived_transfer_mirror', 1)`
  )

  const balances = getDiagnoseSummary([], true).database.integrity!.balances

  expect(balances).toMatchObject({ ok: false })
  expect(balances.mismatches.filter(({ accountId }) => accountId.startsWith('diagnose-'))).toEqual([
    expect.objectContaining({
      accountId: 'diagnose-target',
      storedBalance: 1001,
      computedBalance: 1000,
      difference: 1,
    }),
  ])
})
