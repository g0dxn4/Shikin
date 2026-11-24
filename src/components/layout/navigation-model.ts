import {
  ArrowLeftRight,
  BarChart3,
  CalendarDays,
  ChartNoAxesCombined,
  CircleDollarSign,
  HandCoins,
  House,
  Landmark,
  LayoutDashboard,
  ListTree,
  PiggyBank,
  Puzzle,
  ReceiptText,
  Settings,
  Tags,
  Target,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react'

interface NavigationPage {
  path: string
  labelKey: string
  fallbackLabel: string
  icon: LucideIcon
}

interface NavigationPlace extends NavigationPage {
  pages?: readonly NavigationPage[]
}

const HOME = { path: '/', labelKey: 'nav.home', fallbackLabel: 'Home', icon: House }

export const PRIMARY_PLACES: readonly NavigationPlace[] = [
  HOME,
  {
    path: '/transactions',
    labelKey: 'nav.transactions',
    fallbackLabel: 'Transactions',
    icon: ArrowLeftRight,
  },
  {
    path: '/accounts',
    labelKey: 'nav.accounts',
    fallbackLabel: 'Accounts',
    icon: Landmark,
    pages: [
      {
        path: '/investments',
        labelKey: 'nav.investments',
        fallbackLabel: 'Investments',
        icon: TrendingUp,
      },
      {
        path: '/receivables',
        labelKey: 'nav.receivables',
        fallbackLabel: 'Receivables',
        icon: HandCoins,
      },
    ],
  },
  {
    path: '/budgets',
    labelKey: 'nav.budgets',
    fallbackLabel: 'Budgets',
    icon: PiggyBank,
    pages: [
      { path: '/goals', labelKey: 'nav.goals', fallbackLabel: 'Goals', icon: Target },
      { path: '/bills', labelKey: 'nav.bills', fallbackLabel: 'Bills', icon: ReceiptText },
      {
        path: '/bill-calendar',
        labelKey: 'nav.billCalendar',
        fallbackLabel: 'Bill calendar',
        icon: CalendarDays,
      },
      {
        path: '/debt-payoff',
        labelKey: 'nav.debtPayoff',
        fallbackLabel: 'Debt Payoff',
        icon: CircleDollarSign,
      },
      {
        path: '/forecast',
        labelKey: 'nav.forecast',
        fallbackLabel: 'Forecast',
        icon: ChartNoAxesCombined,
      },
    ],
  },
  {
    path: '/reports',
    labelKey: 'nav.reports',
    fallbackLabel: 'Reports',
    icon: BarChart3,
    pages: [
      {
        path: '/net-worth',
        labelKey: 'nav.netWorth',
        fallbackLabel: 'Net Worth',
        icon: TrendingUp,
      },
      {
        path: '/spending-insights',
        labelKey: 'nav.spendingInsights',
        fallbackLabel: 'Spending Insights',
        icon: ListTree,
      },
      {
        path: '/spending-heatmap',
        labelKey: 'nav.spendingHeatmap',
        fallbackLabel: 'Heatmap',
        icon: LayoutDashboard,
      },
    ],
  },
]

export const SETTINGS_PLACE = {
  path: '/settings',
  labelKey: 'nav.settings',
  fallbackLabel: 'Settings',
  icon: Settings,
  pages: [
    {
      path: '/categories',
      labelKey: 'nav.categories',
      fallbackLabel: 'Categories',
      icon: Tags,
    },
    {
      path: '/extensions',
      labelKey: 'nav.extensions',
      fallbackLabel: 'Extensions',
      icon: Puzzle,
    },
  ],
} satisfies NavigationPlace

export const SECONDARY_SECTIONS = [...PRIMARY_PLACES, SETTINGS_PLACE].filter(
  (place): place is NavigationPlace & { pages: readonly NavigationPage[] } =>
    place.pages !== undefined
)

export interface NavigationLocation {
  page: NavigationPage
  placePath: string
}

const pagesByPath = new Map<string, NavigationLocation>()
for (const place of [...PRIMARY_PLACES, SETTINGS_PLACE]) {
  const { path: placePath } = place
  pagesByPath.set(placePath, { page: place, placePath })
  for (const page of place.pages ?? []) {
    pagesByPath.set(page.path, { page, placePath })
  }
}
const homeLocation = { page: HOME, placePath: HOME.path }

export function getNavigationLocation(pathname: string): NavigationLocation {
  // Match the case-insensitive routes and optional trailing slashes accepted by React Router.
  const path = pathname.toLowerCase().replace(/\/+$/, '') || '/'
  return pagesByPath.get(path) ?? homeLocation
}

export function getNavigationCurrent(path: string, current: NavigationLocation) {
  if (path === current.page.path) return 'page'
  if (path === current.placePath) return 'location'
}
