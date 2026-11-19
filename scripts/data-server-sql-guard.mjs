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
  'ALTER',
  'ANALYZE',
  'ATTACH',
  'BEGIN',
  'COMMIT',
  'CREATE',
  'DETACH',
  'DROP',
  'END',
  'EXPLAIN',
  'PRAGMA',
  'REINDEX',
  'RELEASE',
  'ROLLBACK',
  'SAVEPOINT',
  'VACUUM',
  'VALUES',
])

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

// The longest allowed shape, `PRAGMA main.table_info(t);`, has 8 tokens; one
// more shows whether anything follows it.
const MAX_TOKENS = 9

/**
 * Reads up to MAX_TOKENS leading words, quoted identifiers, strings and single
 * punctuation characters, skipping whitespace and comments. Throws
 * UnterminatedSqlError for an unterminated comment, quoted identifier or string.
 */
function tokenize(sql) {
  const tokens = []
  let index = 0

  while (index < sql.length && tokens.length < MAX_TOKENS) {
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
  const isMain =
    (schema?.kind === 'word' || schema?.kind === 'quoted') && schema.value.toLowerCase() === 'main'
  return isMain && isPunct(tokens[index + 1], '.') ? index + 2 : index
}

/** Only the end of input or one trailing semicolon may follow. */
function isStatementEnd(tokens, index) {
  return index === tokens.length || (index === tokens.length - 1 && isPunct(tokens[index], ';'))
}

// PRAGMA [main.]table_info(<identifier>) [;]
function isTableInfoPragma(tokens) {
  let index = skipMainSchema(tokens, 1)
  if (!isKeyword(tokens[index], 'TABLE_INFO')) return false
  index += 1
  if (!isPunct(tokens[index], '(')) return false
  if (!isIdentifier(tokens[index + 1])) return false
  if (!isPunct(tokens[index + 2], ')')) return false
  return isStatementEnd(tokens, index + 3)
}

// ALTER TABLE [main.]<identifier> ADD COLUMN …
function isAddColumn(tokens) {
  if (!isKeyword(tokens[1], 'TABLE')) return false
  const index = skipMainSchema(tokens, 2)
  return (
    isIdentifier(tokens[index]) &&
    isKeyword(tokens[index + 1], 'ADD') &&
    isKeyword(tokens[index + 2], 'COLUMN') &&
    isIdentifier(tokens[index + 3])
  )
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

  const keyword = first.value.toUpperCase()
  if (DATA_KEYWORDS.has(keyword)) return { allowed: true }
  if (keyword === 'PRAGMA') {
    return isTableInfoPragma(tokens)
      ? { allowed: true }
      : refuse('only PRAGMA table_info(<table>) is allowed.')
  }
  if (keyword === 'ALTER') {
    return isAddColumn(tokens)
      ? { allowed: true }
      : refuse('only ALTER TABLE <table> ADD COLUMN is allowed.')
  }
  if (KNOWN_REFUSED_KEYWORDS.has(keyword)) {
    return refuse(`${keyword} statements are not allowed.`)
  }
  return refuse('unrecognized statement kind.')
}
