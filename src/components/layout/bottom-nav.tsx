import { useTranslation } from 'react-i18next'
import { MoreNavigation } from './more-navigation'
import { PRIMARY_PLACES, SETTINGS_PLACE, type NavigationLocation } from './navigation-model'
import { PlaceLink } from './place-link'

export function MobileHeader({ current }: { current: NavigationLocation }) {
  const { t } = useTranslation('common')

  return (
    <header className="bg-surface border-border flex min-h-14 shrink-0 items-center gap-1 border-b px-2 md:hidden">
      <div className="flex min-w-0 flex-1 items-center gap-2 pl-1 text-sm font-semibold">
        <span className="brand-mark" aria-hidden="true">
          S
        </span>
        {t('app.name')}
      </div>
      <MoreNavigation
        current={current}
        side="bottom"
        triggerClassName="mobile-shell-action [&>span]:sr-only"
      />
      <PlaceLink
        item={SETTINGS_PLACE}
        current={current}
        className="mobile-shell-action [&>span]:sr-only"
      />
    </header>
  )
}

export function BottomNav({ current }: { current: NavigationLocation }) {
  const { t } = useTranslation('common')

  return (
    <nav className="native-bottom-nav" aria-label={t('navigation.mobile')}>
      {PRIMARY_PLACES.map((item) => (
        <PlaceLink key={item.path} item={item} current={current} className="bottom-nav-link" />
      ))}
    </nav>
  )
}
