// Statement allowlist for SQL received over the data-server bridge
// (/api/db/query and /api/db/execute). Server-side migrations and maintenance
// use the database directly and never pass through here.
//
// Checking only the leading statement is sound because better-sqlite3's
// prepare() refuses SQL containing more than one statement.

// Data statements the app sends. WITH can only lead into SELECT, INSERT,
// UPDATE, DELETE or REPLACE.
const DATA_KEYWORDS = new Set(['SELECT', 'WITH', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE'])

// Statement kinds named in refusals. Anything else is reported as unrecognized
// so the refusal never echoes caller-supplied text.
const KNOWN_REFUSED_KEYWORDS = new Set([
  'ANALYZE',
  'ATTACH',
  'BEGIN',
  'COMMIT',
  'CREATE',
  'DETACH',
  'DROP',
  'END',
  'EXPLAIN',
  'REINDEX',
  'RELEASE',
  'ROLLBACK',
  'SAVEPOINT',
  'VACUUM',
  'VALUES',
])

const keywordPart = (value) => ({ kind: 'keyword', value })
const namePart = (value) => ({ kind: 'name', value })
const punctPart = (value) => ({ kind: 'punct', value })
const OPTIONAL_MAIN = { kind: 'optionalMain' }

// The only schema statements the app sends (src/stores/account-store.ts,
// ensurePrimaryAccountColumn). Each may end with one semicolon.
const PRAGMA_TABLE_INFO_ACCOUNTS = [
  keywordPart('PRAGMA'),
  OPTIONAL_MAIN,
  keywordPart('TABLE_INFO'),
  punctPart('('),
  namePart('accounts'),
  punctPart(')'),
]
const ADD_ACCOUNTS_IS_PRIMARY = [
  keywordPart('ALTER'),
  keywordPart('TABLE'),
  OPTIONAL_MAIN,
  namePart('accounts'),
  keywordPart('ADD'),
  keywordPart('COLUMN'),
  namePart('is_primary'),
  keywordPart('INTEGER'),
  keywordPart('NOT'),
  keywordPart('NULL'),
  keywordPart('DEFAULT'),
  punctPart('0'),
]

// SQLite's tokenizer treats only these as whitespace; BOM, NBSP, zero-width and
// other non-ASCII characters are identifier characters to SQLite.
function isSqlWhitespace(char) {
  return char === ' ' || char === '\t' || char === '\n' || char === '\f' || char === '\r'
}

function isIdentifierChar(char) {
  return /[A-Za-z0-9_$]/.test(char) || char.charCodeAt(0) >= 0x80
}

function isIdentifierStart(char) {
  return /[A-Za-z_]/.test(char) || char.charCodeAt(0) >= 0x80
}

class UnterminatedSqlError extends Error {}

/**
 * Splits SQL into words, quoted identifiers, strings and single punctuation
 * characters, skipping whitespace and comments. Throws UnterminatedSqlError for
 * an unterminated comment, quoted identifier or string.
 */
function tokenize(sql) {
  const tokens = []
  let index = 0

  while (index < sql.length) {
    const char = sql[index]

    if (isSqlWhitespace(char)) {
      index += 1
      continue
    }

    if (char === '-' && sql[index + 1] === '-') {
      const lineEnd = sql.indexOf('\n', index + 2)
      index = lineEnd === -1 ? sql.length : lineEnd + 1
      continue
    }

    if (char === '/' && sql[index + 1] === '*') {
      const commentEnd = sql.indexOf('*/', index + 2)
      if (commentEnd === -1) throw new UnterminatedSqlError('Unterminated comment')
      index = commentEnd + 2
      continue
    }

    if (isIdentifierStart(char)) {
      let end = index + 1
      while (end < sql.length && isIdentifierChar(sql[end])) end += 1
      tokens.push({ kind: 'word', value: sql.slice(index, end) })
      index = end
      continue
    }

    const closingQuote = { '"': '"', '`': '`', '[': ']', "'": "'" }[char]
    if (closingQuote) {
      // Doubled quotes escape themselves; brackets have no escape.
      const escapes = closingQuote !== ']'
      let end = index + 1
      for (;;) {
        end = sql.indexOf(closingQuote, end)
        if (end === -1) throw new UnterminatedSqlError('Unterminated quoted text')
        if (escapes && sql[end + 1] === closingQuote) {
          end += 2
          continue
        }
        break
      }
      const raw = sql.slice(index + 1, end)
      tokens.push({
        kind: char === "'" ? 'string' : 'quoted',
        value: escapes ? raw.replaceAll(closingQuote + closingQuote, closingQuote) : raw,
      })
      index = end + 1
      continue
    }

    tokens.push({ kind: 'punct', value: char })
    index += 1
  }

  return tokens
}

function isKeyword(token, keyword) {
  return token?.kind === 'word' && token.value.toUpperCase() === keyword
}

function isPunct(token, value) {
  return token?.kind === 'punct' && token.value === value
}

function isIdentifier(token) {
  return token?.kind === 'word' || token?.kind === 'quoted'
}

/** Consumes an optional `main.` schema prefix and returns the next index. */
function skipMainSchema(tokens, index) {
  const schema = tokens[index]
  const isMain = isIdentifier(schema) && schema.value.toLowerCase() === 'main'
  return isMain && isPunct(tokens[index + 1], '.') ? index + 2 : index
}

/** Keywords and names match case-insensitively; names may be quoted. */
function matchesShape(tokens, shape) {
  let index = 0
  for (const part of shape) {
    if (part === OPTIONAL_MAIN) {
      index = skipMainSchema(tokens, index)
      continue
    }
    const token = tokens[index]
    const matches =
      part.kind === 'keyword'
        ? isKeyword(token, part.value)
        : part.kind === 'name'
          ? isIdentifier(token) && token.value.toLowerCase() === part.value
          : isPunct(token, part.value)
    if (!matches) return false
    index += 1
  }
  return index === tokens.length || (index === tokens.length - 1 && isPunct(tokens[index], ';'))
}

/**
 * Table-valued pragma functions (`pragma_optimize` runs ANALYZE) and the
 * planner statistics tables are refused wherever they are named, quoted or not.
 * SQLite also resolves a single-quoted string used where a name is expected
 * (`FROM 'pragma_optimize'`), exactly as written and ASCII case-insensitively,
 * so a string literal whose whole content is such a name is refused too. Longer
 * text that merely contains one, and comments, stay allowed.
 */
function refusedReference(tokens) {
  for (const token of tokens) {
    const isName = isIdentifier(token)
    if (!isName && token.kind !== 'string') continue
    const text = token.value
    if (isName ? /^pragma_/i.test(text) : /^pragma_[A-Za-z0-9_]+$/i.test(text)) {
      return 'table-valued PRAGMA functions are not allowed.'
    }
    if (/^sqlite_stat[1-4]$/i.test(text)) return 'SQLite statistics tables are not allowed.'
  }
  return null
}

function refuse(reason) {
  return { allowed: false, reason: `Bridge SQL refused: ${reason}` }
}

/**
 * Decides whether SQL received over the bridge may run.
 * @param {unknown} sql
 * @returns {{ allowed: true } | { allowed: false, reason: string }}
 */
export function classifyBridgeStatement(sql) {
  if (typeof sql !== 'string') return refuse('SQL must be a string.')

  let tokens
  try {
    tokens = tokenize(sql)
  } catch (error) {
    if (error instanceof UnterminatedSqlError) {
      return refuse('the statement contains an unterminated comment or quoted text.')
    }
    throw error
  }

  const first = tokens[0]
  if (!first) return refuse('the statement is empty.')
  if (first.kind !== 'word') return refuse('unrecognized statement kind.')

  const leadingKeyword = first.value.toUpperCase()
  if (DATA_KEYWORDS.has(leadingKeyword)) {
    const reason = refusedReference(tokens)
    return reason ? refuse(reason) : { allowed: true }
  }
  if (leadingKeyword === 'PRAGMA') {
    return matchesShape(tokens, PRAGMA_TABLE_INFO_ACCOUNTS)
      ? { allowed: true }
      : refuse('only PRAGMA table_info(accounts) is allowed.')
  }
  if (leadingKeyword === 'ALTER') {
    return matchesShape(tokens, ADD_ACCOUNTS_IS_PRIMARY)
      ? { allowed: true }
      : refuse('only the accounts.is_primary ADD COLUMN migration is allowed.')
  }
  if (KNOWN_REFUSED_KEYWORDS.has(leadingKeyword)) {
    return refuse(`${leadingKeyword} statements are not allowed.`)
  }
  return refuse('unrecognized statement kind.')
}
