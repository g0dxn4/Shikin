# Shikin Native Design System

Production appearance and rollout rules are defined here. The
[`shikin-data-forward` prototype](designs/shikin-data-forward/README.md) is the layout reference for
the C ("data-forward") look: a white canvas, hairline rows instead of boxed cards, and totals shown
as large-number tabs joined to one dated chart. It is a reference for composition, not a spec for
shipping every screen. Never copy sample records, balances, rates, budgets, or totals from it into
production.

Native light remains the new-install default. Native dark is equally supported. A saved custom theme
stays available and is not rewritten when appearance changes. If the appearance preference is absent
and a valid custom theme is stored, that custom appearance remains selected. If both are absent or
invalid, the app uses native light. Custom presets, font modes, and inline token overrides stay in
effect only while appearance is custom.

## Direction

- **Tone:** calm, precise, and local-first. Only the important figures are prominent. Ink violet is
  the only action colour. Expenses are plain text; only income is green.
- **Light (C):** a white canvas and white sections separated by 1px hairlines. The rail and the
  selected-item pane are one quiet step darker.
- **Dark (C-dark-B):** C's layout on B's near-black page, with `#1c1c1c` number surfaces, huge
  light-weight figures, and B's green and violet. Dark surfaces are equal-channel greys, never a
  tinted canvas, glow, or gradient.
- **Typography:** system-native sans for native appearances. Figures use tabular numerals and
  their own size, weight, and tracking. No font downloads. Legacy custom font modes remain valid
  for saved custom themes.
- **Depth:** hairlines, not shadows. Sections never cast a shadow (`--shadow-panel: none`); only
  overlays (dialogs, sheets, menus, popovers, chart tooltips) use `--shadow-dialog`. Radii stay
  6–16px. No blur, glow, gradients, or decorative background grids.
- **Width:** wide windows are filled edge to edge. There is no centred column and no global
  max-width. Sibling modules share one size with aligned top and bottom edges, and there are no large
  blank areas. A summary or detail pane stays pinned at full height while its list scrolls.
- **Motion:** short functional transitions only; always respect reduced motion.
- **Reference restraint:** production uses its own semantic tokens, components, data, and
  calculations. Sure and the legacy prototypes are not sources of code, assets, icons, fonts,
  text, or tokens.

## Semantic palette

Use CSS tokens rather than fixed light or dark values in components. The values live in
`src/styles/globals.css`: `@theme` for light, `html[data-appearance='native-dark']` for dark.

| Role                | Token                                    | Light (C)                 | Dark (C-dark-B) | Use                                                                    |
| ------------------- | ---------------------------------------- | ------------------------- | --------------- | ---------------------------------------------------------------------- |
| Canvas              | `background`                             | `#ffffff`                 | `#101010`       | Page background                                                        |
| Rail                | `sidebar`                                | `#f5f5f2`                 | `#0c0c0c`       | Navigation rail                                                        |
| Active rail item    | `sidebar-accent`                         | `#ffffff` + hairline      | `#262626`       | Current place on the rail                                              |
| Surface             | `surface`, `card`                        | `#ffffff`                 | `#1c1c1c`       | KPI module, sections, tables                                           |
| Recessed            | `surface-recessed`                       | `#f6f6f3`                 | `#151515`       | Unselected KPI tabs, selected-item pane, segmented track, quiet insets |
| Raised              | `surface-elevated`, `popover`            | `#ffffff` + shadow        | `#262626`       | Menus, dialogs, sheets, selected segment                               |
| Tint                | `muted`, `secondary`                     | `#f0f0ed`                 | `#262626`       | Hover and skeleton                                                     |
| Selected row        | `row-selected`                           | `#f3f3ef`                 | `#232323`       | The row whose record is open                                           |
| Hairline            | `border`, `sidebar-border`, `chart-grid` | `#ecece7`                 | `#2a2a2a`       | Section and row dividers                                               |
| Strong hairline     | `border-hover`                           | `#deded8`                 | `#3a3a3a`       | Table head rule, group headers                                         |
| Field boundary      | `input`                                  | `#8a8d93`                 | `#6e6e6e`       | Search, select, and input edges                                        |
| Text                | `foreground`                             | `#202124`                 | `#f4f2ec`       | Primary text and expenses                                              |
| Secondary text      | `muted-foreground`, `chart-axis`         | `#66696f`                 | `#a7a8ad`       | Labels, meta, axes                                                     |
| Tertiary            | `subtle`                                 | `#8a8d93` (marks only)    | `#8f9096`       | Unit codes in dark; non-text marks in light                            |
| Filled action       | `primary`                                | `#6f29ae`                 | `#9448d8`       | Filled buttons, white label only                                       |
| Text / link / focus | `accent`, `ring`                         | `#6f29ae`                 | `#c4a0e3`       | Links, icons, focus ring                                               |
| Income              | `income`, `success`                      | `#18783c`                 | `#4dcc78`       | Income amounts and success                                             |
| Expense             | `expense`                                | `var(--color-foreground)` | same            | Expenses are plain                                                     |
| Warning             | `warning`                                | `#935406`                 | `#e9a84d`       | Pending, over budget                                                   |
| Destructive         | `destructive`                            | `#c43b3b`                 | `#f07474`       | Destructive actions and errors                                         |

