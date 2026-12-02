export const REPORTS_TABS = ['overview', 'net-worth', 'heatmap'] as const
export type ReportsTab = (typeof REPORTS_TABS)[number]

/** The tab named by `?tab=`; anything else is Overview, which owns the bare `/reports` address. */
export function readReportsTab(value: string | null): ReportsTab {
  return value === 'net-worth' || value === 'heatmap' ? value : 'overview'
}

export const reportsTabId = (tab: ReportsTab) => `reports-${tab}-tab`
export const reportsPanelId = (tab: ReportsTab) => `reports-${tab}-panel`
