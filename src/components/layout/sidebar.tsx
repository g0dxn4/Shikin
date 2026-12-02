import { useTranslation } from 'react-i18next'
import { PRIMARY_PLACES, SETTINGS_PLACE, type NavigationLocation } from './navigation-model'
import { MoreNavigation } from './more-navigation'
import { PlaceLink } from './place-link'

export function Sidebar({ current }: { current: NavigationLocation }) {
  const { t } = useTranslation('common')

  return (
    <aside className="native-sidebar" aria-label={t('navigation.primary')}>
      <img
        className="brand-mark"
        src="/shikin-mark.svg"
        alt={t('app.name')}
        width={34}
        height={34}
      />
      <nav className="grid gap-1" aria-label={t('navigation.main')}>
        {PRIMARY_PLACES.map((item) => (
          <PlaceLink key={item.path} item={item} current={current} className="rail-link" />
        ))}
      </nav>
      <div className="mt-auto grid gap-1 pt-3">
        <MoreNavigation current={current} side="left" triggerClassName="rail-link" />
        <PlaceLink item={SETTINGS_PLACE} current={current} className="rail-link" />
      </div>
    </aside>
  )
}