Contrast (WCAG 2.x, measured and pinned in `src/styles/__tests__/native-palette.test.ts`):

- Every text role is at least 4.5:1 on the canvas, surface, recessed, selected-row, raised, and
  rail surfaces in both themes. The tightest pairs are light destructive on the selected row
  (4.68), light muted text on the selected row (4.95), and dark subtle on raised (4.75).
- Field boundaries, the focus ring, and chart series are at least 3:1 on the canvas and surface.
  Light `input` is 3.33 on white and 3.07 on recessed; dark `input` is 3.34 on `#1c1c1c`.
- Light `subtle` (3.33 on white) is for non-text marks only. Unit codes and other small text use
  `muted-foreground` in light.
- `primary` and `accent` stay separate tokens. The dark filled action `#9448d8` carries a white
  label (5.03:1) but is only 3.39:1 as text on the dark surface. Text, links, icons, and focus use
  `accent` (`#c4a0e3`, 7.70:1 on `#1c1c1c`). Link buttons use `text-accent`, not `text-primary`.
- A control on `bg-accent` uses `accent-foreground`: white on the light ink, `#101010` on the pale
  dark accent.

Custom themes keep their saved eight tokens. The C roles are derived for them:
`surface-recessed` is the surface mixed 4% toward the foreground, `row-selected` 6%,
`chart-primary` is `chart-1`, and `chart-previous` is the muted foreground. Their status colours
are adjusted at runtime to stay at 4.5:1 on the canvas, the surface, and the raised overlay
surface. Custom themes never override `expense`.

Category colours remain user and domain colours and are unchanged. Status colours communicate
meaning and must not be reassigned decoratively.

### Chart series

Keep the series roles. Do not paint history or forecast washes with `primary` or `accent`; that
turns the field violet.

| Token            | Role                                                           | Light                | Dark                    |
| ---------------- | -------------------------------------------------------------- | -------------------- | ----------------------- |
| `chart-primary`  | The KPI module's line or bars                                  | `#44525f`            | `#f4f2ec`               |
| `chart-area`     | The wash under the primary line                                | `rgb(68 82 95 / 9%)` | `rgb(244 242 236 / 7%)` |
| `chart-previous` | Previous period and even-pace guide (dashed)                   | `#8a8d93`            | `#8f9096`               |
| `chart-1`        | Net worth, current month, the first comparison series          | `#3b362b`            | `#e6e1d6`               |
| `chart-2`        | Positive series, the second comparison series; same as success | `#18783c`            | `#4dcc78`               |
| `chart-3`        | The cool neutral series; also snowball text, so legible        | `#44525f`            | `#a9b7c4`               |
| `chart-4`        | Warning series                                                 | `#a96108`            | `#e9a84d`               |
| `chart-5`        | Destructive series                                             | `#c43b3b`            | `#f07474`               |

Grid and axis colours stay neutral. Chart grids, axes, legends, and tooltips use the shared
contracts in `src/lib/constants.ts`. Axis ticks take their size from `--text-axis` through one CSS
rule; charts never set a tick `fontSize`. Y-axis width maths reads the same token through
`readAxisFontSize()` and `axisLabelWidth()` in `src/lib/type-scale.ts`.

## Type

The whole type step lives in the `@theme` block of `globals.css`. Its `--text-*` keys override
Tailwind's `text-xs`…`text-2xl`, so call sites never change. The root font-size stays at the
browser's 16px, so spacing, the 98px rail, and rem height maths are unaffected. The current step is
**M**; S or L is an edit to that one block.

