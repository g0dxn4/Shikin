import { describe, it, expect } from 'vitest'
import { parseOFX, parseQIF, parseStatement } from '../statement-parser'

describe('statement-parser', () => {
  describe('parseOFX', () => {
    it('parses STMTTRN blocks with SGML style', () => {
      const ofx = `
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20240115
<TRNAMT>-42.50
<FITID>bank-row-42
<NAME>WHOLE FOODS
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20240131
<TRNAMT>3000.00
<NAME>DIRECT DEPOSIT
</STMTTRN>`

      const result = parseOFX(ofx)
      expect(result).toHaveLength(2)

      expect(result[0].date).toBe('2024-01-15')
      expect(result[0].amountCentavos).toBe(4250)
      expect(result[0].type).toBe('expense')
      expect(result[0].description).toBe('WHOLE FOODS')
      expect(result[0].externalId).toBe('bank-row-42')

      expect(result[1].date).toBe('2024-01-31')
      expect(result[1].amountCentavos).toBe(300_000)
      expect(result[1].type).toBe('income')
      expect(result[1].description).toBe('DIRECT DEPOSIT')
    })

    it('parses XML-style OFX', () => {
      const ofx = `
<STMTTRN>
<TRNTYPE>DEBIT</TRNTYPE>
<DTPOSTED>20240201120000</DTPOSTED>
<TRNAMT>-15.99</TRNAMT>
<NAME>NETFLIX</NAME>
<MEMO>Monthly subscription</MEMO>
</STMTTRN>`

      const result = parseOFX(ofx)
      expect(result).toHaveLength(1)
      expect(result[0].description).toBe('NETFLIX - Monthly subscription')
      expect(result[0].amountCentavos).toBe(1599)
      expect(result[0].date).toBe('2024-02-01')
    })

    it('handles OFX dates with timezone brackets', () => {
      const ofx = `
<STMTTRN>
<DTPOSTED>20240315120000.000[-5:EST]
<TRNAMT>-25.00
<NAME>COFFEE SHOP
</STMTTRN>`

      const result = parseOFX(ofx)
      expect(result[0].date).toBe('2024-03-15')
    })

    it('returns empty array for empty content', () => {
      expect(parseOFX('')).toEqual([])
    })

    it('rejects the complete statement when a recognized row is missing financial fields', () => {
      const ofx = `
<STMTTRN>
<DTPOSTED>20240101
<TRNAMT>-10.00
<NAME>VALID FIRST ROW
</STMTTRN>
<STMTTRN>
<DTPOSTED>20240102
<NAME>NO AMOUNT
</STMTTRN>`

      expect(() => parseOFX(ofx)).toThrow('OFX transaction 2 is missing TRNAMT')
    })

    it.each(['10oops', 'Infinity', '1e3'])('rejects non-strict OFX amount %s', (amount) => {
      expect(() =>
        parseOFX(`<STMTTRN><DTPOSTED>20240101<TRNAMT>${amount}<NAME>Bad</STMTTRN>`)
      ).toThrow(/invalid amount|safe centavo/i)
    })

    it('reports the source line of an over-precise OFX amount', () => {
      expect(() =>
        parseOFX('<STMTTRN>\n<DTPOSTED>20240101\n<TRNAMT>\n10.005</TRNAMT>\n</STMTTRN>')
      ).toThrow(/OFX transaction 1.*two decimal places \(line 4\)/i)
    })

    it('rejects impossible dates and unclosed recognized OFX rows', () => {
      expect(() =>
        parseOFX('<STMTTRN><DTPOSTED>20240230<TRNAMT>-10.00<NAME>Bad</STMTTRN>')
      ).toThrow(/invalid calendar date/i)
      expect(() => parseOFX('<STMTTRN><DTPOSTED>20240101<TRNAMT>-10.00')).toThrow(
        /malformed or unclosed STMTTRN/i
      )
    })

    it('attaches one declared source currency and rejects unsupported statement scope', () => {
      const one = parseOFX(
        '<OFX><STMTRS><CURDEF>USD<STMTTRN><DTPOSTED>20240101<TRNAMT>-10.00<NAME>Test</STMTTRN></STMTRS></OFX>'
      )
      expect(one[0].currency).toBe('USD')

      expect(() => parseOFX('<STMTRS><CURDEF>USD</STMTRS><STMTRS><CURDEF>MXN</STMTRS>')).toThrow(
        /multiple account scopes/i
      )
      expect(() =>
        parseOFX('<CURDEF>USD<CURDEF>MXN<STMTTRN><DTPOSTED>20240101<TRNAMT>-1</STMTTRN>')
      ).toThrow(/multiple currencies/i)
      expect(() => parseOFX('<BANKACCTFROM><BANKACCTFROM>')).toThrow(/multiple account scopes/i)
    })

    it('handles NAME and MEMO being the same', () => {
      const ofx = `
<STMTTRN>
<DTPOSTED>20240101
<TRNAMT>-10.00
<NAME>STORE
<MEMO>STORE
</STMTTRN>`

      const result = parseOFX(ofx)
      expect(result[0].description).toBe('STORE')
    })
  })

  describe('parseQIF', () => {
    it('parses QIF records with D/T/P/^ fields', () => {
      const qif = `!Type:Bank
D01/15/2024
T-42.50
PWhole Foods
^
D01/31/2024
T3000.00
PDirect Deposit
^`

      const result = parseQIF(qif)
      expect(result).toHaveLength(2)

      expect(result[0].date).toBe('2024-01-15')
      expect(result[0].amountCentavos).toBe(4250)
      expect(result[0].type).toBe('expense')
      expect(result[0].description).toBe('Whole Foods')

      expect(result[1].date).toBe('2024-01-31')
      expect(result[1].amountCentavos).toBe(300_000)
      expect(result[1].type).toBe('income')
    })

    it('handles last record without trailing ^', () => {
      const qif = `D03/01/2024
T-10.00
PCoffee`

      const result = parseQIF(qif)
      expect(result).toHaveLength(1)
      expect(result[0].description).toBe('Coffee')
    })

    it('handles M/D apostrophe YYYY date format', () => {
      const qif = `D1/5'2024
T-20.00
PStore
^`
      const result = parseQIF(qif)
      expect(result[0].date).toBe('2024-01-05')
    })

    it('handles 2-digit years', () => {
      const qif = `D03/15/24
T-5.00
PStore
^`
      const result = parseQIF(qif)
      expect(result[0].date).toBe('2024-03-15')
    })

    it('uses memo when payee is absent', () => {
      const qif = `D01/01/2024
T-15.00
MTransaction memo
^`
      const result = parseQIF(qif)
      expect(result[0].description).toBe('Transaction memo')
    })

    it('returns empty array for empty content', () => {
      expect(parseQIF('')).toEqual([])
    })

    it('handles amounts with commas', () => {
      const qif = `D01/01/2024
T-1,500.00
PBig Purchase
^`
      const result = parseQIF(qif)
      expect(result[0].amountCentavos).toBe(150_000)
    })

    it('handles U field as amount alternative', () => {
      const qif = `D01/01/2024
U-25.00
PStore
^`
      const result = parseQIF(qif)
      expect(result[0].amountCentavos).toBe(2500)
      expect(result[0].type).toBe('expense')
    })

    it('rejects malformed recognized QIF records instead of importing a prefix', () => {
      const qif = `D01/01/2024
T-10.00
PValid
^
D01/02/2024
T10oops
PInvalid
^`
      expect(() => parseQIF(qif)).toThrow(/QIF transaction 2 has invalid amount/i)
    })

    it.each([
      [
        'investment sections',
        '!Type:Invst\nD01/02/2024\nNBuy\nYABC\nI10\nQ10\nT100.00\n^',
        /QIF transaction 2.*investment.*Buy/i,
      ],
      [
        'investment actions',
        'D01/02/2024\nT100.00\nNBuy\n^',
        /QIF transaction 2.*investment.*Buy/i,
      ],
      [
        'transfers',
        'D01/02/2024\nT-100.00\nL[Savings]\n^',
        /QIF transaction 2.*transfer.*Savings/i,
      ],
      [
        'split transfers',
        'D01/02/2024\nT-100.00\nS[Savings]\n$100.00\n^',
        /QIF transaction 2.*transfer.*Savings/i,
      ],
    ])('refuses QIF %s instead of returning a valid prefix', (_, record, reason) => {
      expect(() => parseQIF(`!Type:Bank\nD01/01/2024\nT-10.00\n^\n${record}`)).toThrow(reason)
    })

    it('reports the source line of an over-precise QIF amount', () => {
      expect(() => parseQIF('!Type:Bank\nD01/01/2024\nT-1,234.005\n^')).toThrow(
        /QIF transaction 1.*two decimal places \(line 3\)/i
      )
    })

    it('rejects missing amounts and impossible QIF dates', () => {
      expect(() => parseQIF('D01/01/2024\nPNo amount\n^')).toThrow(/missing an amount/i)
      expect(() => parseQIF('D02/30/2024\nT-1\n^')).toThrow(/invalid calendar date/i)
    })
  })

  describe('parseStatement', () => {
    it('routes .ofx files to OFX parser', () => {
      const ofx = `<STMTTRN><DTPOSTED>20240101<TRNAMT>-10.00<NAME>Test</STMTTRN>`
      const result = parseStatement(ofx, 'statement.ofx')
      expect(result).toHaveLength(1)
    })

    it('routes .qfx files to OFX parser', () => {
      const ofx = `<STMTTRN><DTPOSTED>20240101<TRNAMT>-10.00<NAME>Test</STMTTRN>`
      const result = parseStatement(ofx, 'statement.qfx')
      expect(result).toHaveLength(1)
    })

    it('routes .qif files to QIF parser', () => {
      const qif = `D01/01/2024\nT-10.00\nPTest\n^`
      const result = parseStatement(qif, 'export.qif')
      expect(result).toHaveLength(1)
    })

    it('throws for unsupported file formats', () => {
      expect(() => parseStatement('data', 'file.csv')).toThrow('Unsupported file format')
    })

    it('is case-insensitive for file extension', () => {
      const ofx = `<STMTTRN><DTPOSTED>20240101<TRNAMT>-10.00<NAME>Test</STMTTRN>`
      const result = parseStatement(ofx, 'STATEMENT.OFX')
      expect(result).toHaveLength(1)
    })
  })
})

it('preserves the exact XML FITID while trimming ordinary fields', () => {
  const rows = parseOFX(
    '<STMTTRN><DTPOSTED>20260713</DTPOSTED><TRNAMT>-1</TRNAMT>' +
      '<FITID> A </FITID><NAME> Name </NAME></STMTTRN>'
  )
  expect(rows).toMatchObject([{ externalId: ' A ', description: 'Name' }])
})
