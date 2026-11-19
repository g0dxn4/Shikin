// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { classifyBridgeStatement } from './data-server-sql-guard.mjs'

describe('classifyBridgeStatement', () => {
  it.each([
    'SELECT 1',
    'select 1 as ok',
    '  \n\tSELECT 1',
    '-- leading note\nSELECT 1',
    '/* leading note */ SELECT 1',
    'SELECT(1)',
    "SELECT name FROM sqlite_master WHERE type = 'table'",
    'INSERT INTO categories (id, name) VALUES (?, ?)',
    'UPDATE accounts SET balance = ? WHERE id = ?',
    'DELETE FROM accounts WHERE id = ?',
    'REPLACE INTO settings (key, value) VALUES (?, ?)',
    'WITH x AS (SELECT 1) SELECT * FROM x',
    'WITH x AS (SELECT 1) DELETE FROM accounts WHERE id IN (SELECT * FROM x)',
    'PRAGMA table_info(accounts)',
    'pragma TABLE_INFO ( accounts ) ;',
    'PRAGMA main.table_info("accounts")',
    'PRAGMA "main".table_info("weird ""name""")',
    'PRAGMA table_info(accounts);\n',
    'ALTER TABLE accounts ADD COLUMN is_primary INTEGER',
    'ALTER TABLE accounts ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0',
    'alter table main."accounts" add column credit_limit INTEGER',
  ])('allows %j', (sql) => {
    expect(classifyBridgeStatement(sql)).toEqual({ allowed: true })
  })

  it.each([
    ["ATTACH '/tmp/x.db' AS x", 'ATTACH'],
    ["attach '/tmp/x.db' as x", 'ATTACH'],
    ["/**/ATTACH '/tmp/x.db' AS x", 'ATTACH'],
    ["--x\nATTACH '/tmp/x.db' AS x", 'ATTACH'],
    ["/* a */ -- b\n /* c */ ATTACH '/tmp/x.db' AS x", 'ATTACH'],
    ['DETACH x', 'DETACH'],
    ['VACUUM', 'VACUUM'],
    ["VACUUM INTO 'f'", 'VACUUM'],
    ["EXPLAIN ATTACH '/tmp/x.db' AS x", 'EXPLAIN'],
    ['EXPLAIN QUERY PLAN SELECT 1', 'EXPLAIN'],
    ['CREATE TABLE x (id INTEGER)', 'CREATE'],
    ['DROP TABLE accounts', 'DROP'],
    ['REINDEX', 'REINDEX'],
    ['ANALYZE', 'ANALYZE'],
    ['BEGIN', 'BEGIN'],
    ['BEGIN IMMEDIATE', 'BEGIN'],
    ['COMMIT', 'COMMIT'],
    ['END', 'END'],
    ['ROLLBACK', 'ROLLBACK'],
    ['SAVEPOINT s', 'SAVEPOINT'],
    ['RELEASE s', 'RELEASE'],
  ])('refuses %j naming %s', (sql, kind) => {
    const verdict = classifyBridgeStatement(sql)
    expect(verdict.allowed).toBe(false)
    expect(verdict.reason).toContain(`${kind} statements are not allowed`)
  })

  it.each([
    "PRAGMA table_info(accounts); ATTACH '/tmp/x.db' AS x",
    'PRAGMA table_info(accounts) x',
    "PRAGMA table_info('accounts')",
    'PRAGMA table_info()',
    'PRAGMA table_info(accounts',
    'PRAGMA writable_schema=1',
    'PRAGMA writable_schema = ON',
    'PRAGMA foreign_keys = OFF',
    'PRAGMA journal_mode',
    'PRAGMA temp.table_info(accounts)',
    'PRAGMA other.table_info(accounts)',
    'PRAGMA table_xinfo(accounts)',
  ])('refuses PRAGMA shape %j', (sql) => {
    expect(classifyBridgeStatement(sql)).toEqual({
      allowed: false,
      reason: 'Bridge SQL refused: only PRAGMA table_info(<table>) is allowed.',
    })
  })

  it.each([
    'ALTER TABLE accounts RENAME TO x',
    'ALTER TABLE accounts RENAME COLUMN name TO x',
    'ALTER TABLE accounts DROP COLUMN name',
    'ALTER TABLE accounts ADD is_primary INTEGER',
    'ALTER TABLE ADD COLUMN x INTEGER',
    'ALTER INDEX x ADD COLUMN y',
  ])('refuses ALTER shape %j', (sql) => {
    expect(classifyBridgeStatement(sql)).toEqual({
      allowed: false,
      reason: 'Bridge SQL refused: only ALTER TABLE <table> ADD COLUMN is allowed.',
    })
  })

  it.each([
    ['BOM', "\uFEFFATTACH '/tmp/x.db' AS x"],
    ['zero-width space', "\u200BATTACH '/tmp/x.db' AS x"],
    ['no-break space', "\u00A0ATTACH '/tmp/x.db' AS x"],
    ['line separator', "\u2028ATTACH '/tmp/x.db' AS x"],
    ['vertical tab', "\vATTACH '/tmp/x.db' AS x"],
    ['BOM before SELECT', '\uFEFFSELECT 1'],
    ['keyword glued to identifier characters', 'SELECTx'],
    ['keyword glued to non-ASCII', 'SELECT\u00A01'],
    ['leading punctuation', '(SELECT 1)'],
    ['leading string', "'SELECT'"],
    ['leading quoted identifier', '"SELECT" 1'],
    ['arbitrary word', 'secret_token_value 1'],
  ])('refuses %s as an unrecognized kind', (_label, sql) => {
    expect(classifyBridgeStatement(sql)).toEqual({
      allowed: false,
      reason: 'Bridge SQL refused: unrecognized statement kind.',
    })
  })

  it.each([
    "/* never closed ATTACH '/tmp/x.db' AS x",
    '/* closed */ /* never closed SELECT 1',
    'PRAGMA table_info("accounts',
  ])('refuses unterminated comments or quotes in %j', (sql) => {
    expect(classifyBridgeStatement(sql)).toEqual({
      allowed: false,
      reason: 'Bridge SQL refused: the statement contains an unterminated comment or quoted text.',
    })
  })

  it.each([
    ['', 'the statement is empty.'],
    ['   -- only a comment', 'the statement is empty.'],
    ['/* only a comment */', 'the statement is empty.'],
    [undefined, 'SQL must be a string.'],
    [42, 'SQL must be a string.'],
  ])('refuses %j', (sql, reason) => {
    expect(classifyBridgeStatement(sql)).toEqual({
      allowed: false,
      reason: `Bridge SQL refused: ${reason}`,
    })
  })

  it('never echoes caller SQL in the refusal', () => {
    const sql = "ATTACH '/home/someone/secret-path.sqlite' AS leaked"
    const verdict = classifyBridgeStatement(sql)
    expect(verdict.allowed).toBe(false)
    expect(verdict.reason).not.toContain('secret-path')
    expect(verdict.reason).not.toContain('leaked')
  })
})
