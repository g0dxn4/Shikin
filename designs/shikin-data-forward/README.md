# Shikin data-forward prototype

Static, self-contained layout reference for the C ("data-forward") look in light and its dark
pairing with direction B's palette. `DESIGN.md` is the specification; these pages only show
composition. Open each file directly in a browser.

| File                | Shows                                                                        | Theme switch                    |
| ------------------- | ---------------------------------------------------------------------------- | ------------------------------- |
| `transactions.html` | Transactions: KPI tabs joined to one dated chart, hairline rows, docked pane | dark by default; `?theme=light` |
| `accounts.html`     | Accounts: KPI module, account table and selected-account pane                | light by default; `?theme=dark` |
| `budgets.html`      | Budgets: KPI module, budget table and selected-budget pane                   | light by default; `?theme=dark` |

Renders: `transactions-dark-3440.png`, `home-dark-3440.png`, `accounts-3440.png`, `budgets-3440.png`.

Rules:

- Production uses its own tokens (`src/styles/globals.css`), components and data. Do not copy the
  prototype CSS into the app; the colour, type and depth values live in `DESIGN.md` and
  `globals.css`.
- Never copy sample records, balances, rates, budgets or totals into production, fixtures or docs.
- Some comments inside the HTML describe earlier directions; the rendered result is the reference.
