# Changelog

All notable changes to Shikin are documented in this file.

## [Unreleased]

## [1.3.5] - 2026-12-12

This update improves category checks and amount rounding for the command line (CLI) and for assistants connected through MCP. Upgrading from 1.3.4 does not require a database migration or rewrite any previously saved data.

### Changed

- **CLI and MCP install:** The installers now require Node.js 22.13 or newer with npm (24 LTS recommended) and say so up front. A Linux desktop install without the CLI is unchanged.

### Fixed

- **Category checks in the CLI and MCP** no longer report a missing category on an expense that is fully split across categories. The recap labels split expenses as split, and a spike in truly uncategorized spending is kept apart from a category that happens to have the same ID.
- **Entering amounts as numbers** now rounds to the nearest cent using the decimal value as entered, not the computer's approximation, so `1.005` is saved as 1.01. Confirmations show the amount that was saved. Amounts that must be positive are refused (`amount_below_one_centavo`) instead of saved as zero when they would round to zero. This covers transactions, placeholders, splits, subscription charges, recurring amounts, goal targets, additions and withdrawals, and card payments. Fields that may be zero, such as account balances and paid-to-date values, and imports are unchanged.

## [1.3.4] - 2026-12-12

This update makes undo confirmations safer and helps scripts and assistants find the right transactions.

### Changed

- **MCP assistants** now start with the tool that answers a simple question. They use `automation-context` for broad overviews or setup instead of loading it before every task.
- **Category filters** in `query-transactions` now include matching splits and list each transaction only once. `amount` and `splits` still show the whole transaction; `categoryMatchedAmount` shows just the share for that category. For category totals, use `get-spending-summary` with `scope.categoryIds`. After upgrading, restart any category-filtered query that still uses a cursor from an older version once from the first page to avoid missing newly matching rows.

### Fixed

- **Undo the latest change:** If the latest change cannot be undone, Shikin explains why instead of undoing an older change. After previewing with `last: true`, keep `last: true` and pass the preview's `auditId` with `apply: true` to confirm. If a newer change has appeared, preview again.

## [1.3.3] - 2026-12-11

**Back up before upgrading.** Update the desktop app and the `shikin` CLI together, then open the updated app before using the CLI. The app upgrades the database on startup; older versions cannot open the upgraded ledger.

### Added

- **Budget history.** When you change a budget, earlier periods keep the limit, currency, and rules they had. A change made during a period applies to that whole period. Past figures use the budget's currency at the time, and the six-month chart skips months in a different currency. Spending that needs conversion still uses saved exchange rates for the transaction date.
- **Apply a budget edit to past months.** This option is off by default. Turning it on applies the new budget to every period and keeps the previous definitions in the audit history. Budget edits cannot be undone.
- **Delete repeating rules from Upcoming.** Confirm deletion from the rule's row, including for older transfer rules. Entries already posted stay in your ledger.

### Changed

