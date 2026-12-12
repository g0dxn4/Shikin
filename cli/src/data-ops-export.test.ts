// @vitest-environment node
import Database from 'better-sqlite3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runHostedTestMigrations } from './backend-foundation-test-schema.js'

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }))

vi.mock('./database.js', () => ({
  query: mockQuery,
  execute: vi.fn(),
  transaction: <T>(callback: () => T): T => callback(),
  backupDatabase: vi.fn(),
  restoreDatabase: vi.fn(),
}))

vi.mock('./ulid.js', () => ({ generateId: () => 'test-id' }))

import { exportData } from './tools/export-data'

describe('export-data import provenance redaction', () => {
  beforeEach(() => mockQuery.mockReset())

  it('redacts canonical identity material, opaque external IDs, and original-row JSON only in redacted exports', async () => {
    const sensitiveDescription = 'SENTINEL private medical purchase'
    const opaqueExternalId = 'SENTINEL-OPAQUE-BANK-ID'
    const importFingerprint = JSON.stringify({
      version: 1,
      description: sensitiveDescription,
      externalId: opaqueExternalId,
    })
    const transaction = {
      id: 'tx-1',
      description: sensitiveDescription,
      import_source: 'statement:ofx',
      import_external_id: opaqueExternalId,
      import_fingerprint: importFingerprint,
      import_content_fingerprint: 'sha256:opaque-content-hash',
    }
    const originalRowJson = JSON.stringify({ description: sensitiveDescription })

    mockQuery.mockImplementation((sql?: string) => {
      if (sql?.includes('FROM transactions ')) return [transaction]
      if (sql?.includes('FROM audit_log ')) {
        return [{ id: 'audit-1', before_json: originalRowJson, after_json: originalRowJson }]
      }
      return []
    })

    const unredacted = await exportData.execute(
      exportData.schema.parse({ format: 'json', redacted: false })
    )
    expect(unredacted.data.transactions[0]).toMatchObject(transaction)
    expect(unredacted.data.audit_log[0]).toMatchObject({
      before_json: originalRowJson,
      after_json: originalRowJson,
    })

    const redacted = await exportData.execute(
      exportData.schema.parse({ format: 'json', redacted: true })
    )
    expect(redacted.data.transactions[0]).toMatchObject({
      description: '[REDACTED]',
      import_source: '[REDACTED]',
      import_external_id: '[REDACTED]',
      import_fingerprint: '[REDACTED]',
      import_content_fingerprint: 'sha256:opaque-content-hash',
    })
    expect(redacted.data.audit_log[0]).toMatchObject({
      before_json: '[REDACTED]',
      after_json: '[REDACTED]',
    })
    expect(JSON.stringify(redacted)).not.toContain(sensitiveDescription)
    expect(JSON.stringify(redacted)).not.toContain(opaqueExternalId)
  })

  it('includes deterministic dated FX history/evidence and source denominations without numeric rate coercion', async () => {
    const rate = {
      id: 'rate',
      from_currency: 'USD',
      to_currency: 'MXN',
      rate_decimal: '17.000000000000000001',
      effective_from: '2025-09-14',
      supersedes_rate_id: null,
      source_note: 'private transcription note',
      created_at: '2025-09-14T00:00:00Z',
    }
    const evidence = {
      id: 'fx',
      original_transaction_id: 'deleted',
      original_account_id: 'old-account',
      rate_decimal: rate.rate_decimal,
      account_balance_delta_centavos: -1700,
    }
    mockQuery.mockImplementation((sql?: string) => {
      if (sql?.includes('FROM manual_exchange_rates ')) return [rate]
      if (sql?.includes('FROM transaction_fx_evidence ')) return [evidence]
      if (sql?.includes('FROM budgets ') || sql?.includes('FROM goals '))
        return [{ id: 'denominated', currency: 'USD' }]
      return []
    })
    const result = await exportData.execute(
      exportData.schema.parse({ format: 'json', redacted: false })
    )
    expect(result.data.manual_exchange_rates).toEqual([rate])
    expect(result.data.transaction_fx_evidence).toEqual([evidence])
    for (const table of ['budgets', 'goals'])
      expect(result.data[table]).toEqual([{ id: 'denominated', currency: 'USD' }])
    expect(
      mockQuery.mock.calls.some(([sql]) =>
        sql.includes(
          'FROM manual_exchange_rates ORDER BY effective_from ASC, created_at ASC, id ASC'
        )
      )
    ).toBe(true)
    const redacted = await exportData.execute(
      exportData.schema.parse({ format: 'json', redacted: true })
    )
    expect(redacted.data.manual_exchange_rates[0]).toMatchObject({
      rate_decimal: rate.rate_decimal,
      source_note: '[REDACTED]',
    })
  })
})

