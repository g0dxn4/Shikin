import { useTranslation } from 'react-i18next'
import { BrandMark } from './brand-mark'
import { PRIMARY_PLACES, SETTINGS_PLACE, type NavigationLocation } from './navigation-model'
import { PlaceLink } from './place-link'

export function Sidebar({ current }: { current: NavigationLocation }) {
  const { t } = useTranslation('common')

  return (
    <aside className="native-sidebar" aria-label={t('navigation.primary')}>
      <BrandMark label={t('app.name')} />
      <nav className="grid gap-1" aria-label={t('navigation.main')}>
        {PRIMARY_PLACES.map((item) => (
          <PlaceLink key={item.path} item={item} current={current} className="rail-link" />
        ))}
      </nav>
      <div className="mt-auto grid gap-1 pt-3">
        <PlaceLink item={SETTINGS_PLACE} current={current} className="rail-link" />
      </div>
    </aside>
  )
}
