export const budgetsTabs = ['budgets', 'goals'] as const
export type BudgetsTab = (typeof budgetsTabs)[number]

/** The tab a `/budgets` address shows: `?tab=goals` is Goals, anything else is Budgets. */
export function budgetsTabFrom(params: URLSearchParams): BudgetsTab {
  return params.get('tab') === 'goals' ? 'goals' : 'budgets'
}

export const budgetsPanelId = (tab: BudgetsTab) => `budgets-${tab}-panel`
export const budgetsTabId = (tab: BudgetsTab) => `budgets-${tab}-tab`

/** Attributes for the panel a Budgets tab controls. */
export function budgetsPanelProps(tab: BudgetsTab) {
  return { id: budgetsPanelId(tab), role: 'tabpanel', 'aria-labelledby': budgetsTabId(tab) }
}
