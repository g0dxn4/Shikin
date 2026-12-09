import {
  ArrowLeftRight,
  BarChart3,
  House,
  Landmark,
  PiggyBank,
  Settings,
  type LucideIcon,
} from 'lucide-react'

export interface NavigationPlace {
  path: string
  labelKey: string
  fallbackLabel: string
  icon: LucideIcon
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

const placesByPath = new Map(
  [...PRIMARY_PLACES, SETTINGS_PLACE].map((place): [string, NavigationPlace] => [place.path, place])
)

/** The place the address belongs to; unknown addresses fall back to Home, as the router does. */
export function getCurrentPlace(pathname: string): NavigationPlace {
  // Match the case-insensitive routes and optional trailing slashes accepted by React Router.
  const path = pathname.toLowerCase().replace(/\/+$/, '') || '/'
  return placesByPath.get(path) ?? HOME
}