| Token (class)                               | M size / line height                                                           | Use                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `--text-xs` (`text-xs`)                     | 13 / 18px                                                                      | Labels, meta, chips, captions, table heads. **The floor.** |
| `--text-sm` (`text-sm`)                     | 16 / 24px                                                                      | **Body**, rows, inputs, buttons, select values             |
| `--text-base`                               | 18 / 27px                                                                      | Section and list headings, pane title                      |
| `--text-lg` / `--text-xl` / `--text-2xl`    | 20 / 22 / 26px                                                                 | Dialog titles, form amounts                                |
| `--text-axis`                               | 13px                                                                           | Chart ticks                                                |
| `--text-rail`                               | 12px                                                                           | Rail labels (98px rail)                                    |
| `--text-dock` / `--text-dock-narrow`        | 12 / 11px                                                                      | Phone dock; narrow below 360px                             |
| `--text-kpi` (`text-kpi`)                   | light `clamp(30px, 1.85vw, 40px)` / 500; dark `clamp(40px, 2.4vw, 60px)` / 300 | KPI tab values                                             |
| `--text-hero` (`text-hero`)                 | light 50px / 400; dark 56px / 300                                              | Selected-item pane amount                                  |
| `--text-panel-figure` (`text-panel-figure`) | light 34px / 400; dark 38px / 300                                              | Section and metric-strip figures                           |

- No text is below 13px except the rail and dock labels. Never use `text-[10px]`, `text-[11px]`,
  or another arbitrary size under 13px; a source scan in `native-palette.test.ts` enforces it.
- Figure weights come from `--font-weight-figure` (500 light, 300 dark and custom dark), so one
  class serves every theme.
- Multi-currency figures stack one line per currency, main currency first. Currencies are never
  added together. Incomplete or unavailable totals say so; they are never shown as 0.
- Rail and dock labels may wrap between words but never inside a word, in English or Spanish.

## KPI module

`KpiChart` (`src/components/charts/kpi-chart.tsx`) is the one summary for period pages: Home,
Transactions, Accounts, Budgets, and Reports.

- Two to four equal-width tabs with aligned top and bottom edges, joined to one dated chart as wide
  as the tabs. The tabs form a `tablist` with arrow, Home, and End keys; each tab is named by its
  label and its figure is read through `aria-describedby`. The selected tab has a 2px foreground
  marker and sits on the surface; the others are recessed.
- Data rules: one currency per plot, named in the caption; currency chips appear when there are
  several. No points shows the empty text, never a flat line. One point shows a dot and its date.
  Incomplete data shows a message and no plot. Previous period and even pace are dashed
  `chart-previous` lines. An accessible data table is always available.
- Phone: below 36rem of container width the tabs stack as rows (label left, figure right) and the
  plot moves behind "Show chart", so the first record stays on the first phone screen.
- No animation; axes are always dated.

## Lists, panes and sections

- **Sections** are hairline panels (`.native-panel`): surface, 1px `border`, `--radius-xl`, no
  shadow. Never put a bordered box inside a bordered box; use `.native-inset` (recessed fill, no
  border) for a quiet group inside a section.
- **Tables** have a head (`.native-table-head`: `text-xs`/500 muted, a `border-hover` rule) and
  hairline rows (`.native-row`: `--row-height` 52px, 48px on phones, top hairline, one line).
  Head and rows share `--table-columns`, set on the list container. Amounts and dates never
  truncate; names truncate with a `title` and show in full in the pane.
- **Status chips** appear only for exceptions (Pending, over budget, needs attention), never on
  every row. A chip uses its role colour on a tint of itself.
- **Selection**: the open row uses `row-selected` (`aria-selected` or `data-selected`). The
  selected-item pane (`.native-pane`) is recessed with a left hairline, pinned at full height
  while the list scrolls.
- **Day headings** inside lists use `.native-day`: `text-xs`/600 muted, no fill.
- **Notices** use `.native-callout[data-tone]`: an icon plus tone-coloured text, not a tinted box.
- **Segmented controls** use `.native-segmented`: a recessed track; the selected segment sits on
  the raised surface.
- **Shadows** belong to overlays only.

## Visual-first hierarchy

- Period pages lead with the KPI module. Supporting numbers sit in one hairline strip below it,
  not a wall of cards.
- Use compact legends and date, currency, scope, and status chips. Keep incomplete, overdue, and
  unsafe states obvious. Method prose, detailed filters, evidence, and full tables belong on demand,
  with keyboard and screen-reader access preserved.
- A line needs real dated points; a share needs a valid denominator. Empty or incomplete data never
  gets a decorative financial graph. Quantitative widths are not inflated for decoration.
- Recorded-balance figures are proper charts: visible date and currency-aware value ticks, useful
  plot height, real elapsed-time spacing, and exact data alternatives. Range and display controls
  are content-sized below the plot, aligned right. See
  [Financial chart design](docs/reference/FINANCIAL_CHARTS.md).
- Utility screens lead with appearance previews, category icons, and capability tiles, not fake
  financial charts.

## Production rollout

A reference screen, action, or tab is not live until it has working data and navigation. Keep
existing URLs, contextual links, and browser back/forward behaviour.

### Shell

- The desktop rail is 98px wide with five places, in order: Home, Transactions, Accounts, Budgets,
  Reports. Settings is separate. The rail never expands into nested route groups or lists accounts.
