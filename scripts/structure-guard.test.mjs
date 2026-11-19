// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

const read = (file) => readFileSync(file, 'utf8')
const config = JSON.parse(read('.fallowrc.json'))
const snapshotPage = 'src/pages/settings.tsx'
const frozenAdapterUsers = [
  'src/components/accounts/use-account-history-batch.ts',
  'src/components/dashboard/use-overview-account-comparison.ts',
  'src/components/transactions/transaction-form.tsx',
  'src/pages/bill-calendar.tsx',
  'src/pages/forecast.tsx',
  snapshotPage,
]
const adapterUsers = config.boundaries.zones.find(({ name }) => name === 'ui-adapter-users').patterns
const queryBuilder = 'src/components/accounts/account-history-batch.ts'

it('runs the structure guard as the last check', () => {
  expect(JSON.parse(read('package.json')).scripts.check.split('&&').at(-1).trim()).toBe('pnpm check:structure')
})

it('rejects cycles even when every edge is erased by the compiler', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'shikin-type-cycle-'))
  try {
    writeFileSync(path.join(cwd, 'tsconfig.json'), '{"compilerOptions":{"moduleResolution":"bundler"}}')
    writeFileSync(path.join(cwd, 'a.ts'), "import type { B } from './b.js'; export type A = { b: B }")
    writeFileSync(path.join(cwd, 'b.ts'), "import type { A } from './a.js'; export type B = { a: A }")
    const result = spawnSync(process.execPath, [path.resolve('scripts/structure-guard.mjs')], { cwd, encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('Circular dependency: a.ts → b.ts → a.ts')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

it('allows only remaining direct UI adapter users, and only snapshot operations in Settings', () => {
  for (const file of adapterUsers) {
    expect(frozenAdapterUsers, file).toContain(file)
    const ast = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true)
    const imports = []
    function visit(node) {
      if (ts.isStringLiteralLike(node)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), node.text))
        if (/^(?:@|src)\/lib\/database(?:\.[jt]s)?$/.test(node.text.startsWith('.') ? target : node.text)) {
          imports.push(node.parent)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(ast)
    expect(imports.length, `Remove fixed adapter exception: ${file}`).toBeGreaterThan(0)
    if (file === snapshotPage) {
      for (const node of imports) {
        expect(ts.isImportDeclaration(node), file).toBe(true)
        const { importClause } = node
        expect(importClause?.name, file).toBeUndefined()
        expect(importClause?.namedBindings?.elements?.length, file).toBeGreaterThan(0)
        for (const binding of importClause.namedBindings.elements) {
          expect(['exportDatabaseSnapshot', 'importDatabaseSnapshot'], file).toContain((binding.propertyName ?? binding.name).text)
        }
      }
    }
  }
})

// Fallow checks imports, not inline SQL. Scan syntax nodes rather than comments or JSX prose.
const sqlStart = /^\s*(?:SELECT\s+(?:[\s\S]+?\bFROM\b|[\d*?('"]|\w+\s*\(|NULL\b|CURRENT_\w+)|WITH\s+(?:RECURSIVE\s+)?\w+\s+AS\s*\(|(?:INSERT(?:\s+OR\s+\w+)?|REPLACE)\s+INTO\b|UPDATE\s+\S+\s+SET\b|DELETE\s+FROM\b|(?:CREATE|DROP|ALTER)\s+(?:TABLE|INDEX|VIEW|TRIGGER)\b|PRAGMA\s+\w+)/i
function containsSql(file, source, allowBuilder = false) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.text
      if (['query', 'execute', 'prepare'].includes(name)) return true
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
      if (allowBuilder && ts.isTemplateHead(node) && ts.isPropertyAssignment(node.parent.parent) &&
          node.parent.parent.name.getText(ast) === 'sql') return false
      return sqlStart.test(node.text) ||
        /^(?:@tauri-apps\/plugin-sql|better-sqlite3|node:sqlite)$/.test(node.text) ||
        /\/api\/db\/(?:query|execute|transaction)\b/.test(node.text)
    }
    return ts.forEachChild(node, visit) || undefined
  }
  return Boolean(visit(ast))
}

it('recognizes SQL literals and interpolated queries without treating labels or comments as SQL', () => {
  for (const source of ['run("select 1")', 'run(`SELECT * FROM ${table}`)', 'run("delete from t")', 'db.execute(statement)']) {
    expect(containsSql('sample.ts', source), source).toBe(true)
  }
  expect(containsSql('sample.tsx', '// SELECT * FROM x\nconst label = "Select an account"')).toBe(false)
})

it('keeps SQL out of new UI code', () => {
  const exceptions = new Set(adapterUsers.filter((file) => file !== snapshotPage))
  const violations = []
  const files = ts.sys.readDirectory('src', ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs'],
    ['**/__tests__/**', '**/*.test.*', '**/*.spec.*'], ['pages/**/*', 'components/**/*'])
  for (const file of files) {
    // The pure batch builder may return a SQL template in its `sql` property, not execute it.
    if (!exceptions.has(file) && containsSql(file, read(file), file === queryBuilder)) violations.push(file)
  }
  expect(violations, 'Inline SQL belongs in a data service').toEqual([])
  expect(containsSql(queryBuilder, read(queryBuilder)), `Remove fixed SQL builder exception: ${queryBuilder}`).toBe(true)
})
