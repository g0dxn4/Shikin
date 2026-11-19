export function normalizeCategoryText(text: string): string {
  return text.toLowerCase().normalize('NFC').trim().replace(/\s+/g, ' ')
}

/** Bind normalized text once. Return only the top eligible history category, not transaction rows. */
export const CATEGORY_HISTORY_SQL = `
  WITH input(text) AS (VALUES ($1))
  SELECT category_id, COUNT(*) AS count
  FROM transactions, input
  WHERE category_id IS NOT NULL
    AND COALESCE(reporting_treatment, 'normal') = 'normal'
    AND COALESCE(is_archived, 0) = 0
    AND (INSTR(LOWER(description), input.text) > 0 OR INSTR(input.text, LOWER(description)) > 0)
  GROUP BY category_id
  ORDER BY count DESC, category_id ASC
  LIMIT 1
`

export interface CategoryRuleCandidate {
  id: string
  pattern: string
  category_id: string
  subcategory_id: string | null
  hit_count: number
}

export interface CategoryHistoryCandidate {
  category_id: string
  count: number
}

export interface CategorySuggestion {
  categoryId: string
  subcategoryId: string | null
  confidence: 1 | 0.8 | 0.6
  ruleId: string | null
  basis: 'exact_rule' | 'partial_rule' | 'history'
}

/**
 * Exact rules come first, then literal substring matches in either direction. Within a tier,
 * prefer longer normalized patterns, then higher hit counts, then ascending rule ids.
 * History is the last resort: higher count wins, then ascending category id. Category ids
 * are returned as stored, including legacy ids whose category row may no longer exist.
 */
export function suggestCategory({
  description,
  rules,
  history,
}: {
  description: string
  rules: readonly CategoryRuleCandidate[]
  history: readonly CategoryHistoryCandidate[]
}): CategorySuggestion | null {
  const text = normalizeCategoryText(description)
  if (!text) return null

  let bestRule: CategoryRuleCandidate | undefined
  let bestLength = 0
  let bestExact = false
  for (const rule of rules) {
    const pattern = normalizeCategoryText(rule.pattern)
    if (!pattern) continue
    const exact = pattern === text
    if (bestExact && !exact) continue
    if (!exact && !text.includes(pattern) && !pattern.includes(text)) continue
    if (
      !bestRule ||
      (exact && !bestExact) ||
      pattern.length > bestLength ||
      (pattern.length === bestLength &&
        (rule.hit_count > bestRule.hit_count ||
          (rule.hit_count === bestRule.hit_count && rule.id < bestRule.id)))
    ) {
      bestRule = rule
      bestLength = pattern.length
      bestExact = exact
    }
  }
  if (bestRule) {
    return {
      categoryId: bestRule.category_id,
      subcategoryId: bestRule.subcategory_id,
      confidence: bestExact ? 1 : 0.8,
      ruleId: bestRule.id,
      basis: bestExact ? 'exact_rule' : 'partial_rule',
    }
  }

  let bestHistory: CategoryHistoryCandidate | undefined
  for (const row of history) {
    if (
      !bestHistory ||
      row.count > bestHistory.count ||
      (row.count === bestHistory.count && row.category_id < bestHistory.category_id)
    ) {
      bestHistory = row
    }
  }
  return bestHistory
    ? {
        categoryId: bestHistory.category_id,
        subcategoryId: null,
        confidence: 0.6,
        ruleId: null,
        basis: 'history',
      }
    : null
}
