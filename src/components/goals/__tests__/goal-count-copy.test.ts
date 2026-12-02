import { describe, expect, it } from 'vitest'
import i18next from 'i18next'
import en from '@/i18n/locales/en/goals.json'
import es from '@/i18n/locales/es/goals.json'

describe('goal count copy', () => {
  it('pluralises the collection count in English and Spanish', async () => {
    const i18n = i18next.createInstance()
    await i18n.init({ resources: { en: { goals: en }, es: { goals: es } }, lng: 'en' })
    const count = (lng: string, value: number) =>
      i18n.getFixedT(lng, 'goals')('hero.goalCount', { count: value })
    expect(count('en', 1)).toBe('1 goal')
    expect(count('en', 2)).toBe('2 goals')
    expect(count('es', 1)).toBe('1 meta')
    expect(count('es', 2)).toBe('2 metas')
  })
})
