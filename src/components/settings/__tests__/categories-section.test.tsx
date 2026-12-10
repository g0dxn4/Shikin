import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { CategoriesSection } from '../categories-section'
import enCategories from '@/i18n/locales/en/categories.json'
import esCategories from '@/i18n/locales/es/categories.json'

// ResizeObserver polyfill for jsdom
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

const mockFetch = vi.fn().mockResolvedValue(undefined)
const mockUpdate = vi.fn().mockResolvedValue(undefined)
const mockRemove = vi.fn().mockResolvedValue(undefined)
let mockCategories: Array<Record<string, unknown>> = []
let mockFetchError: string | null = null
let mockIsLoading = false

const { mockToastError } = vi.hoisted(() => ({ mockToastError: vi.fn() }))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}))

const translationMap: Record<string, string> = {
  addCategory: 'Add Category',
  newCategory: 'New Category',
  createCategory: 'Create Category',
  saveChanges: 'Save Changes',
  loadError: 'Couldn’t load categories',
  retry: 'Try again',
  groupCount: '{{count}} categories',
  'empty.title': 'No categories yet',
  'empty.description': 'Create categories to organize your transactions and budgets.',
  'empty.group': 'No categories in this group yet.',
  'form.name': 'Name',
  'form.namePlaceholder': 'e.g. Groceries',
  'form.nameRequired': 'Category name is required.',
  'form.type': 'Type',
  'form.color': 'Color',
  'form.icon': 'Icon',
  'types.expense': 'Expense',
  'types.income': 'Income',
  'types.transfer': 'Transfer',
  'common:actions.saving': 'Saving...',
  'common:actions.cancel': 'Cancel',
  'common:actions.delete': 'Delete',
  'pagination.summary': 'Showing {{shown}} of {{total}}',
  'pagination.showMore': 'Show {{count}} more',
  deleteCategory: 'Delete Category',
  deleteDescription: 'Are you sure you want to delete this category? This cannot be undone.',
  'actions.selectColor': 'Select {{color}} color',
  'actions.edit': 'Edit {{name}}',
  'actions.delete': 'Delete {{name}}',
  'actions.selectIcon': 'Select {{icon}} icon',
  'iconPicker.searchPlaceholder': 'Search icons...',
  'iconPicker.noResults': 'No icons match that search.',
}

// The language the mocked `t` names icons in; icon names come from the real locale files.
let activeIconNames: Record<string, string> = enCategories.icons

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      const template =
        translationMap[key] ??
        (key.startsWith('icons.') ? activeIconNames[key.slice('icons.'.length)] : undefined) ??
        key
      return Object.entries(params ?? {}).reduce(
        (value, [param, replacement]) => value.replace(`{{${param}}}`, String(replacement)),
        template
      )
    },
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}))

vi.mock('@/stores/category-store', () => ({
  useCategoryStore: () => ({
    categories: mockCategories,
    isLoading: mockIsLoading,
    fetchError: mockFetchError,
    fetch: mockFetch,
    add: vi.fn(),
    update: mockUpdate,
    remove: mockRemove,
  }),
}))

function category(id: string, name: string, type: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    type,
    color: '#f97316',
    icon: 'utensils',
    sort_order: 1,
    created_at: '2024-01-01T00:00:00Z',
    ...extra,
  }
}

function renderSection() {
  return render(<CategoriesSection id="settings-categories" title="Categories" />)
}

