import type { ComponentProps } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { getNavigationCurrent, type NavigationLocation } from './navigation-model'

type PlaceLinkProps = Omit<ComponentProps<typeof Link>, 'to' | 'children' | 'aria-current'> & {
  item: NavigationLocation['page']
  current: NavigationLocation
}

export function PlaceLink({ item, current, ...props }: PlaceLinkProps) {
  const { t } = useTranslation('common')
  const Icon = item.icon
  return (
    <Link to={item.path} aria-current={getNavigationCurrent(item.path, current)} {...props}>
      <Icon size={20} aria-hidden="true" />
      <span>{t(item.labelKey, item.fallbackLabel)}</span>
    </Link>
  )
}
