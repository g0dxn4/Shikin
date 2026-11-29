import type { Page } from '@playwright/test'

/** One rendered text run below its WCAG 2.x AA threshold. */
export interface ContrastFailure {
  text: string
  selector: string
  ratio: number
  required: number
  color: string
  background: string
  fontSize: number
  fontWeight: number
}

/**
 * Samples every visible text run on the page (HTML text and SVG chart text) against the colour
 * actually painted behind it, composited from the element up to the canvas. Normal text needs
 * 4.5:1; large text (24px or more, or 18.66px or more at weight 700) needs 3:1. Disabled controls,
 * screen-reader-only text and text over images or gradients are out of scope (WCAG exempts the
 * first two; the last cannot be sampled from styles). Colours are normalised by painting them on a
 * canvas, so color-mix(), oklch() and the custom-theme derivations resolve to real sRGB pixels.
 */
export async function sampleTextContrast(page: Page): Promise<ContrastFailure[]> {
  return page.evaluate(() => {
    type Rgba = [number, number, number, number]
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('2d canvas context unavailable')

    const cache = new Map<string, Rgba>()
    const toRgba = (color: string): Rgba => {
      const cached = cache.get(color)
      if (cached) return cached
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = '#000'
      context.fillStyle = color
      context.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data
      const rgba: Rgba = [r, g, b, a / 255]
      cache.set(color, rgba)
      return rgba
    }
    const over = (top: Rgba, bottom: Rgba, extraAlpha = 1): Rgba => {
      const alpha = top[3] * extraAlpha
      return [
        top[0] * alpha + bottom[0] * (1 - alpha),
        top[1] * alpha + bottom[1] * (1 - alpha),
        top[2] * alpha + bottom[2] * (1 - alpha),
        1,
      ]
    }
    const channel = (value: number) => {
      const v = value / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    const luminance = ([r, g, b]: Rgba) =>
      0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    const ratio = (a: Rgba, b: Rgba) => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (high + 0.05) / (low + 0.05)
    }
    const hex = ([r, g, b]: Rgba) =>
      `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`

    const canvasColor = (): Rgba => {
      const html = toRgba(getComputedStyle(document.documentElement).backgroundColor)
      const body = toRgba(getComputedStyle(document.body).backgroundColor)
      return over(body, over(html, [255, 255, 255, 1]))
    }

    /** null = the backdrop is an image or gradient and cannot be sampled from styles. */
    const backdrop = (element: Element): Rgba | null => {
      const layers: Rgba[] = []
      for (let node: Element | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (style.backgroundImage !== 'none') return null
        const fill = toRgba(style.backgroundColor)
        if (fill[3] > 0) {
          layers.push(fill)
          if (fill[3] >= 1) break
        }
      }
      let color = canvasColor()
      for (const layer of layers.reverse()) color = over(layer, color)
      return color
    }

    const effectiveOpacity = (element: Element) => {
      let opacity = 1
      for (let node: Element | null = element; node; node = node.parentElement) {
        opacity *= Number(getComputedStyle(node).opacity)
      }
      return opacity
    }

    const describe = (element: Element) => {
      const parts: string[] = []
      for (
        let node: Element | null = element;
        node && parts.length < 4;
        node = node.parentElement
      ) {
        const id = node.id ? `#${node.id}` : ''
        const classes = [...node.classList]
          .slice(0, 2)
          .map((name) => `.${name}`)
          .join('')
        parts.unshift(`${node.tagName.toLowerCase()}${id}${classes}`)
        if (id) break
      }
      return parts.join(' > ')
    }

    const failures: ContrastFailure[] = []
    const seen = new Set<Element>()
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent?.trim()
      const element = node.parentElement
      if (!text || !element || seen.has(element)) continue
      seen.add(element)
      if (element.closest('script, style, noscript, template, title, option')) continue
      if (element.closest(':disabled, [aria-disabled="true"], [inert]')) continue
      const style = getComputedStyle(element)
      if (style.visibility !== 'visible' || style.display === 'none') continue
      const box = element.getBoundingClientRect()
      // A 1px clipped box is screen-reader-only text.
      if (element.getClientRects().length === 0 || (box.width <= 1 && box.height <= 1)) continue
      const opacity = effectiveOpacity(element)
      if (opacity < 0.05) continue

      const background = backdrop(element)
      if (!background) continue
      const isSvgText = element instanceof SVGElement
      const ink = toRgba(isSvgText ? style.fill : style.color)
      const fillOpacity = isSvgText ? Number(style.fillOpacity || '1') : 1
      const painted = over(ink, background, opacity * fillOpacity)
      const fontSize = Number.parseFloat(style.fontSize)
      const fontWeight = Number.parseInt(style.fontWeight, 10)
      const large = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700)
      const required = large ? 3 : 4.5
      const measured = ratio(painted, background)
      if (measured + 0.005 < required) {
        failures.push({
          text: text.slice(0, 60),
          selector: describe(element),
          ratio: Math.round(measured * 100) / 100,
          required,
          color: hex(painted),
          background: hex(background),
          fontSize,
          fontWeight,
        })
      }
    }
    return failures
  })
}
