import {
  ArrowLeftRight,
  BarChart3,
  House,
  Landmark,
  PiggyBank,
  Settings,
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
  /** Pages reached from inside the place (never listed in navigation); the place stays current. */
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
    ],
  },
  { path: '/budgets', labelKey: 'nav.budgets', fallbackLabel: 'Budgets', icon: PiggyBank },
  { path: '/reports', labelKey: 'nav.reports', fallbackLabel: 'Reports', icon: BarChart3 },
]

export const SETTINGS_PLACE = {
  path: '/settings',
  labelKey: 'nav.settings',
  fallbackLabel: 'Settings',
  icon: Settings,
} satisfies NavigationPlace

export interface NavigationLocation {
  page: NavigationPage
  placePath: string
}

const pagesByPath = new Map<string, NavigationLocation>()
for (const place of [...PRIMARY_PLACES, SETTINGS_PLACE] as readonly NavigationPlace[]) {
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