- Phones keep the same five places in the bottom dock, with Settings reachable from the top bar.
  Reserve space for the dock and safe area. The app is usable at 320px.
- Keep one route `h1` and no title-only toolbar. Tabs switch views within a page; pages own their
  filters and actions. Do not introduce globally shared financial filter state.

### Home

- The KPI module leads: net worth (with its as-of date and completeness) and the period's
  spending and income. Selecting a history range never replaces the current net worth.
- Outflows, Balance sheet, and Coming up follow as one hairline strip of equal-width sections with
  aligned edges and the same heading rhythm and link position. Small screens stack them in that
  order. Size by content; no filler.
- Outflows lists selected-period spending by category with amounts; extra categories roll into a
  labelled remainder linking to the full breakdown. Balance sheet leads with signed group totals at
  the stated date and base currency; accounts are reachable on demand. Coming up is a short
  chronological preview whose link opens `/transactions?tab=upcoming`. Never label a forecast as
  recorded spending.

### Transactions

- One workspace with two tabs, All and Upcoming. The tab, filters, sort, page, and selected record
  live in the address, so reload, Back, and Forward restore them. Changing a filter, the sort, or
  the tab restarts paging and clears the selection. `/bills` and `/bill-calendar` replace
  themselves with `/transactions?tab=upcoming`.
- All leads with search, Type, Category, Account, and Period filters; Status, Currency, and the
  needs-attention reason sit under More filters and stay visible as removable chips. A custom
  period takes typed `YYYY-MM-DD` bounds; an invalid or reversed bound is explained and never
  written to the address. At 1366px the filters wrap onto at most two lines.
- The KPI tabs (Matching, Income, Spending) describe the whole filtered scope, never the current
  page, and span the list below. Currencies are listed separately and never added. Pending,
  transfer, excluded, and staged rows are listed but are not money. Loading, unavailable, or
  incomplete scopes say so instead of showing zero. An empty ledger and a filter with no match are
  different states.
- The list is a table of hairline rows, paged by 25, 50, or 100 and sorted by date, amount, or
  description. It points to the assistant for unclassified rows; it never classifies in bulk.
  Adding, editing, deleting, bank-file import, and repeating rules are reached from the toolbar.
- The selected record opens in a right sheet below 1920px and docks beside the list from 1920px up,
  where the list scrolls on its own. The pane has no eyebrow label; it shows the recorded facts,
  split parts, and transfer destination, offers quick category and account corrections, and keeps
  protected records read-only with a pointer to their workflow. Delete states that the balance
  effect is reversed and that the assistant can undo.
- Upcoming pairs the Due schedule with Repeating rules in two equal-width sections from `xl`,
  stacked below it. The monthly cost estimate is a labelled planning figure per currency, never
  added to balances or recorded spending.

### Accounts

- The KPI module leads, followed by an account table (grouped rows with native balances, debt
  signs, and FX coverage) and a selected-account pane. `?account=<id>` selects the account and
  opens the pane; the full ledger is "All transactions" (`/transactions?account=<id>`).
- Recorded history in the pane is a real dated chart; empty, single-point, and unchanged history is
  stated, never drawn as an invented line.

### Budgets and retained workspaces

- Budgets lead with the KPI module, then a budget table and a selected-budget pane, matching
  Accounts. Overlapping budgets are never double counted.
- Other planning and reporting tools are data-led and keep their routes. Charts, mixes, and
  scenarios show only recorded or explicitly calculated data. Do not add incompatible currencies,
  overlapping plans, or independent recurring estimates. Incomplete FX or coverage stays
  incomplete, never zero.

## Shared presentation vocabulary

- `KpiChart`: the period summary described above.
- `PageToolbar`: compact page-owned filters and actions; never renders the route title.
- `NativePanel` (`.native-panel`): semantic hairline section, article, or div.
- `MetricStrip` and `MetricItem`: hairline-divided comparable figures; values use
  `text-panel-figure` through `.metric-value`.
- Classes in `globals.css`: `.native-raised` (overlays), `.native-inset`, `.native-callout`,
  `.native-segmented`, `.native-table-head`, `.native-row`, `.native-day`, `.native-pane`,
  `.filter-pill`, `.native-select`.
- Buttons, inputs, badges, dialogs, sheets, menus, progress, stat rows, pagination, and charts use
  the semantic tokens. Filled actions use `bg-primary text-primary-foreground`; small accent text
  and links use `text-accent`.

Keep interfaces dense enough for financial work, with 44px phone targets and visible keyboard
focus. Preserve chart headings, legends, dates, accessible data alternatives, field labels, dialog
focus behaviour, and destructive confirmations.
