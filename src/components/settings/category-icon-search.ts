const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * Whether an icon matches a picker search. The query is compared with the name shown in the
 * current language, ignoring case and accents ("educacion" finds "Educación"), and with the
 * icon's own identifier, which stays searchable in every language.
 */
export function matchesIconQuery(query: string, slug: string, label: string): boolean {
  const needle = fold(query.trim())
  if (!needle) return true

  return fold(label).includes(needle) || slug.includes(needle)
}
