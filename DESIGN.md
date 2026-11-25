# Shikin Native Design System

Production appearance and rollout rules are defined here. The
[`shikin-simple` prototype](designs/shikin-simple/prototype.html) is the approved layout reference
for the simplified shell, Home, and Accounts, not a spec for shipping every prototype screen.
`designs/shikin-native-concept/prototype.html` is an earlier, read-only reference. Never copy sample
records, balances, rates, forecasts, or scenario math from either prototype into production.

Native light remains the new-install default. Native dark is equally supported. A saved custom theme
stays available and is not rewritten when appearance changes. If the appearance preference is absent
and a valid custom theme is stored, that custom appearance remains selected. If both are absent or
invalid, the app uses native light. Custom presets, font modes, and inline token overrides stay in
effect only while appearance is custom.

## Direction

- **Tone:** calm, precise, and local-first. Ink violet is the only action color. Surfaces are
  neutral. Dark surfaces are equal-channel gray, not tinted canvas, glow, or decorative gradient.
- **Typography:** system-native sans for native appearances. Financial figures use tabular numerals.
  Do not add font downloads. Legacy custom font modes remain valid for saved custom themes.
- **Depth:** solid semantic surfaces, 1px hairlines, modest 6–16px radii, and very soft neutral
  shadows. Avoid heavy frames, blur, glow, gradients, and decorative background grids.
- **Motion:** short functional transitions only; always respect reduced motion.
- **Reference restraint:** use the approved prototype for composition. Production uses its own
  semantic tokens, components, data, and calculations. Sure and the legacy prototype are not
  sources of code, assets, fonts, or tokens.

## Semantic palette

Use CSS tokens rather than fixed light or dark values in components.

| Role                | Light     | Dark      | Use                                |
| ------------------- | --------- | --------- | ---------------------------------- |
| Canvas              | `#f5f5f2` | `#101010` | Page background                    |
| Sidebar             | `#eeeeea` | `#0c0c0c` | Navigation rail                    |
| Surface / card      | `#ffffff` | `#181818` | Panels and cards                   |
| Elevated            | `#ffffff` | `#1e1e1e` | Popovers and raised surfaces       |
| Foreground          | `#202124` | `#f4f2ec` | Primary text                       |
| Muted foreground    | `#73777e` | `#a7a8ad` | Secondary text                     |
| Hairline            | `#deded8` | `#3a3a3a` | Panel and rail borders             |
| Control boundary    | `#deded8` | `#6e6e6e` | Inputs and stronger control edges  |
| Selected / muted    | `#deded8` | `#262626` | Neutral chips, not a colored wash  |
| Sidebar selection   | `#ffffff` | `#262626` | Active nav chip on the rail        |
| Filled action       | `#6f29ae` | `#9448d8` | `primary`, white label only        |
| Text / link / focus | `#6f29ae` | `#c4a0e3` | `accent` and focus ring            |
| Positive            | `#18783c` | `#4dcc78` | Income and success; unchanged      |
| Warning             | `#a96108` | `#e9a84d` | Unchanged                          |
| Destructive         | `#c43b3b` | `#f07474` | Expense and destructive; unchanged |

`primary` and `accent` are separate tokens. In light they share the same ink; in dark they do not.
The dark filled action (`#9448d8` on white, about 5.03:1) is not legible as small text on a card
(about 3.53:1). Text, links, icons, and focus use `accent` (`#c4a0e3` on the card, about 8.02:1).
Link buttons use `text-accent`, not `text-primary`.

If a control uses `bg-accent`, its label uses `accent-foreground`. That is white on the deep light
ink and dark text (`#101010`) on the pale dark accent. Do not put white text on the pale dark accent.

Selection and muted surfaces replace the old blue chips with neutral surfaces. Do not reintroduce a
colored canvas, selection wash, glow, or decorative gradient.

Category colors remain user/domain colors and are unchanged. Status colors communicate meaning and
must not be reassigned decoratively.

### Chart series

Keep the series roles. Do not paint history or forecast area washes with `primary` or `accent`; that
turns the field violet. Use `chart-1` for the neutral history wash.

