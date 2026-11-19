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
    "INSERT INTO notes (body) VALUES ('SELECT * FROM pragma_optimize; sqlite_stat1')",
    "SELECT 'ran pragma_optimize today' AS label -- pragma_optimize\n",
    "SELECT ' pragma_optimize', 'pragma_optimize ', 'pragma_', 'sqlite_stat1 ', 'sqlite_stat5'",
    "SELECT x'707261676d615f'",
    'SELECT 1 /* "pragma_optimize" [sqlite_stat1] */',
    'SELECT my_pragma_value, sqlite_stat FROM accounts',
    'PRAGMA table_info(accounts)',
    'pragma TABLE_INFO ( accounts ) ;',
    'PRAGMA main.table_info("accounts")',
    'PRAGMA "main".table_info([Accounts])',
    'PRAGMA table_info(accounts);\n',
    'ALTER TABLE accounts ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0',
    'alter table main."accounts"\n  add column `is_primary` integer not null default 0 ;',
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
    'PRAGMA table_info(transactions)',
    'PRAGMA table_info(_migrations)',
    'PRAGMA table_info()',
    'PRAGMA table_info(accounts',
    'PRAGMA writable_schema=1',
    'PRAGMA writable_schema = ON',
    'PRAGMA foreign_keys = OFF',
    'PRAGMA journal_mode',
    'PRAGMA optimize',
    'PRAGMA temp.table_info(accounts)',
    'PRAGMA other.table_info(accounts)',
    'PRAGMA table_xinfo(accounts)',
  ])('refuses PRAGMA shape %j', (sql) => {
    expect(classifyBridgeStatement(sql)).toEqual({
      allowed: false,
      reason: 'Bridge SQL refused: only PRAGMA table_info(accounts) is allowed.',
    })
  })

  it.each([
    'ALTER TABLE accounts RENAME TO x',
    'ALTER TABLE accounts RENAME COLUMN name TO x',
    'ALTER TABLE accounts DROP COLUMN name',
    'ALTER TABLE accounts ADD is_primary INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE accounts ADD COLUMN is_primary INTEGER',
    'ALTER TABLE accounts ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 1',
    'ALTER TABLE accounts ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0 CHECK (0)',
    "ALTER TABLE transactions ADD COLUMN zz TEXT CHECK (date < '2026-12-01')",
    'ALTER TABLE _migrations ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE accounts ADD COLUMN credit_limit INTEGER',
    'ALTER TABLE temp.accounts ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE ADD COLUMN x INTEGER',
    'ALTER INDEX x ADD COLUMN y',
  ])('refuses ALTER shape %j', (sql) => {
    expect(classifyBridgeStatement(sql)).toEqual({
      allowed: false,
      reason: 'Bridge SQL refused: only the accounts.is_primary ADD COLUMN migration is allowed.',
    })
  })

  it.each([
    'SELECT * FROM pragma_optimize',
    'SELECT * FROM pragma_optimize(0x10002)',
    'select * from PRAGMA_OPTIMIZE',
    'SELECT * FROM main.pragma_optimize',
    'SELECT * FROM "pragma_optimize"',
    'SELECT * FROM [pragma_optimize]',
    'SELECT * FROM `pragma_optimize`',
    'SELECT name FROM pragma_table_info(?)',
    'WITH x AS (SELECT * FROM pragma_optimize) SELECT * FROM x',
    'INSERT INTO settings (key, value) SELECT name, 1 FROM pragma_database_list',
    "SELECT * FROM 'pragma_optimize'",
    "SELECT * FROM main.'pragma_optimize'",
    "SELECT * FROM 'main'.'PRAGMA_OPTIMIZE'",
    "SELECT * FROM 'pragma_optimize'(0x10002)",
    "SELECT * FROM accounts, 'pragma_optimize'",
    "SELECT 'pragma_optimize'",
  ])('refuses table-valued pragma function in %j', (sql) => {
    expect(classifyBridgeStatement(sql)).toEqual({
      allowed: false,
      reason: 'Bridge SQL refused: table-valued PRAGMA functions are not allowed.',
    })
  })

  it.each([
    "INSERT INTO sqlite_stat1 VALUES ('accounts', NULL, '1000000')",
    "UPDATE main.sqlite_stat1 SET stat = '1'",
    'DELETE FROM "SQLITE_STAT4"',
    'SELECT * FROM sqlite_stat2',
    'REPLACE INTO [sqlite_stat3] VALUES (1)',
    "INSERT INTO 'sqlite_stat1' VALUES ('accounts', NULL, '1')",
    "DELETE FROM main.'SQLITE_STAT4'",
  ])('refuses statistics table reference in %j', (sql) => {
    expect(classifyBridgeStatement(sql)).toEqual({
      allowed: false,
      reason: 'Bridge SQL refused: SQLite statistics tables are not allowed.',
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
