import { describe, expect, it } from 'vitest'
import {
  normalizeCategoryText,
  suggestCategory,
  type CategoryRuleCandidate,
} from './category-suggestion.js'

function rule(
  pattern: string,
  category_id: string,
  hit_count = 1,
  id = pattern
): CategoryRuleCandidate {
  return { id, pattern, category_id, subcategory_id: null, hit_count }
}

const rules = [
  rule('uber', 'transport', 50),
  rule('uber eats', 'food'),
  rule('amazon', 'shopping', 200),
  rule('amazon prime video annual', 'entertainment'),
  rule('bus', 'transport'),
  rule('bus stop north', 'local', 100),
  rule('netflix', 'entertainment'),
  rule('100%_market\\shop', 'groceries'),
  rule('  CAFÉ   LOCAL  ', 'food'),
]

const history = [{ category_id: 'groceries', count: 2 }]

describe('normalizeCategoryText', () => {
  it.each([
    ['  WHOLE FOODS  ', 'whole foods'],
    ['coffee   shop', 'coffee shop'],
    ['   ', ''],
    ['CAFE\u0301\tOXXO', 'café oxxo'],
  ])('normalizes %j to %j', (text, expected) => {
    expect(normalizeCategoryText(text)).toBe(expected)
  })
})

describe('suggestCategory', () => {
  it.each([
    ['UBER EATS 1234', 'food', 0.8, 'uber eats', 'partial_rule'],
    ['Uber', 'transport', 1, 'uber', 'exact_rule'],
    ['ub', 'transport', 0.8, 'uber', 'partial_rule'],
    ['amaz', 'shopping', 0.8, 'amazon', 'partial_rule'],
    ['amazon prime', 'shopping', 0.8, 'amazon', 'partial_rule'],
    ['bus stop', 'transport', 0.8, 'bus', 'partial_rule'],
    ['netf', 'entertainment', 0.8, 'netflix', 'partial_rule'],
    ['uber  eats', 'food', 1, 'uber eats', 'exact_rule'],
    ['  Cafe\u0301 LOCAL ', 'food', 1, '  CAFÉ   LOCAL  ', 'exact_rule'],
    ['CAFÉ LOCAL Centro', 'food', 0.8, '  CAFÉ   LOCAL  ', 'partial_rule'],
    ['100%_MARKET\\SHOP #42', 'groceries', 0.8, '100%_market\\shop', 'partial_rule'],
  ] as const)(
    'suggests from a matching rule for %j',
    (description, categoryId, confidence, ruleId, basis) => {
      expect(suggestCategory({ description, rules, history })).toEqual({
        categoryId,
        subcategoryId: null,
        confidence,
        ruleId,
        basis,
      })
    }
  )

  it.each(['100X_market\\shop', '100%Xmarket\\shop', '100%_marketshop', 'Cafe Local'])(
    'does not treat literal characters as interchangeable in %j',
    (description) => {
      expect(suggestCategory({ description, rules, history: [] })).toBeNull()
    }
  )

  it('breaks equal-length rule ties by hit count then ascending id, independent of row order', () => {
    const tied = [
      rule('metro', 'low-count', 1, '0'),
      rule('metro', 'later-id', 3, 'z'),
      { ...rule('metro', 'winner', 3, 'a'), subcategory_id: 'subway' },
    ]
    for (const description of ['Metro', 'Metro Centro', 'metr']) {
      for (const rules of [tied, [...tied].reverse()]) {
        expect(suggestCategory({ description, rules, history: [] })).toMatchObject({
          categoryId: 'winner',
          subcategoryId: 'subway',
          ruleId: 'a',
        })
      }
    }
  })

  it('uses the most frequent history category and breaks ties by ascending category id', () => {
    expect(
      suggestCategory({
        description: 'Café Oxxo',
        rules,
        history: [
          { category_id: 'food', count: 1 },
          { category_id: 'transport', count: 2 },
          ...history,
        ],
      })
    ).toEqual({
      categoryId: 'groceries',
      subcategoryId: null,
      confidence: 0.6,
      ruleId: null,
      basis: 'history',
    })
    expect(suggestCategory({ description: 'Café Oxxo', rules: [], history })?.categoryId).toBe(
      'groceries'
    )
  })

  it('returns null for empty input, no history or rules, and legacy blank rules', () => {
    expect(suggestCategory({ description: ' \t', rules, history })).toBeNull()
    expect(suggestCategory({ description: 'Unknown', rules: [], history: [] })).toBeNull()
    expect(
      suggestCategory({ description: 'Unknown', rules: [rule(' \t', 'food')], history: [] })
    ).toBeNull()
  })

  it('preserves a matched rule’s category id even if the category row is missing', () => {
    expect(
      suggestCategory({
        description: 'Corner Shop',
        rules: [rule('corner shop', 'missing-category')],
        history,
      })
    ).toMatchObject({ categoryId: 'missing-category', confidence: 1, basis: 'exact_rule' })
  })
})
