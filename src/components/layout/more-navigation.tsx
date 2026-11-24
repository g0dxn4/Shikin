import { useId, useRef } from 'react'
import { Ellipsis } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { SECONDARY_SECTIONS, type NavigationLocation } from './navigation-model'
import { PlaceLink } from './place-link'

interface MoreNavigationProps {
  current: NavigationLocation
  side: 'left' | 'bottom'
  triggerClassName: string
}

export function MoreNavigation({ current, side, triggerClassName }: MoreNavigationProps) {
  const { t } = useTranslation('common')
  const id = useId()
  const navigateOnClose = useRef(false)

  return (
    <Sheet>
      <SheetTrigger asChild>
        <button type="button" className={triggerClassName} title={t('navigation.more')}>
          <Ellipsis size={20} aria-hidden="true" />
          <span>{t('navigation.more')}</span>
        </button>
      </SheetTrigger>
      <SheetContent
        side={side}
        className={
          side === 'bottom'
            ? 'max-h-[82dvh] overflow-y-auto rounded-t-2xl p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]'
            : 'w-full overflow-y-auto p-4 sm:max-w-sm'
        }
        onCloseAutoFocus={(event) => {
          if (!navigateOnClose.current) return
          navigateOnClose.current = false
          event.preventDefault()
          // The sheet's focus trap can outlive the route change during its exit animation.
          document.getElementById('main-content')?.focus({ preventScroll: true })
        }}
      >
        <SheetHeader className="pr-10 text-left">
          <SheetTitle>{t('navigation.more')}</SheetTitle>
          <SheetDescription>{t('navigation.moreDescription')}</SheetDescription>
        </SheetHeader>
        <nav className="mt-4 space-y-4" aria-label={t('navigation.more')}>
          {SECONDARY_SECTIONS.map((section, index) => {
            const labelId = `${id}-${index}`
            return (
              <section key={section.path} aria-labelledby={labelId}>
                <h3 id={labelId} className="mb-1 px-2 text-sm font-semibold">
                  {t(section.labelKey, section.fallbackLabel)}
                </h3>
                <div className="grid gap-1 min-[360px]:grid-cols-2">
                  {section.pages.map((page) => (
                    <SheetClose key={page.path} asChild>
                      <PlaceLink
                        item={page}
                        current={current}
                        className="secondary-page-link"
                        onClick={(event) => {
                          navigateOnClose.current =
                            page.path !== current.page.path &&
                            event.button === 0 &&
                            !(event.metaKey || event.altKey || event.ctrlKey || event.shiftKey)
                        }}
                      />
                    </SheetClose>
                  ))}
                </div>
              </section>
            )
          })}
        </nav>
      </SheetContent>
    </Sheet>
  )
}