it('exports deterministic custom roots, immutable revisions and pinned assignment identity', async () => {
  const root = {
    id: 'type',
    current_revision_id: 'v2',
    archived: 1,
    created_at: 'original',
    updated_at: 'archived',
  }
  const revisions = [
    {
      id: 'v1',
      type_id: 'type',
      version: 1,
      name: 'Support',
      financial_treatment: 'other_income',
      created_at: 'original',
    },
    {
      id: 'v2',
      type_id: 'type',
      version: 2,
      name: 'New meaning',
      financial_treatment: 'earned_income',
      created_at: 'later',
    },
  ]
  const assignment = {
    id: 'c',
    transaction_id: 't',
    split_id: null,
    role: 'other_income',
    referenced_purchase_id: null,
    type_revision_id: 'v1',
    created_at: 'original',
    updated_at: 'original',
  }
  mockQuery.mockImplementation((sql?: string) => {
    if (sql?.includes('FROM classification_types ')) {
      expect(sql).toContain('ORDER BY id ASC')
      return [root]
    }
    if (sql?.includes('FROM classification_type_revisions ')) {
      expect(sql).toContain('ORDER BY type_id ASC, version ASC, id ASC')
      return revisions
    }
    if (sql?.includes('FROM transaction_consumption_classifications ')) {
      expect(sql).toContain('type_revision_id')
      return [assignment]
    }
    return []
  })
  const exported = await exportData.execute(
    exportData.schema.parse({ format: 'json', redacted: false })
  )
  expect(exported.data.classification_types).toEqual([root])
  expect(exported.data.classification_type_revisions).toEqual(revisions)
  expect(exported.data.transaction_consumption_classifications).toEqual([assignment])
})

it('exports budget scope and basis with their original denomination', async () => {
  const budget = {
    id: 'plan',
    currency: 'MXN',
    category_id: null,
    scope_json: '{"categoryIds":["deleted-category"],"tags":["essential"]}',
    basis: 'net_consumption',
    amount: 12345,
  }
  mockQuery.mockImplementation((sql?: string) => {
    if (sql?.includes('FROM budgets ')) {
      expect(sql).toContain('scope_json')
      expect(sql).toContain('basis')
      return [budget]
    }
    return []
  })
  const exported = await exportData.execute(
    exportData.schema.parse({ format: 'json', redacted: false })
  )
  expect(exported.data.budgets).toEqual([budget])
})

