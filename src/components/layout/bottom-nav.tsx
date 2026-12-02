import { useTranslation } from 'react-i18next'
import { MoreNavigation } from './more-navigation'
import { PRIMARY_PLACES, SETTINGS_PLACE, type NavigationLocation } from './navigation-model'
import { PlaceLink } from './place-link'

export function MobileHeader({ current }: { current: NavigationLocation }) {
  const { t } = useTranslation('common')

  return (
    <header className="bg-surface border-border flex min-h-14 shrink-0 items-center gap-1 border-b px-2 md:hidden">
      <div className="flex min-w-0 flex-1 items-center gap-2 pl-1 text-sm font-semibold">
        <img
          className="brand-mark"
          src="/shikin-mark.svg"
          alt=""
          aria-hidden="true"
          width={24}
          height={24}
        />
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

/**
 * Each place keeps its whole label on one line: columns never shrink below their label. Label
 * size comes from the dock type tokens (`--text-dock`, `--text-dock-narrow` under 360px).
 */
export function BottomNav({ current }: { current: NavigationLocation }) {
  const { t } = useTranslation('common')

  return (
    <nav
      className="native-bottom-nav !grid-cols-[repeat(5,minmax(max-content,1fr))]"
      aria-label={t('navigation.mobile')}
    >
      {PRIMARY_PLACES.map((item) => (
        <PlaceLink
          key={item.path}
          item={item}
          current={current}
          className="bottom-nav-link [&>span]:![overflow-wrap:normal] [&>span]:!hyphens-none [&>span]:!whitespace-nowrap"
        />
      ))}
    </nav>
  )
}
