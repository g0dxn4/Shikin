import type { ComponentProps } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import type { NavigationPlace } from './navigation-model'

type PlaceLinkProps = Omit<ComponentProps<typeof Link>, 'to' | 'children' | 'aria-current'> & {
  item: NavigationPlace
  current: NavigationPlace
}

export function PlaceLink({ item, current, ...props }: PlaceLinkProps) {
  const { t } = useTranslation('common')
  const Icon = item.icon
  return (
    <Link to={item.path} aria-current={item.path === current.path ? 'page' : undefined} {...props}>
      <Icon size={20} aria-hidden="true" />
      <span>{t(item.labelKey, item.fallbackLabel)}</span>
    </Link>
  )
}