it('exports active and overridden budget definitions in deterministic order', async () => {
  const db = new Database(':memory:')
  try {
    runHostedTestMigrations(db)
    db.exec(`
      INSERT INTO budgets (id, name, amount, period, currency)
      VALUES ('a-budget', 'First', 4000, 'monthly', 'MXN'), ('b-budget', 'Second', 5000, 'monthly', 'USD');
      INSERT INTO budget_revisions
        (id, budget_id, superseded_on, amount, currency, period, basis, scope_json,
         category_id, origin, recorded_at, overridden_at, override_audit_id)
      VALUES
        ('b-row', 'b-budget', '2025-01-01', 2500, 'USD', 'monthly', 'gross_cashflow', '{}',
         NULL, 'recorded', '2025-01-01T00:00:00.000Z', NULL, NULL),
        ('a-active', 'a-budget', '2025-02-01', 3000, 'MXN', 'monthly', 'gross_cashflow', '{}',
         NULL, 'recorded', '2025-02-01T00:00:00.000Z', NULL, NULL),
        ('a-overridden', 'a-budget', '2025-02-01', 2000, 'EUR', 'yearly', 'net_consumption',
         '{"tags":["PRIVATE-HISTORY"]}', 'deleted-category', 'upgrade_baseline', '2025-02-01T00:00:00.000Z',
         '2025-02-01T10:00:00.000Z', 'audit-id'),
        ('a-earlier', 'a-budget', '2025-01-01', 1000, 'CAD', 'weekly', 'gross_cashflow', '{}',
         NULL, 'recorded', '2025-01-01T00:00:00.000Z', NULL, NULL);
    `)
    mockQuery.mockImplementation((sql: string) => db.prepare(sql).all())
    const json = await exportData.execute(exportData.schema.parse({ format: 'json' }))
    expect(json.data.budget_revisions.map(({ id }: { id: string }) => id)).toEqual([
      'a-earlier',
      'a-active',
      'a-overridden',
      'b-row',
    ])
    expect(json.data.budget_revisions[2]).toEqual({
      id: 'a-overridden',
      budget_id: 'a-budget',
      superseded_on: '2025-02-01',
      amount: 2000,
      currency: 'EUR',
      period: 'yearly',
      basis: 'net_consumption',
      scope_json: '{"tags":["PRIVATE-HISTORY"]}',
      category_id: 'deleted-category',
      origin: 'upgrade_baseline',
      recorded_at: '2025-02-01T00:00:00.000Z',
      overridden_at: '2025-02-01T10:00:00.000Z',
      override_audit_id: 'audit-id',
    })
    for (const format of ['csv', 'markdown'] as const) {
      const plain = await exportData.execute(exportData.schema.parse({ format, redacted: false }))
      const hidden = await exportData.execute(exportData.schema.parse({ format, redacted: true }))
      const text = format === 'csv' ? hidden.files.budget_revisions : hidden.content
      expect(JSON.stringify(plain)).toContain('PRIVATE-HISTORY')
      expect(text).not.toContain('PRIVATE-HISTORY')
      expect(text).toContain('[REDACTED]')
      expect(text).toContain('audit-id')
    }
  } finally {
    db.close()
  }
})

it('redacts budget scope JSON in every export format while retaining unredacted scope and numeric fields', async () => {
  const include = 'SENTINEL-INCLUDE-PRIVATE-THERAPY'
  const exclude = 'SENTINEL-EXCLUDE-PRIVATE-DEBT'
  const budget = {
    id: 'private-plan',
    currency: 'MXN',
    category_id: 'food',
    basis: 'net_consumption',
    amount: 10000,
    scope_json: JSON.stringify({
      accountIds: ['bank'],
      categoryIds: ['food'],
      tags: [include],
      excludeTags: [exclude],
    }),
  }
  mockQuery.mockImplementation((sql?: string) => (sql?.includes('FROM budgets ') ? [budget] : []))
  for (const format of ['json', 'csv', 'markdown'] as const) {
    const plain = await exportData.execute(exportData.schema.parse({ format, redacted: false }))
    const hidden = await exportData.execute(exportData.schema.parse({ format, redacted: true }))
    for (const label of [include, exclude]) {
      expect(JSON.stringify(plain)).toContain(label)
      expect(JSON.stringify(hidden)).not.toContain(label)
    }
    if (format === 'json') {
      expect(plain.data.budgets).toEqual([budget])
      expect(hidden.data.budgets).toEqual([{ ...budget, scope_json: '[REDACTED]' }])
    } else if (format === 'csv') {
      expect(hidden.files.budgets).toContain('[REDACTED]')
      expect(hidden.files.budgets).toContain('10000')
    } else {
      expect(hidden.content).toContain('[REDACTED]')
      expect(hidden.content).toContain('10000')
    }
  }
})