| Token     | Role                                                                 | Light     | Dark      |
| --------- | -------------------------------------------------------------------- | --------- | --------- |
| `chart-1` | Net worth, current month, and the first comparison series            | `#3b362b` | `#e6e1d6` |
| `chart-2` | Positive series and the second comparison series; same as success    | `#18783c` | `#4dcc78` |
| `chart-3` | Expenses and the cool neutral series; also snowball text, so legible | `#44525f` | `#a9b7c4` |
| `chart-4` | Warning series                                                       | `#a96108` | `#e9a84d` |
| `chart-5` | Destructive series                                                   | `#c43b3b` | `#f07474` |

Light `chart-1` is the warm ink corresponding to the dark bone series. Light `chart-3` is the cool
slate corresponding to the dark cool-gray series. Neither is violet. Grid and axis colors stay
neutral. Chart grids, axes, legends, and tooltips use the shared CSS-variable contracts in
`src/lib/constants.ts`.

## Visual-first hierarchy

- Lead financial views with one useful chart, ring, calendar, or track, not a wall of explanations or
  duplicate metric strips. Secondary numbers support the graphic.
- Use compact legends and date, currency, scope, and status chips. Keep incomplete, overdue, and
  unsafe states obvious. Method prose, detailed filters, evidence, and full tables belong on demand,
  with keyboard and screen-reader access preserved.
- A line needs real dated points; a share needs a valid denominator. Empty or incomplete data never
  gets a decorative financial graph. Quantitative widths are not inflated for decoration.
- Primary recorded-balance figures are proper charts, not axisless stretched sparklines: visible
  date and currency-aware value ticks, useful plot height, real elapsed-time spacing, and exact
  data/inspection alternatives. Keep range/display controls content-sized below the plot, aligned
  right, rather than a full-width empty track. See [Financial chart design](docs/reference/FINANCIAL_CHARTS.md).
- Utility screens lead with appearance previews, category icons, and capability tiles, not fake
  financial charts. Prefer fewer default words and clearer visual groups.

## Production rollout

Adopt the five-place shell and the Home, Accounts, and Transactions layouts. Budgets, Reports,
Settings, and their existing tools retain their working routes and capabilities; their prototype
redesigns are not part of this increment. A reference screen, action, or tab is not live until it has
working data and navigation. Keep existing URLs, contextual links, and browser back/forward behavior.

### Shell

- The desktop rail has five primary destinations, in order: Home, Transactions, Accounts, Budgets,
  Reports. Settings is separate. The rail does not expand into nested route groups and never lists
  accounts. Account selection belongs in Accounts or in the current task.
- Mobile keeps the same five destinations in the bottom navigation, with Settings separately
  reachable from the top bar. Reserve space for the bottom bar and safe area.
- Keep one route `h1` and avoid a redundant title-only toolbar. Tabs switch views within a page;
  secondary tools remain reachable through the relevant page or Settings, not a second global nav.
  Pages own filters and actions locally. Do not introduce globally shared financial filter state.

### Home

- Lead with net worth and cash flow. Current net worth is an independent headline with its as-of
  and completeness state; selecting a history range never replaces it. Keep the recorded history
  date and money axes and compact range/display controls. Sparse or unavailable history has a
  truthful fallback, not an invented trend or violet wash. Retain History and Compare capabilities,
  with explicit dates, currencies, conversion, and missing-data states.
- Outflows, Balance sheet, and Coming up share a single equal-width row on desktop and ultrawide,
  with equal gutters, aligned edges, and the same padding, heading rhythm, and detail-link position.
  Small screens stack them in that order. Size the row by content, not fixed heights; do not add
  filler or stretch a long list and two empty panels. Let sparse and localized states breathe.
- Outflows shows selected-period spending and a short category breakdown with monetary amounts.
  If more categories exist, roll them into a labeled remainder and link to the full breakdown for
  the same scope. Show shares only against a valid comparable total.
- Balance sheet leads with signed group totals at the stated date and in the stated base currency.
  Individual accounts are reachable on demand, not a default list. Keep account links, native
  balances, debt signs, and conversion coverage explicit.
- Coming up is a short chronological preview from a stated horizon. Keep dates, currencies, and
  estimated versus known amounts visible. Its link opens the Upcoming tab of Transactions
  (`/transactions?tab=upcoming`), which lists every item the preview omits. Never label a forecast
  amount as recorded spending.

