import {
  classificationCatalog,
  currentClassificationTypeRevision,
  normalizeClassificationTypeDraft,
  type ClassificationType,
  type ClassificationTypeDraft,
  type ClassificationTypeRevision,
} from '@shikin/finance-core'
import { withTransaction, type TransactionClient } from '@/lib/database'
import { generateId } from '@/lib/ulid'

export interface ClassificationTypeCatalog {
  definitions: ReturnType<typeof classificationCatalog>
  types: ClassificationType[]
  revisions: ClassificationTypeRevision[]
}

async function rows(tx: TransactionClient) {
  const [types, revisions] = await Promise.all([
    tx.query<ClassificationType>('SELECT * FROM classification_types ORDER BY created_at, id'),
    tx.query<ClassificationTypeRevision>(
      'SELECT * FROM classification_type_revisions ORDER BY type_id, version, id'
    ),
  ])
  return { types, revisions }
}

export function listClassificationTypes(
  includeArchived = false
): Promise<ClassificationTypeCatalog> {
  return withTransaction(async (tx) => {
    const value = await rows(tx)
    return {
      definitions: classificationCatalog(value.types, value.revisions, includeArchived),
      types: value.types.filter((type) => includeArchived || type.archived === 0),
      revisions: value.revisions,
    }
  })
}

async function auditType(
  tx: TransactionClient,
  typeId: string,
  action: string,
  before: unknown,
  after: unknown,
  note?: string
) {
  await tx.execute(
    `INSERT INTO audit_log
       (id, entity, entity_id, action, before_json, after_json, source, note, created_at)
     VALUES (?, 'classification_type', ?, ?, ?, ?, 'frontend-classification-types', ?, ?)`,
    [
      generateId(),
      typeId,
      action,
      JSON.stringify(before),
      JSON.stringify(after),
      note ?? null,
      new Date().toISOString(),
    ]
  )
}

export function createClassificationType(
  input: ClassificationTypeDraft & { auditNote?: string }
): Promise<{ type: ClassificationType; revision: ClassificationTypeRevision }> {
  return withTransaction(async (tx) => {
    const draft = normalizeClassificationTypeDraft(input)
    const timestamp = new Date().toISOString()
    const type: ClassificationType = {
      id: generateId(),
      current_revision_id: generateId(),
      archived: 0,
      created_at: timestamp,
      updated_at: timestamp,
    }
    const revision: ClassificationTypeRevision = {
      id: type.current_revision_id,
      type_id: type.id,
      version: 1,
      name: draft.name,
      financial_treatment: draft.financialTreatment,
      created_at: timestamp,
    }
    await tx.execute(
      'INSERT INTO classification_types (id, current_revision_id, archived, created_at, updated_at) VALUES (?, ?, 0, ?, ?)',
      [type.id, type.current_revision_id, timestamp, timestamp]
    )
    await tx.execute(
      'INSERT INTO classification_type_revisions (id, type_id, version, name, financial_treatment, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [
        revision.id,
        revision.type_id,
        revision.version,
        revision.name,
        revision.financial_treatment,
        revision.created_at,
      ]
    )
    await auditType(
      tx,
      type.id,
      'create-classification-type',
      null,
      { type, revision },
      input.auditNote
    )
    return { type, revision }
  })
}

export function reviseClassificationType(input: {
  typeId: string
  expectedRevisionId: string
  name: string
  financialTreatment: ClassificationTypeDraft['financialTreatment']
  auditNote?: string
}): Promise<{ type: ClassificationType; revision: ClassificationTypeRevision; changed: boolean }> {
  return withTransaction(async (tx) => {
    const value = await rows(tx)
    const current = currentClassificationTypeRevision(
      input.typeId,
      input.expectedRevisionId,
      value.types,
      value.revisions
    )
    const draft = normalizeClassificationTypeDraft(input)
    if (
      current.revision.name === draft.name &&
      current.revision.financial_treatment === draft.financialTreatment
    )
      return { type: current.type, revision: current.revision, changed: false }
    const timestamp = new Date().toISOString()
    const revision: ClassificationTypeRevision = {
      id: generateId(),
      type_id: current.type.id,
      version:
        Math.max(
          ...value.revisions
            .filter((row) => row.type_id === current.type.id)
            .map((row) => row.version)
        ) + 1,
      name: draft.name,
      financial_treatment: draft.financialTreatment,
      created_at: timestamp,
    }
    await tx.execute(
      'INSERT INTO classification_type_revisions (id, type_id, version, name, financial_treatment, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [
        revision.id,
        revision.type_id,
        revision.version,
        revision.name,
        revision.financial_treatment,
        revision.created_at,
      ]
    )
    const updated = await tx.execute(
      'UPDATE classification_types SET current_revision_id = ?, updated_at = ? WHERE id = ? AND current_revision_id = ? AND archived = 0',
      [revision.id, timestamp, current.type.id, current.revision.id]
    )
    if (updated.rowsAffected !== 1)
      throw new Error('Classification type changed. Refresh and retry.')
    const type = { ...current.type, current_revision_id: revision.id, updated_at: timestamp }
    await auditType(
      tx,
      type.id,
      'revise-classification-type',
      { type: current.type, revision: current.revision },
      { type, revision },
      input.auditNote
    )
    return { type, revision, changed: true }
  })
}

export function archiveClassificationType(input: {
  typeId: string
  expectedRevisionId: string
  auditNote?: string
}): Promise<{ type: ClassificationType; changed: boolean }> {
  return withTransaction(async (tx) => {
    const value = await rows(tx)
    const current = currentClassificationTypeRevision(
      input.typeId,
      input.expectedRevisionId,
      value.types,
      value.revisions,
      { allowArchived: true }
    )
    if (current.type.archived) return { type: current.type, changed: false }
    const timestamp = new Date().toISOString()
    const result = await tx.execute(
      'UPDATE classification_types SET archived = 1, updated_at = ? WHERE id = ? AND current_revision_id = ? AND archived = 0',
      [timestamp, current.type.id, current.revision.id]
    )
    if (result.rowsAffected !== 1)
      throw new Error('Classification type changed. Refresh and retry.')
    const type: ClassificationType = { ...current.type, archived: 1, updated_at: timestamp }
    await auditType(
      tx,
      type.id,
      'archive-classification-type',
      { type: current.type, revision: current.revision },
      { type, revision: current.revision },
      input.auditNote
    )
    return { type, changed: true }
  })
}
