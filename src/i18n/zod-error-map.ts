import i18n from 'i18next'
import { z } from 'zod'

type Issue = z.core.$ZodRawIssue

type FieldMessage =
  | 'chooseAccount'
  | 'destinationRequired'
  | 'sameAccount'
  | 'balanceOwnership'
  | 'instrumentRequired'
  | 'exchangeRequired'

type ValidationKey =
  | FieldMessage
  | 'required'
  | 'invalid'
  | 'invalidOption'
  | 'invalidEmail'
  | 'invalidUrl'
  | 'invalidDate'
  | 'tooShort'
  | 'tooLong'
  | 'tooFewItems'
  | 'tooManyItems'
  | 'atLeast'
  | 'aboveMin'
  | 'atMost'
  | 'belowMax'

const t = (key: ValidationKey, options?: { count?: number; min?: number; max?: number }): string =>
  i18n.t(`validation.${key}`, { ns: 'common', ...options })

/** Field-specific wording; read when the error is produced, so it follows the language. */
export const validationText = (message: FieldMessage): string => t(message)

const asNumber = (bound: unknown): number => Number(bound)

function tooSmall(issue: z.core.$ZodRawIssue<z.core.$ZodIssueTooSmall>): string {
  const min = asNumber(issue.minimum)
  switch (issue.origin) {
    case 'string':
      return min <= 1 && issue.inclusive !== false ? t('required') : t('tooShort', { count: min })
    case 'array':
    case 'set':
      return min <= 1 && issue.inclusive !== false
        ? t('required')
        : t('tooFewItems', { count: min })
    case 'number':
    case 'int':
    case 'bigint':
      return t(issue.inclusive === false ? 'aboveMin' : 'atLeast', { min })
    default:
      return t('invalid')
  }
}

function tooBig(issue: z.core.$ZodRawIssue<z.core.$ZodIssueTooBig>): string {
  const max = asNumber(issue.maximum)
  switch (issue.origin) {
    case 'string':
      return t('tooLong', { count: max })
    case 'array':
    case 'set':
      return t('tooManyItems', { count: max })
    case 'number':
    case 'int':
    case 'bigint':
      return t(issue.inclusive === false ? 'belowMax' : 'atMost', { max })
    default:
      return t('invalid')
  }
}

function invalidFormat(issue: z.core.$ZodRawIssue<z.core.$ZodIssueInvalidStringFormat>): string {
  switch (issue.format) {
    case 'email':
      return t('invalidEmail')
    case 'url':
      return t('invalidUrl')
    case 'date':
    case 'datetime':
      return t('invalidDate')
    default:
      return t('invalid')
  }
}

/**
 * Text for a zod issue that carries no message of its own, in the interface language at the
 * moment the error is produced, so a language switch applies to the next validation.
 */
function zodIssueMessage(issue: Issue): string {
  switch (issue.code) {
    case 'invalid_type':
      return issue.input === undefined || issue.input === null ? t('required') : t('invalid')
    case 'too_small':
      return tooSmall(issue)
    case 'too_big':
      return tooBig(issue)
    case 'invalid_format':
      return invalidFormat(issue)
    case 'invalid_value':
      return t('invalidOption')
    default:
      return t('invalid')
  }
}

/** Install once at startup; messages written on a schema keep priority over this map. */
export function installZodErrorMap(): void {
  z.config({ customError: zodIssueMessage })
}
