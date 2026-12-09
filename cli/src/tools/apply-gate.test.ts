// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  APPLY_GATE_CONFLICT_MESSAGE,
  APPLY_GATE_DRY_RUN_DESCRIPTION,
  APPLY_GATE_REQUIRED_MESSAGE,
  applyGateFields,
  applyGatePreview,
  resolveApplyGate,
  z,
} from './shared.js'

const options = { conflictReason: 'thing_apply_conflict' }

describe('resolveApplyGate', () => {
  it.each([
    [undefined, undefined, { success: true, apply: false }],
    [undefined, true, { success: true, apply: false }],
    // dryRun:false is never consent to apply; it fails and nothing runs.
    [
      undefined,
      false,
      { success: false, reason: 'apply_required', message: APPLY_GATE_REQUIRED_MESSAGE },
    ],
    [true, undefined, { success: true, apply: true }],
    [
      true,
      true,
      {
        success: false,
        reason: 'thing_apply_conflict',
        message: 'Use either apply:true or dryRun:true, not both.',
      },
    ],
    [true, false, { success: true, apply: true }],
    [false, undefined, { success: true, apply: false }],
    [false, true, { success: true, apply: false }],
    // An explicit apply:false always previews, even with dryRun:false.
    [false, false, { success: true, apply: false }],
  ])('apply=%s dryRun=%s', (apply, dryRun, expected) => {
    expect(resolveApplyGate({ apply, dryRun }, options)).toStrictEqual(expected)
  })

  it('uses the shared conflict and required messages', () => {
    expect(APPLY_GATE_CONFLICT_MESSAGE).toBe('Use either apply:true or dryRun:true, not both.')
    expect(APPLY_GATE_REQUIRED_MESSAGE).toBe(
      'dryRun:false does not apply changes. Omit dryRun to preview, or pass apply:true (--apply on the command line) to apply.'
    )
  })
})

describe('applyGateFields', () => {
  it('adds optional apply and dryRun without defaults', () => {
    const schema = z.object(applyGateFields('deletion'))
    expect(schema.parse({})).toStrictEqual({})
    expect(schema.parse({ apply: true, dryRun: false })).toStrictEqual({
      apply: true,
      dryRun: false,
    })
    expect(schema.shape.apply.description).toBe(
      'Apply the deletion. Omit to preview it without writing changes.'
    )
    expect(schema.shape.dryRun.description).toBe(APPLY_GATE_DRY_RUN_DESCRIPTION)
  })

  it('accepts description overrides', () => {
    const fields = applyGateFields('restore', { apply: 'Custom apply', dryRun: 'Custom dryRun' })
    expect(fields.apply.description).toBe('Custom apply')
    expect(fields.dryRun.description).toBe('Custom dryRun')
  })
})

describe('applyGatePreview', () => {
  it('returns the shared preview shape', () => {
    expect(applyGatePreview('Dry run: x would be deleted.', 'delete it')).toStrictEqual({
      dryRun: true,
      requiresApply: true,
      message:
        'Dry run: x would be deleted. Re-run with apply:true (--apply on the command line) to delete it.',
    })
  })
})