### Transactions

- One workspace with two tabs, All and Upcoming. The tab, filters, sort, page, and selected record
  live in the address, so reload, Back, and Forward restore them. Changing a filter, the sort, or
  the tab restarts paging and clears the selection. `/bills` and `/bill-calendar` replace
  themselves with `/transactions?tab=upcoming`; Transactions stays the current place.
- All leads with compact search, Type, Category, Account, and Period filters. Status, Currency, and
  the needs-attention reason sit under More filters and stay visible as removable chips while that
  disclosure is closed. A custom period takes typed `YYYY-MM-DD` bounds, either of which may be
  open; an invalid or reversed bound is explained and never written to the address.
- Matching, Income, and Spending describe the whole filtered scope, never the current page, in
  three equal-width modules aligned with the list below. Currencies are listed separately and never
  added. Pending, transfer, excluded, and staged rows are listed but are not money. A scope that is
  loading, unavailable, or incomplete says so instead of showing zero. A true empty ledger and a
  filter with no match are different states.
- The list pages by 25, 50, or 100 rows and sorts by date, amount, or description. It points to the
  assistant for unclassified rows; it never classifies in bulk. Adding, editing, and deleting, bank
  file import (OFX, QFX, and QIF; the account decides the currency when the file carries none), and
  repeating rules are reached from the toolbar.
- The selected record opens in a right sheet below 1920 px and docks beside the list from 1920 px
  up, where the list scrolls on its own and the dock keeps its place. Exactly one inspector exists
  at any width, and resizing changes its presentation, not the record. The inspector shows the
  recorded facts, split parts, and transfer destination, offers quick category and account
  corrections, and keeps protected records (splits, transfers, finalized rows) read-only with a
  pointer to their own workflow. Edit, consumption classification, identity binding, and delete
  start from it; delete states that the balance effect is reversed and that the assistant can undo.
- Upcoming pairs the Due schedule with the Repeating rules in two equal-width panels from the
  `xl` breakpoint, stacked below it. The schedule covers the next 30 days with overdue, next 7 day,
  and 8–30 day counts, recorded card statements beside projected rule dates, and ten items per
  page. Repeating rules can be added, edited, paused, and resumed in place. One on-demand monthly
  cost estimate is a planning figure per currency from active repeating expenses, labeled as such
  and never added to balances or recorded spending. There is no paid or remaining history.

### Accounts

- Use grouped account rows and a compact balance summary, not a permanent account rail or a grid
  of nested cards. Keep native balances, debt signs, and FX coverage visible; account names link to
  their detail pages. Keep account actions and analysis reachable within the appropriate context.
- Wide account detail keeps the account summary fixed in the workspace while the ledger scrolls
  independently. The ledger remains the working surface, including filters, pagination, and record
  inspection. On narrow screens, place account context before the ledger in reading order, with no
  separate scroll pane. Keep recorded history readable; empty, single-point, and unchanged history
  must be explicit rather than drawn as an invented line.

### Retained workspaces

- Planning and reporting tools are data-led. Budgets retain a full-width primary section and compact
  supporting analysis. Charts, mixes, and scenarios may only show recorded or explicitly
  calculated data. Do not fabricate series, sample balances, or decorative charts. Do not
  add incompatible currencies, overlapping plans, or independent recurring estimates. Incomplete FX
  or coverage stays incomplete, never zero.

## Shared presentation vocabulary

- `PageToolbar`: compact page-owned filters/actions row; never renders the route title.
- `NativePanel`: semantic bordered section/article/div surface.
- `MetricStrip` and `MetricItem`: compact comparable summary values.
- Existing buttons, inputs, badges, dialogs, sheets, filter pills, progress, stat rows, pagination,
  and charts use semantic native tokens. Filled actions use `bg-primary text-primary-foreground`.
  Small accent text and links use `text-accent`.

Keep interfaces dense enough for financial work, but provide 44px mobile targets and visible keyboard
focus. Preserve chart headings, legends, dates, accessible data alternatives, field labels, dialog
focus behavior, and destructive confirmations.
