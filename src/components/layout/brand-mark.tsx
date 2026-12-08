import { useSyncExternalStore } from 'react'
import { themeTone } from '@/lib/theme'

const TILE = '#0E0D10'
const CREAM = '#FBF9F4'
/** The dark tile's frame; the same artwork as public/shikin-mark.svg, the favicon. */
const TILE_VIEW_BOX = '0 0 793 793'
/**
 * The bare ring (bounds 93-701 x 91-700) framed with about 1/34 of margin per side, so on a light
 * rail it fills the box and carries the dark tile's weight without clipping.
 */
const RING_VIEW_BOX = '74 72 646 646'

/**
 * The tone of the rail the logo sits on. Native appearances carry the `dark` class; a custom
 * theme's rail is its surface (globals.css), whose tone can differ from its page background's.
 */
function railTone() {
  const root = document.documentElement
  if (root.dataset.appearance === 'custom') {
    return themeTone({ background: root.style.getPropertyValue('--color-surface') })
  }
  return root.classList.contains('dark') ? 'dark' : 'light'
}

function subscribeRailTone(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-appearance', 'style'],
  })
  return () => observer.disconnect()
}

/**
 * The Shikin logo. On a dark rail it is the app icon's dark tile with a cream ribbon; on a light
 * rail the ring stands alone and the ribbon turns near-black. Named when `label` is given,
 * decorative otherwise.
 */
export function BrandMark({ label }: { label?: string }) {
  const dark = useSyncExternalStore(subscribeRailTone, railTone) === 'dark'
  const naming = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }

  return (
    <svg
      className="brand-mark"
      viewBox={dark ? TILE_VIEW_BOX : RING_VIEW_BOX}
      xmlns="http://www.w3.org/2000/svg"
      {...naming}
    >
      {dark && <rect width="793" height="793" rx="230" fill={TILE} />}
      <g transform="matrix(1 0 0 -1 0 793)">
        <path
          fill="#A453EC"
          d="M374 701c-91-7-175-57-228-134-19-28-35-63-41-92-3-16-3-42 0-55 15-62 71-113 144-129 21-5 23-5 5 1-45 15-77 46-88 86-2 10-2 40 1 57 6 34 18 63 39 94 54 75 149 112 237 91 74-18 135-70 162-140 5-13 13-43 13-50 0-1 1-2 2-3 2 0 1-3-6-18-38-76-138-138-247-152-64-8-130 1-178 25-46 22-79 57-92 98-1 4-2 8-3 8 0 0 0-6 0-12 1-15 4-33 9-51 2-7 3-14 3-15 1-3 9-24 12-32 38-90 118-157 213-178 26-6 36-7 65-7 34 0 58 3 93 14 109 34 188 126 207 240 10 55 2 120-21 174-2 5-3 8-4 8 0-1 1-5 2-11 2-12 2-50 0-62-8-46-28-88-58-120-5-5-8-9-8-11-1-4-8-20-12-28-31-58-78-97-137-115-59-18-122-9-177 24-14 9-36 26-35 28 0 0 7-1 15-2 58-10 123-5 184 15 35 12 66 26 97 47 90 61 132 148 112 234-23 105-151 183-280 173z"
        />
        <path
          fill="#5832A6"
          d="M400 701c1 0 9-1 17-2 37-7 74-22 105-46 10-7 30-26 31-28 1-1 2-3 4-4 5-5 20-26 26-36 16-26 26-59 30-91 1-13 1-35 0-35-1 0-1-1-1-2 2-5 6-25 6-27 0-1 1-2 2-3 2-1 1-3-5-16-32-64-104-118-194-143-80-23-169-17-232 14-46 22-79 57-92 98-1 4-2 8-3 8-1 0 1-25 3-36 3-21 9-43 11-43 1 0 5-4 10-8 12-13 31-27 46-36 3-2 6-4 6-4 0-2 12-22 18-30 56-78 156-120 248-104 107 19 190 98 221 209 1 3 3 6 3 7 1 1 1 3 1 4 0 4 1 6 3 6 1 0 1 0-1-12-12-61-39-118-74-160-24-28-49-48-83-65-17-9-16-9 5-1 98 38 167 126 185 232 10 55 2 120-21 174-2 5-3 8-4 8 0-1 1-5 2-11 2-12 2-50 0-62-8-46-28-88-58-120-5-5-8-9-8-11-3-11-15-35-28-53-51-75-139-112-225-95-34 7-72 25-99 48-10 8-9 9 8 6 33-6 75-6 112 0 61 8 117 30 167 63 90 61 132 148 112 234-19 87-111 158-220 171-12 2-39 3-34 2z"
        />
        <path
          fill={dark ? CREAM : TILE}
          d="M400 701c1 0 9-1 17-2 46-8 85-27 124-62 6-5 14-12 18-14 11-8 27-22 36-33 62-75 49-175-34-248-91-80-234-110-346-71-58 20-102 61-118 109-1 4-2 8-3 8 0 0 0-6 0-12 1-14 4-31 8-49l3-13 10-11c64-65 171-91 283-68 53 10 100 30 144 59 90 61 132 148 112 234-19 87-111 158-220 171-12 2-39 3-34 2zM671 528c0-1 1-5 2-9 3-18 2-53-2-74-1-6-2-12-2-13 1-29 1-40 0-54-8-74-37-145-80-197-24-28-49-48-83-65-17-9-16-9 5-1 98 38 167 126 185 232 9 50 3 112-16 161-4 12-9 22-9 20z"
        />
      </g>
      {dark && (
        <rect
          x="3.965"
          y="3.965"
          width="785.07"
          height="785.07"
          rx="230"
          fill="none"
          stroke="#fff"
          strokeOpacity=".1"
          strokeWidth="7.93"
        />
      )}
    </svg>
  )
}
