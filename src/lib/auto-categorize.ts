import {
  CATEGORY_HISTORY_SQL,
  normalizeCategoryHistoryText,
  normalizeCategoryText,
  suggestCategory as calculateCategorySuggestion,
  type CategoryHistoryCandidate,
  type CategoryRuleCandidate,
} from '@shikin/finance-core'
import { query, execute } from '@/lib/database'
import { generateId } from '@/lib/ulid'
import type { CategoryRule } from '@/types/database'

export interface CategorySuggestion {
  category_id: string
  subcategory_id: string | null
  confidence: number
  rule_id?: string
}

export async function suggestCategory(description: string): Promise<CategorySuggestion | null> {
  const normalized = normalizeCategoryHistoryText(description)
  if (!normalized) return null

  const rules = await query<CategoryRuleCandidate>(
    'SELECT id, pattern, category_id, subcategory_id, hit_count FROM category_rules'
  )
  const ruleSuggestion = calculateCategorySuggestion({ description, rules, history: [] })
  const suggestion =
    ruleSuggestion ??
    calculateCategorySuggestion({
      description,
      rules: [],
      history: await query<CategoryHistoryCandidate>(CATEGORY_HISTORY_SQL, [normalized]),
    })

  if (!suggestion) return null
  return {
    category_id: suggestion.categoryId,
    subcategory_id: suggestion.subcategoryId,
    confidence: suggestion.confidence,
    ...(suggestion.ruleId !== null ? { rule_id: suggestion.ruleId } : {}),
  }
}

/**
 * Learn (upsert) a categorization rule from a transaction.
 * If a rule for (pattern, category_id) exists, increment hit_count.
 * Otherwise create a new rule.
 */
export async function learnFromTransaction(
  description: string,
  categoryId: string,
  subcategoryId?: string | null
): Promise<void> {
  const pattern = normalizeCategoryText(description)
  if (!pattern || !categoryId) return

  const candidates = await query<Pick<CategoryRuleCandidate, 'id' | 'pattern'>>(
    'SELECT id, pattern FROM category_rules WHERE category_id = ? ORDER BY hit_count DESC, id ASC',
    [categoryId]
  )
  const existing = candidates.find((rule) => normalizeCategoryText(rule.pattern) === pattern)

  if (existing) {
    // Upsert — increment hit_count
    await execute(
      `UPDATE category_rules
       SET hit_count = hit_count + 1,
           subcategory_id = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ?`,
      [subcategoryId ?? null, existing.id]
    )
  } else {
    const id = generateId()
    await execute(
      `INSERT INTO category_rules (id, pattern, category_id, subcategory_id, confidence, hit_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1.0, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      [id, pattern, categoryId, subcategoryId ?? null]
    )
  }
}

/**
 * Get all auto-categorization rules, joined with category names.
 */
export async function getAutoCategorizationRules(): Promise<
  (CategoryRule & { category_name?: string; category_color?: string })[]
> {
  return query(
    `SELECT cr.*, c.name as category_name, c.color as category_color
     FROM category_rules cr
     LEFT JOIN categories c ON cr.category_id = c.id
     ORDER BY cr.hit_count DESC, cr.updated_at DESC`
  )
}

/**
 * Delete a categorization rule by ID.
 */
export async function deleteRule(id: string): Promise<void> {
  await execute('DELETE FROM category_rules WHERE id = ?', [id])
}