- Budgets that existed before this update had no recorded history. Earlier periods use the budget as it was at upgrade time, marked as assumed. Reports skip the limit comparison if the range spans several budget periods or a switch such as monthly to weekly. Deleting a budget also removes its history and cannot be undone.
- **For scripts and assistants:** Past budget queries now return the budget definition for the requested period, not necessarily today's. See the [automation guide](https://github.com/g0dxn4/Shikin/blob/v1.3.3/docs/reference/AUTOMATION-WORKFLOWS.md#answer-shapes) for the result fields and how to preview edits to past periods.
- The [README](https://github.com/g0dxn4/Shikin/blob/v1.3.3/README.md) has a quick start and new screenshots, including a Spanish mobile view with Mexican number formatting.

### Fixed

- Accounts dialogs keep your draft and focus when the window switches to or from the wide layout.
- Moving an older ledger now preserves pending SQLite changes more reliably if interrupted. Older ledgers whose update records have no dates can now be upgraded in the desktop app or on the web, or restored through the CLI.
- Holdings subtotals that exceed the supported range stay unavailable instead of showing a partial subtotal.
- Upcoming shows each amount's currency only once. Negative amounts use a proper minus sign in English and Spanish.

## [1.3.2] - 2026-12-11

Spanish now shows numbers the Mexican way, and a large round of fixes makes sure your money is never charged twice, lost, or guessed.

### Changed

- Spanish shows numbers the Mexican way: "9,409.60 MXN", with chart axes such as "165 k MXN". English is unchanged.
- In amount fields a point is the decimal mark and a comma only groups thousands ("1,234.50"). An entry that could mean two things, like "12,5", is refused with a hint instead of being guessed.
- A recurring bill you already entered by hand counts as that month's payment: Shikin no longer posts it a second time.
- Bank files (OFX, QFX, QIF): an amount with more than two decimals is refused, and the message names the line, instead of being rounded.
- CSV imports read one number format per file. A file that shows comma grouping imports "1,234" as 1,234.00, and a problem names its line. For scripts and assistants, `import-transactions` accepts an optional `decimalSeparator` to say which format the file uses.

### Fixed

- A paid recurring bill could be charged a second time by automatic posting; it is now recorded once, and a billing date that does not exist (such as the 31st in a short month) is refused.
- A database restore could lose a change that was saved a moment before it. Restores now wait for everything in progress, refuse a backup made by a newer Shikin before touching your data, and leave your current ledger untouched if the file is unusable.
- An interrupted restore now recovers on its own, or keeps your files and tells you the next step in English or Spanish. A damaged ledger can be replaced from a backup when you ask for it.
- Editing an amount in another currency could save a different value than the one shown in the preview, and an editor opened earlier could overwrite newer changes. Both are fixed: what you saw is what is saved, and a stale save is refused.
- Undo could double a split entry's expense or lose its staged state. Undoing a split, and tags on an edited or undone entry, now come back as they were.
- An older statement, balance snapshot, or account edit could overwrite a newer current balance. The newer balance is now kept, in the app and the CLI.
- A date in a bank file could be read as an amount, and large or tiny amounts could lose a cent. Amounts are now read exactly, and a file that changes currency halfway through is refused.
- Card totals now include foreign-currency spending, an unknown limit or cost stays unknown instead of showing 0, and a card payment or statement move in a different currency is refused. A partly paid statement turns overdue only after its due date, and an edit can no longer make an overpayment bigger.
- Home, Net worth and the Heatmap withhold only the figures a partly linked card payment affects, and say why, instead of showing a wrong number. A failed valuation no longer leaves old figures that look current, and opening Net worth no longer writes anything.
- Budgets with no main currency now read each currency as it is instead of silently converting to US dollars, and usage, pace and over-budget come from the exact figures. A currency you picked in a form is no longer replaced by a late-loading value.
- Editing a holding's price keeps its verified listing, a failed edit never reprices other holdings, and tickers such as BRK.B work. Choosing "No verified price yet" really clears the price.
- Form messages, such as a missing account, now appear in your language instead of technical English, and Spanish labels have their accents.
- Assistants and scripts: an account name that matches more than one account is refused, strict recording rejects invalid dates and malformed amounts, redacted output hides names and IDs, and exports keep each entry's stored currency and repeat setting.

## [1.3.1] - 2026-12-10

Totals on the Accounts screen now include what your holdings are worth.

### Changed

- Accounts: the Cash, Investments and Credit card totals now include what your holdings are worth, valued the same way as Net worth, including holdings that are not linked to an account. The chart below a total still shows recorded account balances only and says so.

## [1.3.0] - 2026-12-09

Prepared release notes.

### Security

- Hosted web access now refuses requests for any host name except localhost and the names you list in `SHIKIN_WEB_ALLOWED_HOSTS`, blocking DNS-rebinding attacks from websites. Its file routes have been removed (see Changed). If you use Tailscale Serve, start Shikin with `SHIKIN_WEB_ALLOWED_HOSTS=<your-machine>.<tailnet>.ts.net`; Settings shows this hint.
- A malformed web request can no longer crash the hosted server; it is answered with an error instead.
- AI assistants can no longer turn on plugins over MCP; you enable a plugin yourself with `shikin enable-plugin` in a terminal. Shikin now remembers exactly which plugin files you approved and turns a plugin off if any of them change, including hidden files such as `.DS_Store`, until you approve it again. Plugin folders that contain symbolic links are refused. Plugins you enabled before this update need to be approved once more.
- Updated the libraries Shikin ships with (MCP SDK, React Router, Zod, the web request-handling packages, and the desktop updater and Mac property-list readers) so no known critical or high security advisory remains in the desktop app, CLI, or MCP server. Development tools (Vite, Vitest) were updated too.
- Side effects of those updates: the CLI and MCP now reject `Infinity` and whole numbers of 2^53 or more in a few number fields; for some invalid inputs the list of validation errors is worded differently or is shorter (the input is still rejected), mostly in MCP validation text; text length limits count an emoji as one character instead of two. Building from source now needs Rust 1.88 or newer.
- CLI and MCP deletes now show a preview first and change nothing until you add `apply:true` (`--apply` in a terminal): transactions, accounts, budgets, cashflow buckets, card statements, subscriptions, card payment links, holdings, recurring rules, and category rules. A preview result has `dryRun: true`, `requiresApply: true`, and what would be removed (for a budget, including how many budget periods); where previews carried an `action` field it now reads `would_delete` or `would_archive` instead of `deleted` or `archived`, and the account preview's `aliasesRemoved` is now `wouldRemoveAliases`. Descriptions say which deletes cannot be undone. Only `apply:true` deletes: `dryRun:false` on its own no longer applies anything and fails with `apply_required`; an explicit `apply:false` always previews, for `restore-database` too. **Scripts and assistants that delete must add `apply`.** Deleting a category rule that does not exist now fails instead of reporting success.
- Every CLI and MCP tool now declares what it reads and writes, and MCP clients receive read-only and destructive hints derived from those declarations, so an AI app can warn before a destructive call. A hint applies to the whole tool: `manage-investment`, `manage-recurring-transaction`, `manage-category-rules`, and `manage-receivable` are marked destructive even when used to list or add. `restore-database`, `write-notebook`, `generate-portfolio-review`, and `finance-profile` are marked destructive as well. The command catalog version changed with this (see Fixed for the current value).
- `import-transactions` only reads a regular UTF-8 file of up to 20 MB; folders, pipes, devices, larger files, and invalid text are refused. When the required columns are missing, the result gives a `headerCellCount` and no text from the file, so the tool cannot be used to read other files. For a valid CSV, extra columns with unusual names are counted (`unnamedIgnoredColumnCount`) instead of listed.
- The local data bridge used by hosted web access and development now accepts only the statements the app sends: reads and row changes, plus the one column check and column addition the Accounts screen needs. `ATTACH`, `VACUUM INTO`, other `PRAGMA`s and pragma functions, raw transaction control, and other structure changes are refused.
- Updated `cross-spawn`, used by the MCP library and development tools, to 7.1.1 to close a critical advisory (GHSA-ghv9-86vm-4v8m) and a high one (GHSA-w3gc-668g-rf8f). Shikin's own MCP server does not use the affected Windows code path. The desktop app's `serde_json` and `url` libraries were updated to close newer advisories.

### Breaking changes for assistants and scripts

These affect AI assistants and scripts that use the CLI or MCP; the desktop app is not affected.

- Deletes and database restores need `apply:true` (`--apply` in a terminal). `dryRun:false` alone no longer deletes or restores anything: it fails with `apply_required` and changes nothing.
- Short answers by default: `get-spending-summary`, `get-budget-status`, `automation-context`, and `get-forecasted-cash-flow` now return a short answer and say so in a `detailNote`. Pass `detail:"full"` for the long form. A short spending summary keeps its category, account, or month breakdown, and when categories are cut off it adds one "N other categories" row per currency (`isRemainder: true`) so the rows add up to the total. A short budget status is one row per budget (spent, remaining, percent used, and whether you are over or under pace), the first 25 budgets with `budgetCount` and `budgetsOmitted`; the long form adds contributors, allocations, and conversion provenance. The spending summary's `limit` and `offset` only work with `detail:"full"`, and its full detail now sits under `report`.
- Unknown input keys are rejected. A key a tool does not declare, at any depth, fails with a `validation_error` that names the field you probably meant, instead of being silently ignored. `shikin validate` reports them too.
- `get-upcoming-bills` no longer returns one `summary.totalAmount`. Read `summary.totalsByCurrency` (`totalAmount`, `totalCentavos`, `complete` for each currency). Its `bySource` counts are now `cardStatement` and `savedSchedule` (it used to count credit card, subscription, and recurring bills separately), and each bill's `source` is `card_statement` or `saved_schedule`.
- The debt payoff plan's `minPayment` is now `estimatedMinPayment`, and `totalMinimumPayment` is now `estimatedTotalMinimumPayment`. They are estimates (2% of the balance, at least 25.00), not what a statement says you owe.
- Credit card status: a card whose amount due is not known now has `dueKnown: false` and a `dueNote` instead of an amount due of 0. That covers no statement, a statement with no stored currency, an outdated statement (it ended before the card's last closing date), and, for a card with no closing day, a paid statement past its due date while the card still owes. A currency's `totalAmountToPay` and `totalMinimumDue` are empty (`null`) when none of its cards has a known due.
- Money in receipts and previews is in units with a matching `…Centavos` field (for example `balance` and `balanceCentavos`, `amount` and `amountCentavos` on split parts, and every amount in an account reconciliation plan), never a bare centavo count under a plain name.

### Fixed

- Budgets no longer shows "Untitled transaction" in the side panel while it loads, chart axis labels are no longer cut off, and side panels end level with the list beside them. Home's "Coming up" now loads with the rest of Home, and going back to Home shows the figures you last saw, marked as updating, instead of placeholders.
- Accounts: an amount never shows its currency code twice or breaks inside it on a narrow screen, the balance chart stays inside the side panel, and a holding whose price you enter by hand says "Price may be outdated" when the price is old instead of "Price refresh failed".
- CLI and MCP: credit card status and debt payoff plans no longer add balances in different currencies into one total. They report a total for each currency and a combined main-currency figure only when your saved exchange rates cover every amount; otherwise the combined figure is reported as incomplete with the reason. The single-number totals in their output are empty unless every card shares one currency, and a debt plan with an extra payment across several currencies asks which currency the payment is in.
- CLI and MCP: creating an account, bucket, investment, receivable, or subscription without naming a currency now uses your main currency instead of US dollars. If no main currency is set, nothing is created and the error says so. Amounts in messages show their currency code instead of `$`.
- Investments: the "stale price" check now judges a quote's weekday the same way in every time zone. Before, west of UTC a Friday quote could be flagged stale early on the weekend, and far east of UTC a Friday quote lost its weekend allowance.
- Investments: a price you enter or edit by hand in the app is now dated with your local day, as the CLI already did. Before, the app used the UTC day, which could be a day off in the evening west of UTC or the morning east of it. A price saved that way before this update keeps its old date; if it is dated a day ahead, it stays the one shown for that holding until you enter a price again on a later day.
- CLI and MCP: the CLI and the MCP server now start when reached through a symlink on Linux and macOS: a link to `shikin-bridge` or `shikin-mcp` (hand-made or `pnpm link --global`), or an install whose folder path passes through a symlinked directory. Before, they exited with success and printed nothing.
- The app now refuses dates that do not exist (such as 30 February), amounts above 1,000,000,000.00, a split with only one part, and deleting or moving an entry in a way that would change an archived account's balance, as the CLI and MCP already did. Changing only the date or description of an entry in an archived account is allowed. Entries already saved with such a date or amount can still be opened, corrected, and deleted.
- You can now change only the date of a split entry in the app. CLI and MCP now refuse other money changes to a split entry (account, destination, status) with a `split_financial_edit` result instead of an error.
- CLI and MCP refuse changing an entry between expense and income while it keeps a category of the other kind. When an edit changes or clears the category, in the app or through `update-transaction`, a subcategory that no longer fits is cleared with it; before, the CLI kept the stale subcategory and the app refused to save a change to transfer. `correct-transaction-metadata` still asks for `clearSubcategory` explicitly.
- The app refuses to edit an entry linked to a repeating rule that belongs to another account, as the CLI and MCP already did; ask the assistant to unlink it first.
- Entries created or deleted in the app are now recorded in the change history, so `undo` in the CLI and MCP can reverse them. Undoing a delete now also brings back the entry's subcategory and split parts, and undoing an edit brings back a subcategory the edit cleared; this applies to changes recorded from this version on.
- Currency codes on entries you add or edit by hand, in the app or through CLI and MCP, are stored in capitals. Imported and recurring entries keep the code as written on their account or rule.
- Card payments linked to a card statement are no longer counted as spending or income in figures that cover all accounts. Spending trends, recaps (including their budget lines and biggest expense), spending alerts, the "Other expenses" check, the health score, the cash-flow forecast, and the balance overview's monthly change used to count the payment on top of the card purchases it pays for; the spending summary and Budgets already left it out. In the app, Overview, Spending insights, the Heatmap, and the all-accounts Forecast now leave it out too. Account balances, card statements, and single-account forecasts still show it. If you record card payments as categorised expenses linked to statements, those months' totals drop by the payment; if you do not record the card's own purchases, that money no longer appears in spending or in the forecast at all. Eight tool descriptions say so, and the command catalog version is now `2026-11-20.honest-entries`.
- An entry whose category no longer exists now shows as its own "Deleted category" line ("Categoría eliminada") in every CLI and MCP report and in Overview, Reports, and Budgets, instead of "Uncategorized", "Uncategorized (category)", or an internal ID. The spending summary and budget status no longer call such a period incomplete; `finance-sanity-check` lists such expenses from the last 30 days so you can re-categorise them.
- CLI and MCP: the goal totals in `automation-context` are reported per currency, with the combined figures empty when goals use different currencies, and each goal row carries its currency. `get-spending-recap` returns an empty `totalsByCurrency` list for a period with no activity in any currency instead of an invented US dollar row.
- CLI and MCP: a credit card with no stored currency is reported with an empty currency and listed as unknown instead of being treated as US dollars. `get-balance-overview` no longer fails when an account uses a currency code it cannot convert; the account stays under its own code and the combined figure is reported as incomplete. Tool help now says amounts are in the account's, card's, or record's own currency where it wrongly said main currency.
- Subscription cost is now calculated by one shared rule everywhere, so the CLI and MCP agree with the Reports and Budgets screens. `automation-context` gives exact yearly costs (for example 690.00 instead of 689.88). `list-subscriptions`, `get-subscription-spending`, and the forecast tool's subscription estimates show whole-cent monthly amounts, and their totals are the sum of the listed rows (57.49 instead of 57.50). Cancelled subscriptions are still listed but no longer counted in totals or in the main-currency estimates, and the `list-subscriptions` message says how many are active. A subscription with an invalid stored amount is reported as unknown, with its totals marked incomplete, instead of as a negative number; one such subscription withholds the whole cash-flow forecast, in the app and the CLI. The CLI and MCP forecast no longer counts active subscriptions billed to an archived account, matching the app's Forecast screen.
- Category suggestions follow one shared rule in the app, CLI, and MCP. The CLI and MCP now suggest from partial words and from past transactions, as the app does, with the same confidence values (a partial match is 80%, a history match 60%), and asking them to queue a suggestion can now queue such matches. When a description contains one or more saved patterns, the longest one it contains wins (`UBER EATS 1234` matches `uber eats`, not `uber`), even over a more-used pattern that the text only partly spells; this can change a suggestion in the app. When the text contains no saved pattern, the most-used pattern that contains the text wins, as before. `%` and `_` are literal text in saved patterns and in past descriptions; extra spaces, letter case, and accent encoding are ignored when matching saved patterns; blank patterns can no longer be saved and stored ones never match; a pattern pointing at a deleted category gives no suggestion in the CLI and MCP. A queued suggestion takes the automatic confidence only when it is for the same category. Saving a rule in the CLI or MCP is refused with an explanation when another rule for the same text would still win after the save, or when the save would duplicate an existing rule, instead of reporting success with no effect or failing with a database error.
- Bills no longer assumes US dollars for a recurring bill that has no currency on the rule or its account. The bill stays listed with an "unknown currency" marker, and the monthly run rate is unavailable with a reason naming it. Without a configured main currency, the run rate is unavailable instead of showing zero in the setup-screen currency.
- Bill Calendar gets the same treatment: an unknown-currency bill stays on the calendar but is left out of the month totals with a named reason, and an unconfigured main currency shows unavailable totals instead of amounts in the setup-screen currency.
- Importing a bank file no longer assumes US dollars. The preview and the imported entries use the currency of the account you import into, which matters for QIF files because they carry no currency.
- The delete confirmation for a transaction now says its balance effect will be reversed and that the assistant can undo the deletion.
- Transactions: the "remaining" amount of a split entry showed a dollar sign whatever the currency; it now shows the currency you entered.
- Settings showed "Main currency" twice; it now appears once.
- Transactions: pressing Edit right after clicking another row could edit the previous row; it now edits only the row you selected. Back, a link, or resizing the window while you were editing in the side panel could silently drop your unsaved changes; Shikin now asks "Discard changes?" for Back and keeps your edits when you resize.
- Importing a bank file now requires the account to have a known currency, and the import says which formats it reads (OFX, QFX, and QIF; CSV goes through the assistant).
- Heatmap: the "Current streak · Under $50/day" figure assumed US dollars and is removed; "Active days" now shows how many days the range has. Spanish Reports text has its accents back, and Heatmap and Net worth dates and weekdays follow the app language.
- Goals shows "1 goal" / "2 goals" ("1 meta" / "2 metas") instead of "2 goal(s)".
- CLI and MCP: credit card dues are never guessed. A card with no statement, a statement with no stored currency, an outdated statement, or a paid statement while the card still owes is reported as "amount due unknown" (`dueKnown: false`, with the reason, such as "statement outdated") instead of 0, and the totals say they are incomplete and list the cards left out. A credit balance on a card (money the issuer owes you) is shown as a credit, not as debt or a payment due. The debt payoff plan labels its monthly minimums as estimates.
- CLI and MCP: `get-upcoming-bills` now reads the same saved schedule as the Upcoming tab, so the assistant and the app agree. It lists the saved repeating expenses and unpaid card statements that are still owed, with totals for each currency that say when an amount or currency is unknown. A bill counts as paid only once a posted or cleared entry is recorded for it. Card payments guessed from a card's balance are listed apart as estimates and are never added to a total. The combined main-currency total is empty, with the reason, whenever anything is missing, and an owed card with no statement and no payment due day is listed under `dueDateUnknown` instead of being dropped.
- Two sessions saving the day's account balance snapshot at the same moment (the app and the CLI, for example) can no longer collide.

### Changed

- The "More pages" menu is gone; the sidebar and phone menu hold Home, Transactions, Accounts, Budgets, Reports and Settings. Goals is now a tab on Budgets, Net worth and Heatmap are tabs on Reports, and Categories is a section in Settings. The Extensions, Forecast, Debt payoff, Spending insights and Receivables screens are removed; their data stays, and the CLI and MCP tools for them are unchanged. Old addresses open the new place (for example `/goals` opens Budgets › Goals; `/receivables` and `/investments` open Accounts).
- Investments no longer has its own page. Your holdings are in the side panel of the account that holds them: add, edit, or delete a holding there, refresh prices, and see market value, gain or loss, and cost basis, with a separate total for each currency and no combined total unless every holding has a verified price and exchange rate. Percentages follow the app language, and a currency is no longer shown twice in an amount. Nothing about your holdings changed.
- CLI and MCP: the forecast says which of its figures use your saved exchange rates, and says plainly when the combined main-currency projection is incomplete and why. Account reconciliation previews show amounts in units with a matching `…Centavos` field.
- On wide windows, Reports' Net worth chart and Heatmap calendar grow to fill the window; the Heatmap day panel opens on the range's highest-spending day.
- The app shows the real Shikin logo in the sidebar, the phone header and the browser tab: a ring in the light themes and a ring on a dark tile in the dark themes.
- Pages load more smoothly. What is on screen stays while it refreshes instead of flashing to a skeleton or an empty page, the previous page stays up until the next is ready, and Home appears as one screen. A read that fails now says so instead of looking empty, and busy panels are marked for screen readers.
- CLI and MCP: `shikin mcp --read-only` (or `SHIKIN_MCP_READ_ONLY=1`) gives an assistant a questions-only connection. It lists only tools that read, opens your database read-only, and cannot run anything that writes, so it is safe to hand to an assistant you only want to answer questions.
- CLI and MCP: results are sent as compact JSON, which is lighter for the assistant. Spending, automation-context, and forecast answers are short unless you ask for `detail:"full"`.
- The app’s main navigation now goes directly to Home, Transactions, Accounts, Budgets and Reports. Accounts has its own page rather than a second sidebar. Home groups Outflows, Balance sheet and Coming up into one aligned row on wide screens.
- Transactions is now one list instead of the Timeline, Ledger, and Review modes. Above it you see how many entries match, plus their income and spending, for the whole result rather than just the page shown, kept separate for each currency. You can search and filter by type, category, account, and a period with typed From and To dates, and show 25, 50, or 100 entries per page.
- Click a transaction to see its details in a side panel, including up to 20 earlier entries with the same name in the same account. "Edit Transaction" turns the panel into the edit form with Save and Cancel, with no pop-up; on a very wide window the panel sits beside the list at full height. If you have unsaved changes, clicking another row, a filter, a tab, or a link, pressing Escape, or using the browser's Back button asks "Discard changes?" first.
- Transactions has a new Upcoming tab with what is due in the next 30 days (bills, income, and unpaid card statements) beside your repeating rules, which you add, edit, pause, and resume there. It replaces the Bills and Bill calendar screens; their old addresses open Upcoming, and Home's "Coming up" opens it too. Home and Upcoming read the same schedule, so they agree. The month-by-month paid and remaining history of Bill calendar is gone; Upcoming keeps the monthly cost of repeating bills.
- Classifying many transactions at once is now done by the assistant, and the in-app bulk classifier is removed. A line above the list says how many entries need classifying, with "Show them". "Unclassified" and import-source tags no longer show on every row; they are in the details.
- New look on every page: text is bigger (16px, nothing under 13px apart from the labels under the sidebar icons), rows are separated by hairlines instead of boxes inside boxes, and dark mode uses a near-black palette with light large figures.
- Large figures joined to a dated chart on Home (Net worth, Income, Spent, Saved), Transactions (Spending, Income, Matching), Accounts (one tab per account group), Budgets (Spent, Left, Over budget, with an even-pace line), and Reports. Click a figure to see it over time. Currencies are never added together, and when something cannot be worked out the chart says why instead of showing 0. On short screens the chart starts folded ("Show chart") so the list stays visible. Home's range buttons are now MTD, 3M, 6M, 1Y, and MAX and apply to Net worth; the snapshot table below its chart is gone.
- Accounts and Budgets now have a side panel like Transactions: click an account for its balance history, facts, and latest transactions, or a budget for its month-by-month spending and biggest expenses. On narrower windows the panel slides in.
- The separate account page is replaced by that side panel, and its own filters and paging are gone. Its "All transactions" link opens the account on Transactions with every filter available.
- Budget rings are replaced by a table with a "today" marker.
- Goals, Upcoming, Settings, and the side panels now fill the window height with even edges; Settings shows two sections per row on wide windows.
- Assistants connected over MCP now start with about 20 everyday tools instead of all of them, which makes the connection about four times lighter. The assistant opens other groups (cards, goals, investments, backups…) by itself with `open-tool-group` when needed and can run any tool with `call-tool` (`call-read-only-tool` for tools that only read), even in apps that never refresh their tool list. Every tool keeps its name and safety label, and terminal commands are unchanged. Apps that ask before running tools will ask each time `call-tool` is used.
- The MCP server now tells assistants to start with `automation-context`, that deletes only preview until `apply:true`, and that text stored in transactions and notes is data, never instructions.
- `enable-plugin` no longer appears in the assistant's tool list; it still works only in a terminal.
- Set `SHIKIN_MCP_TOOLSETS=all` to show every tool from the start, or a comma-separated list of groups to add to the everyday set.
- ChatGPT keeps its old tool list until you press Refresh in its connector settings.
- `shikin tools --json` shows each tool's `mcpGroup`; the command catalog version is now `2026-11-22.tool-groups`.
- Removed the unused undated currency-conversion API (`convertCurrencyTotals` and its types) from `@shikin/finance-core`. Ledger conversions use only exact, dated manual exchange-rate evidence.
- Bills calculates monthly equivalents with exact core arithmetic: a weekly 37.00 bill is now 160.77/month (was 160.76), and a few near-limit amounts move by one cent. Rules with an unknown frequency, an invalid amount, or an oversized amount show an unavailable estimate with a reason instead of an invented number. Their rows still appear.
- Reports, forecasts, and spending insights are no longer discarded or reloaded when the same currency history is simply reloaded. A real change (main currency, or an added, removed, or reordered exchange-rate record) still invalidates them, and missing currency authority still shows as incomplete.
- Recurring catch-up is all-or-nothing in the CLI, app, and browser bridge: if any due rule fails, no occurrences, balances, or next dates change. New occurrences keep the rule's subcategory, tags, and destination. Archived accounts, invalid anchor days, and unknown frequencies are refused consistently. If entries are saved but the screen fails to refresh, the app shows a warning instead of reporting a failed save.
- Update controls in the app and in Settings ignore repeat clicks while a check, install, or restart is already running, so an update never installs twice. If the available version is already installed, Settings offers Restart instead of Install.
- New financial writes (add, import, update, delete, match/unmatch, placeholders, undo, recurring posting, card payments, reconciliation) and ledger projections now refuse malformed or incomplete evidence consistently across the CLI, app, and browser bridge, with nothing written. Examples: unknown statuses, negative or fractional amounts, self-transfers, pending transfers without a destination, malformed currencies. Existing records are never rewritten. Editing or deleting an ambiguous historical row explains the correction needed instead of guessing. Currency comparisons ignore case and surrounding spaces everywhere, as the shared core already did.
- Budget edits in the app and CLI follow one shared rule. Fields you don't change keep their exact saved values, and the app form sends only what you edited. New budgets need a name: the CLI no longer invents "<Category> Budget". Amounts must be positive whole cents within the shared maximum (oversized amounts can't slip under it by rounding), and only supported currencies are accepted. Changing a budget's currency still requires re-entering the amount. An explicit empty scope still clears filters and can now repair a damaged stored scope.
- `shikin web` no longer overwrites the calling process's port, hosted-mode, and static-root environment variables when it starts. It passes that configuration to the web host explicitly. Command behavior, ports, storage, and security are unchanged (verified on a packaged build).
- Receivables with any recorded receipt or transaction link can no longer be cancelled or deleted, in either the CLI or the app; their amount, currency, and account are locked once a receipt exists. Cancelling an already-cancelled receivable with nothing received or linked is now a harmless no-op. Archived or missing linked accounts, and amounts too small to store, are refused clearly in both.
- When a transaction, import, correction, identity fix, account maintenance step, or card payment/statement change is saved but the screen fails to refresh afterwards, the app reports it as saved with one separate "view may be out of date" warning, instead of calling it a failed save or saying nothing. Other open transaction pages are marked stale immediately. Import results report incomplete refreshes separately from row errors, and no warning suggests repeating the save.
- Removed the "Pay card" shortcut from the Accounts card menu. It recorded a card payment as a plain transfer, skipping the review, audit trail, and statement link. Record card payments from the card's Statements → Record payment (add a statement first if the card has none).
- Removed the local data bridge's `/api/fs/*` file routes (used by hosted web access and development). No screen used them; they now return 404. The CLI and MCP notebook tools are unaffected.
- The desktop app no longer includes the "open with another program" component, which nothing used, and the desktop app and hosted web access no longer allow connections to `newsapi.org`, the stock-watcher data hosts, or (hosted only) `api.frankfurter.app`; nothing in the app contacted them. Four unused file-permission entries were dropped from the desktop configuration, but the broader app-folder permissions that backup export and restore rely on still cover creating and listing folders there, so file access is not narrower in practice. The unused `.env.example` file is gone.

### Internal structure

- Current database schema metadata (migration names, version, readiness columns) now has a single owner in finance-core, shared by the CLI, desktop/browser adapter, and data bridge. Historical migration vocabularies are pinned. No schema, migration output, or restore behavior changed.
- Removed about 3,700 lines of frontend code no screen could reach (achievements, anomaly detection, health score, education tips, the in-app notebook, and an unused cashflow-buckets panel), their texts, and about 60 unused exports. No screen, stored data, or CLI/MCP tool changed. Unused settings entries from those features stay in existing settings files.
- `pnpm check` now runs a structure guard (`pnpm check:structure`): it fails on circular dependencies, on imports across the finance-core / app / CLI / scripts layers outside the declared seams, on screens or components using the database adapter or inline SQL beyond a frozen list that can only shrink, and on unused files, exports, or modules only tests reach. See CONTRIBUTING.
- The test suite no longer depends on the environment it is started from: every test file runs with a fresh temporary home folder and no inherited Shikin or XDG settings, and a test run stops immediately if it would resolve to a real Shikin data folder. Tests pass in any time zone (CI now also runs them in `Pacific/Kiritimati`, `Pacific/Pago_Pago`, and UTC with the XDG isolation flags) and CI compiles and tests the Rust side on Linux.
- New real-SQLite coverage: plain transfers through both the app store and the CLI (create, edit, delete, refusals leave the database unchanged), and a comparison of the two hand-written copies of migrations 001–020. The bridge transaction and shutdown tests wait on events and a controlled clock instead of fixed delays.
- New advisory gate (`node scripts/advisory-gate.mjs`, run daily in CI and on lockfile changes): fails on critical or high advisories in shipped dependencies, using the higher of the tool's and GitHub's severity, and on unscored advisories anywhere, with a dated, version-specific allowlist (`.github/advisory-allowlist.json`) that fails when an entry expires or goes stale.
- Persisted import-review evidence rules (fingerprint material, same-source identity, decision matching) are shared from finance-core by the CLI importer and in-app statement import. Stored decisions remain compatible across both.
- Gross cash-flow eligibility SQL and report integrity validation are defined once in finance-core reporting. CLI and app report adapters keep their own queries and messages.
- Strict investment instrument identity decoding moved next to its encoder in finance-core valuation. Quote-chart availability is unchanged.
- The local data bridge's database connection, request gate, transaction leases, restore, and shutdown state now have one owner module (`scripts/data-server-session.mjs`). Ordering, lease, restore, and shutdown behavior is unchanged.
- CLI CSV import and `add-transaction` share a typed internal transaction-preparation module (`cli/src/transaction-mutations.ts`) instead of the importer calling the public tool. Tool schemas, previews, and import results are unchanged.
- CLI credit-card statement display amounts, effective status, and bill-entry reads come from one module (`cli/src/statement-read.ts`), used by card tools, automation context, and upcoming bills. Displayed statuses and amounts are unchanged.
- The bulk consumption-classification dialog's session logic (context, preview, apply, receipt) lives in a feature hook (`use-consumption-bulk-session.ts`), separate from allocation rendering. Reviewed payloads and apply protections are unchanged.
- The statement-import dialog's session state and actions live in a feature hook (`use-statement-import-session.ts`). Reviewed-input binding, draft recovery, and commit-after-close refresh are unchanged.
- Transaction full-edit, inline-review, delete, and metadata-only availability come from operation-specific selectors in `transaction-inspection-eligibility.ts` instead of inline page and dialog conditions. Availability and protection-message precedence are unchanged.
- The dashboard `NetWorthPeriod` type lives in `overview-account-comparison-helpers.ts`, removing the only file-level import cycle in the app (type-only). No runtime change.
- Frontend transaction evidence reads, capacity guards, and correction auditing live in `src/lib/transaction-evidence.ts`. Split and card-payment workflows keep their own read schedules.
- Overview chart tick budgets and locale handling come from one policy module (`overview-chart-policy.ts`) shared by the three overview charts. Chart output is unchanged.
- Native (desktop) database schema migration and readiness helpers live in `src/lib/tauri-database-schema.ts`, separate from the connection, queue, and restore lifecycle in `src/lib/database.ts`.
- CLI audit snapshot codecs and generic undo replay live in dedicated modules (`cli/src/{transaction-audit,statement-audit,audit-read,transaction-values}.ts`, `cli/src/tools/undo.ts`). Persisted audit JSON and undo behavior are unchanged.
- Removed three unused account-action exports (`AccountMaintenanceAction`, `CardStatementsAction`, `PaymentEvidenceIcon`); the controlled dialogs and account page are unchanged.
- Removed the unreachable legacy live exchange-rate service (`src/lib/exchange-rate-service.ts`). Dated manual FX remains the only rate authority; stored historical rate data is untouched. Docs no longer claim automatic online rate refresh.
- The local data bridge has an explicit startup entry (`scripts/data-server-runtime.mjs`) and a separate migrations module (`scripts/data-server-migrations.mjs`). Importing them no longer starts a server; `node scripts/data-server.mjs` and `shikin web` behave as before.
- Ledger posting legs (signs, transfer legs, pending/staged/archive eligibility) are built by one finance-core function with closed per-caller compatibility profiles for the CLI, app store, undo, and strict core. Every caller's results are unchanged.
- The investment store's currency-history subscription uses the shared `currencyAuthorityKey` instead of its own copy of the comparison. Freshness behavior is unchanged.
- App and Settings share per-instance update download progress mechanics (`src/hooks/use-update-download-progress.ts`). Their distinct install and restart flows are unchanged.
- Statement import, account maintenance, and legacy import-identity actions keep their post-commit refresh and invalidation steps in dedicated `src/lib/*-actions.ts` modules, separate from persistence. Refresh and invalidation behavior is unchanged.
- The large CLI tool bundles (`audit-and-context`, `data-ops`, `investments-and-subscriptions`) are split into focused modules (transaction queries, spending summary, audit history, automation context, finance sanity, CSV import, export, backup, finance profile, investments, subscriptions, upcoming bills). All 118 tools keep their order, names, schemas, and output; the public inventory now also pins tool order.
- Manual and scheduled investment quote updates share one publication sequence (`src/lib/investment-price-publication.ts`: failures → save → timestamp → holdings refresh). Provider calls, cadence, and partial-failure behavior are unchanged.
- Built-in CLI commands are described once in an ordered descriptor list that drives both Commander registration and catalog discovery. Help text, flags, defaults, aliases, and `tools --json` output are byte-identical.

## [1.2.1] - 2026-10-17

Prepared release notes.

### Private ChatGPT tunnel for existing Docker MCP

- Optional macOS host helper forwards an already installed Shikin MCP server inside a running Docker container over a private outbound OpenAI Secure MCP Tunnel, with LaunchAgent login supervision, readiness checks, and diagnostics.
- Rejected or partial setup cleanup is ownership-safe. Equivalent state-path spellings identify the same installation; interior `..` follows the real parent after existing symlink components, and a path that is itself a symlink is rejected.
- `list-accounts` now declares audited read-only metadata (`effects.readOnly` and MCP `readOnlyHint: true`).

### Upgrade notes

- Back up first.
- No schema migration is introduced from 1.2.0.
- The helper does not install or replace the Docker CLI/MCP bundle, change Compose, or expose a web port.
- If you need the new `list-accounts` `readOnlyHint` live, upgrade the installed CLI/MCP to 1.2.1 through the normal reviewed deployment path. Installing a DMG or checking out this Git tree does not update the container or configure ChatGPT.
- Personal Pro is documented as read/fetch only. Full writes require Business/Enterprise/Edu according to the current ChatGPT tunnel guide. Keep ChatGPT confirmations.
- This release does not claim live Mac or ChatGPT operation. A successful ChatGPT safe read remains required before treating the connection as verified.

## [1.2.0] - 2026-10-04

Prepared release notes.

### Scoped budgets and reports

- Scoped budgets and reports with an explicit currency, account/category/tag inclusions and exclusions, gross cash-flow or classified NET calculations, contributor inspection, and historical comparisons.

### FX, consumption, and recurring estimates

- Direct dated manual FX rates preserve missing-rate incompleteness and keep expense completeness independent.
- Consumption classifications, pinned revisions, independent source coverage, and reviewed bulk changes.
- Separate estimates for recurring rules and subscriptions, with scope limitations made explicit rather than combining potentially overlapping sources.

### Native UI

- Refined native Dashboard, Accounts, Settings, and transaction dialogs, including narrow and keyboard layouts.

### CLI and MCP

- Shared automation catalog is 118 CLI/MCP tools and 123 CLI commands including built-ins. Scoped budget operations extend the existing tools, with audited mutations, write-free dry runs, and filter-bound contributor pagination.

### Repository hygiene and CI

- Versioned inventory in CI, isolated fixtures, and a flaky-test guard.

### Upgrade notes

- Back up first.
- Upgrade desktop and CLI/MCP together (schema 24). Do not reopen migrated data with older clients.
- Stored amounts and denominations are preserved; legacy USD-tagged rows are not automatically reinterpreted.
- Changing a budget currency requires amount re-entry.
- Generic budget delete undo remains unsupported.

## [1.1.0] - 2026-09-20

Prepared release notes. The `v1.1.0` Git tag is created after CI and packaging checks pass.

### Native UI

- Native light and dark appearances with a responsive desktop and mobile shell, grouped navigation, and stacked narrow layouts.
- Overview, accounts, transactions, and related screens follow the native layout; the shell owns the compact route heading.
- Saved custom themes remain available behind advanced appearance controls, and the selected appearance applies at startup.

### Reviewed imports, history, payments, buckets, and valuation

- Reviewed statement imports, staged history, coverage, settlement, exact-row finalization, and reviewed reconciliation-bridge supersession.
- Account history maintenance in Accounts; verified legacy import identity can be bound without inventing original source content.
- Card statement payment evidence with unlink that voids evidence without deleting the source transaction or changing account balances.
- Virtual cashflow buckets with allocate, correct, and reverse flows that preserve original allocations and do not change bank balances.
- Ownership-aware valuation: incomplete prices or FX no longer invent converted totals. Legacy holdings stay stored and may need price or valuation identity configuration.
- Credit-card payments from a cash or deposit account, CETES as an investment type, CSV import/export, and transfer destination handling in the transaction form.
- Database backup export and import in Settings using SQLite’s online backup API.

### CLI and MCP

- Shared automation catalog is 108 CLI/MCP tools and 113 CLI commands including built-ins. `shikin tools --json` is the discovery contract and reports only declared effects.
- Dry-run-first money writes, undo, finance sanity check, trusted-local plugins, backup/restore, runtime diagnostics, and loopback `shikin web`.
- Generic workflows for card payments, credit-card cycle explanation, placeholders, strict recording, tags, subscription-from-transaction, and explicit recap save.

### Validation and preservation

- Stronger transaction mutations with explicit database transactions and parameterized queries, including tag filters.
- Import balance bounds, goal patch writes, identity binding, account provenance guards, and debt-payoff extra-payment validation (including fractional-cent rejection).
- Localization, document-language sync, and accessibility fixes in updated UI flows.

### Repository hygiene and CI

- GitHub Actions workflow for release preflight, `pnpm check`, unit tests, app/CLI builds, and e2e.
- Docs, contributing notes, and `docs/reference/AUTOMATION-WORKFLOWS.md` for provenance, persistence, and smoke coverage.
- Clarified v1 limits for recurring transfer rules, inferred card APR at 0%, and installment-plan modeling.