describe('CategoriesSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCategories = []
    mockFetchError = null
    mockIsLoading = false
  })

  it('is a focusable Settings region whose heading carries the add action', () => {
    renderSection()
    const region = screen.getByRole('region', { name: 'Categories' })
    expect(region).toHaveAttribute('id', 'settings-categories')
    expect(region).toHaveAttribute('tabindex', '-1')
    expect(screen.getByRole('heading', { level: 2, name: 'Categories' })).toBeInTheDocument()
    expect(within(region).getByRole('button', { name: /Add Category/i })).toBeInTheDocument()
  })

  it('shows empty state when no categories', () => {
    renderSection()
    expect(screen.getByText('No categories yet')).toBeInTheDocument()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('reports an initial load failure with a retry instead of an empty state', async () => {
    const user = userEvent.setup()
    mockFetchError = 'Database connection failed'

    renderSection()
    expect(screen.getByRole('alert')).toHaveTextContent('Database connection failed')
    expect(screen.queryByText('No categories yet')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the loaded list on screen while a refresh is in flight', () => {
    mockIsLoading = true
    mockCategories = [category('01CAT001', 'Food', 'expense')]

    renderSection()
    expect(screen.getByRole('button', { name: 'Food' })).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('shows a loading state on the first load', () => {
    mockIsLoading = true
    renderSection()
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.queryByText('No categories yet')).not.toBeInTheDocument()
  })

  it('renders the three type groups with counts and full-size actions', () => {
    mockCategories = [
      category('01CAT001', 'Food', 'expense'),
      category('01CAT002', 'Salary', 'income', { color: '#22c55e', icon: 'banknote' }),
    ]

    renderSection()
    const expense = screen.getByRole('list', { name: 'Expense' })
    expect(within(expense).getByRole('button', { name: 'Food' })).toHaveClass('break-words')
    expect(within(screen.getByRole('list', { name: 'Income' })).getByText('Salary')).toBeVisible()
    expect(screen.queryByRole('list', { name: 'Transfer' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Transfer' })).toBeInTheDocument()
    expect(screen.getByText('No categories in this group yet.')).toBeInTheDocument()
    expect(screen.getAllByText('1 categories')).toHaveLength(2)
    expect(screen.getByText('0 categories')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit Food' })).toHaveClass('size-11')
    expect(screen.getByRole('button', { name: 'Delete Food' })).toHaveClass('size-11')
    expect(screen.queryByText('$')).not.toBeInTheDocument()
  })

  it('renders long category groups in pages', async () => {
    const user = userEvent.setup()
    mockCategories = Array.from({ length: 13 }, (_, index) => {
      const suffix = String(index).padStart(2, '0')
      return category(`01CAT${suffix}`, `Expense Cat ${suffix}`, 'expense', { sort_order: index })
    })

    renderSection()

    expect(screen.getByText('Expense Cat 00')).toBeInTheDocument()
    expect(screen.getByText('Expense Cat 11')).toBeInTheDocument()
    expect(screen.queryByText('Expense Cat 12')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Show 1 more/i }))

    expect(screen.getByText('Expense Cat 12')).toBeInTheDocument()
  })

  it('confirms before deleting and surfaces the store refusal for a category in use', async () => {
    const user = userEvent.setup()
    mockCategories = [category('01CAT001', 'Food', 'expense')]
    mockRemove.mockRejectedValueOnce(
      new Error('Category cannot be deleted while it is used by existing data.')
    )

    renderSection()
    await user.click(screen.getByRole('button', { name: 'Delete Food' }))
    expect(mockRemove).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('dialog', { name: 'Delete Category' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))

    expect(mockRemove).toHaveBeenCalledWith('01CAT001')
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith(
        'Category cannot be deleted while it is used by existing data.'
      )
    )
  })

  it('clears a stale selected category after the category disappears', async () => {
    const user = userEvent.setup()
    mockCategories = [category('01CAT001', 'Food', 'expense')]

    const { rerender } = renderSection()
    await user.click(screen.getByRole('button', { name: 'Food' }))
    expect(screen.getByRole('button', { name: /Save Changes/i })).toBeInTheDocument()

    mockCategories = []
    rerender(<CategoriesSection id="settings-categories" title="Categories" />)

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: /Save Changes/i })).not.toBeInTheDocument()
    })
    expect(screen.getByText('No categories yet')).toBeInTheDocument()
  })

  it('opens add form when Add Category is clicked', async () => {
    const user = userEvent.setup()
    renderSection()

    await user.click(screen.getByRole('button', { name: /Add Category/i }))
    expect(screen.getByText('New Category')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Create Category/i })).toBeInTheDocument()
    expect(screen.getByText('Tag')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select colors.purple color' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it('calls fetch on mount', () => {
    renderSection()
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('localizes color names in English and Spanish without forcing unknown hexes', async () => {
    const user = userEvent.setup()
    expect(Object.keys(enCategories.colors).sort()).toEqual(Object.keys(esCategories.colors).sort())
    expect(enCategories.colors.custom).toBe('Custom')
    expect(esCategories.colors.custom).toBe('Personalizado')
    expect(esCategories.colors.orange).toBe('Naranja')

    mockCategories = [category('01CAT001', 'Food', 'expense', { color: '#112233' })]
    renderSection()
    await user.click(screen.getByRole('button', { name: 'Food' }))

    expect(screen.getByText('colors.custom')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Select colors\./, pressed: true })).toBeNull()
    expect(screen.getByRole('button', { name: 'Select colors.purple color' })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    await user.click(screen.getByRole('button', { name: /Save Changes/i }))
    expect(mockUpdate).toHaveBeenCalledWith('01CAT001', {
      name: 'Food',
      type: 'expense',
      color: '#112233',
      icon: 'utensils',
    })
  })
})

describe('CategoriesSection icon names', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCategories = [category('01CAT001', 'Food', 'expense')]
    mockFetchError = null
    mockIsLoading = false
  })

  afterEach(() => {
    activeIconNames = enCategories.icons
  })

  const openIconPicker = async (user: UserEvent) => {
    renderSection()
    await user.click(screen.getByRole('button', { name: 'Food' }))
    await user.click(screen.getByText('form.chooseIcon'))
    return screen.getByPlaceholderText('Search icons...')
  }

  it('names every picker icon in both languages with matching sets', async () => {
    expect(Object.keys(esCategories.icons).sort()).toEqual(Object.keys(enCategories.icons).sort())

    for (const names of [enCategories.icons, esCategories.icons]) {
      activeIconNames = names
      const user = userEvent.setup()
      const view = renderSection()
      await user.click(screen.getByRole('button', { name: 'Food' }))
      await user.click(screen.getByText('form.chooseIcon'))

      const pickerButtons = screen.getAllByRole('button', { name: /^Select .* icon$/ })
      expect(pickerButtons.length).toBeGreaterThan(30)
      for (const button of pickerButtons) {
        expect(button.getAttribute('aria-label')).not.toContain('icons.')
      }
      view.unmount()
    }
  })

  it('shows Spanish names and searches them, ignoring case and accents, besides the identifier', async () => {
    activeIconNames = esCategories.icons
    const user = userEvent.setup()
    const search = await openIconPicker(user)

    expect(screen.getByRole('button', { name: 'Select Comida icon' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Select Food icon' })).not.toBeInTheDocument()

    await user.type(search, 'viaje')
    expect(screen.getAllByRole('button', { name: /^Select .* icon$/ })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Select Viajes icon' })).toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'EDUCACION')
    expect(screen.getByRole('button', { name: 'Select Educación icon' })).toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'utensils')
    expect(screen.getByRole('button', { name: 'Select Comida icon' })).toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'zzz')
    expect(screen.getByText('No icons match that search.')).toBeInTheDocument()
  })
})
