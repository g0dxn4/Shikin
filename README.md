# Shikin

<img src="src-tauri/icons/128x128.png" alt="Shikin" width="72" height="72">

**Open-source, local-first personal finance app: budgeting, expense tracking, investments, and net worth on your own computer.**

[![CI](https://github.com/g0dxn4/Shikin/actions/workflows/ci.yml/badge.svg)](https://github.com/g0dxn4/Shikin/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/g0dxn4/Shikin)](https://github.com/g0dxn4/Shikin/releases/latest)
[![License: MIT](https://img.shields.io/github/license/g0dxn4/Shikin)](LICENSE)

Shikin is a desktop app for Linux, macOS, and Windows that keeps your money records on your machine. Track expenses across bank accounts, credit cards, and cash, and plan budgets and savings goals. Follow stock and crypto holdings alongside your net worth. It is multi-currency: MXN and USD, for example, stay separate until you enter an exchange rate.

Your ledger is a local SQLite file, with no sign-up and no bank login. Two extras are optional: private web access from your own devices over Tailscale, and a command line (CLI) with an MCP server so an AI assistant such as Claude Desktop or Cursor can work with your ledger. Shikin has no built-in chat.

**[Download Shikin](https://github.com/g0dxn4/Shikin/releases/latest)** · [Get started](#get-started) · [Screenshots](#screenshot-tour) · [Features](#features) · [Current limits](#current-limits) · [Changelog](CHANGELOG.md)

<a href="docs/images/overview-light.webp"><img src="docs/images/overview-light.webp" alt="Shikin Home in light appearance: net worth with a six-month chart; income, spent, and saved for the month; Outflows by category; Balance sheet; Coming up bills; and Spending and cash flow" width="100%"></a>

_Home: net worth, the month's income and spending, outflows by category, balance sheet, and what is coming up. All screenshots use synthetic demo data._

> **En español:** Shikin es una app de finanzas personales de código abierto que guarda tus datos en tu computadora. Registra gastos, presupuestos, cuentas e inversiones en pesos mexicanos u otras monedas, con números al estilo mexicano (`9,409.60 MXN`).

## Get started

1. Download the desktop app for your system from [GitHub Releases](https://github.com/g0dxn4/Shikin/releases/latest). No developer tools are needed.

   | Platform      | Download                                              |
   | ------------- | ----------------------------------------------------- |
   | Linux (amd64) | `.deb`, `.rpm`, or AppImage                           |
   | macOS         | `.dmg` for Apple silicon (`aarch64`) or Intel (`x64`) |
   | Windows       | `.msi` or setup `.exe`                                |

2. Open Shikin. Pick your language and appearance in **Settings → General**, and your main currency in **Settings → Money**.
3. Add your first account, then record transactions or import a bank file from **Transactions → Import a bank file**.

That is all you need. The command line and MCP support below are optional.

The macOS and Windows packages are not code-signed by Apple or Microsoft, so your system may warn you the first time you open them. Updates are signed: the desktop app checks GitHub Releases when it starts and can install updates from **Settings**. Export a backup before you upgrade.

**Linux helper** (amd64 only). It asks whether you want `.deb`, `.rpm`, or AppImage, then offers to install the optional CLI and MCP support:

```bash
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh
```

The `.deb` and `.rpm` packages may need sudo; if you decline, the helper installs the AppImage instead. For other Linux architectures, build from source. Helper flags: [Linux desktop installer](cli/README.md#linux-desktop-installer).

## Screenshot tour

Select a picture to open it at full size.

<table>
  <tr>
    <td width="33%" valign="top">
      <a href="docs/images/transactions-dark.webp"><img src="docs/images/transactions-dark.webp" alt="Shikin Transactions in dark appearance: search and filters for type, category, account, and period; spending, income, and matching-count totals with a cumulative spending chart; and the ledger grouped by day" width="100%"></a>
      <br><sub><b>Transactions</b> (dark): search and filters, with spending and income totals for what matches.</sub>
    </td>
    <td width="33%" valign="top">
      <a href="docs/images/budgets-light.webp"><img src="docs/images/budgets-light.webp" alt="Shikin Budgets in light appearance: month-to-date spending with a spent-so-far chart, no budgets over their limit, and a table of category budgets showing percent used against an even-pace mark, spent, budget, and left" width="100%"></a>
      <br><sub><b>Budgets</b> (light): spent, budget, and left for each plan, with an even-pace mark.</sub>
    </td>
    <td width="33%" valign="top">
      <a href="docs/images/heatmap-dark.webp"><img src="docs/images/heatmap-dark.webp" alt="Shikin Reports Heatmap in dark appearance: a three-month Daily Spending Activity calendar where brighter squares mean more spending, the selected day's transactions, totals for spending, active days, highest day, daily average, and most active weekday, and top categories" width="100%"></a>
      <br><sub><b>Reports → Heatmap</b> (dark): daily spending activity, your highest day, and top categories.</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>Spanish on a phone</b>: Home with amounts in Mexican pesos, written the Mexican way</summary>
<br>
<a href="docs/images/home-es-mobile.webp"><img src="docs/images/home-es-mobile.webp" alt="Shikin Home in Spanish on a phone-width screen: Patrimonio neto, Ingresos, Gastado, and Ahorrado, plus Salidas by category, in Mexican pesos with Mexican number style, such as 19,533.25 MXN" width="260"></a>
</details>

## Features

### Everyday tracking

- Expense and income tracking across checking, savings, credit card, cash, investment, crypto, and other accounts
- Transactions with search, filters, splits, and undo through the assistant
- Bank statement import for OFX, QFX, and QIF files, with a preview and duplicate review. CSV import works only through the CLI or an assistant, not from the app
- Repeating rules for rent, pay, and utilities, with an Upcoming tab showing bills and income due in the next 30 days. You can pause, edit, or delete a rule there; deleting one stops future entries and keeps the ones it already created
- Credit card statements, due dates, and payments linked to them

### Budgeting and reports

- Monthly, weekly, or yearly budgets by category, account, or tag, with a Goals tab for savings goals. A past month is compared with the budget as it was then: changing a limit, period, currency, scope, or measure does not rewrite earlier months unless you tick **Also apply this change to past months** in the edit dialog
- A Home overview of net worth, income, spending, and what is coming up
- Reports with Overview, Net worth, and spending Heatmap tabs

### Investments, net worth, and currencies

- Stocks, ETFs, mutual funds, bonds, CETES, and crypto holdings in each account's side panel, with optional price quotes from Alpha Vantage, CoinGecko, or Finnhub, or prices you enter yourself
- A net worth tracker that combines account balances and holdings
- Multi-currency accounts side by side. Amounts in different currencies are added together only when exchange rates you entered cover them; rates are manual, dated currency pairs, with no automatic online rate refresh
- When a figure cannot be worked out, such as a missing exchange rate or price, Shikin says why instead of showing 0

### Language and appearance

- English and Spanish. Spanish uses Mexican number style, for example `9,409.60 MXN`, with chart axes such as `165 k MXN`. In amount fields a point is always the decimal mark.
- Light and dark appearance, and a layout that still works at phone width, which helps with hosted web access

## Current limits

- No automatic bank sync. Bring transactions in by typing them, importing OFX, QFX, or QIF files, or importing CSV through the CLI or an assistant (`import-transactions`); the app itself cannot import CSV.
- Recurring transfers between your own accounts are not supported yet. One-off transfers work. A transfer rule from older data stays visible in Upcoming; you can pause or delete it, but not edit or resume it.
- Budget history starts with 1.3.3. Earlier versions did not record past limits, so Shikin cannot recover them: months before your ledger was upgraded to 1.3.3 use the budget as it was on that day, marked as assumed. Past-month figures use the currency the budget had then, and nothing is converted: the six-month chart leaves out months in a different currency. If a budget's period changed (for example from monthly to weekly), a window that spans the change shows no limit comparison instead of a guess.
- Debt payoff plans, cash-flow forecasts, receivables, and spending insights have no screen; they are available through the CLI and MCP. The debt payoff plan treats card interest (APR) as 0% because accounts do not store it.
- Installment plans such as meses sin intereses are not built in; record each installment as a repeating or monthly card transaction.
- Shikin is built for one person on one computer. Hosted web access has no login (see [Privacy and network](#privacy-and-network)).

## Backup, restore, and upgrades

- Export a database backup from **Settings → App & data → Data**. A backup is a copy of your SQLite database.
- Restoring a backup asks for confirmation and replaces all current data. Shikin checks the file first, refuses a backup made by a newer version of Shikin, and keeps a copy of your current database, so an unusable file leaves your ledger untouched. An interrupted restore recovers on its own or tells you the next step.
- App settings and notebooks are stored outside the database. Copy them separately when moving to another computer; a database backup is not a full setup backup.
- CSV and bank-file imports add transactions; they are not backups and do not use the restore path.
- Hosted web access cannot restore a backup. Stop hosted access and restore from the desktop app.
- Through the CLI or MCP, a restore only shows a preview until you confirm it with `apply`.
- Back up before updating to a version that changes the database (1.3.3 adds budget history). Update the desktop app and the `shikin` CLI together: once the app has upgraded your ledger, an older app or CLI refuses to open it, and a newer CLI reports that the database is not ready until you have started the updated app once so it can finish the upgrade.

## Privacy and network

Your financial records are stored on your computer, in the platform's app-data folder. There is no mandatory cloud account.

Shikin is not an offline-only app. The desktop app checks GitHub for updates, and optional market quotes contact Alpha Vantage, CoinGecko, or Finnhub. CLI/MCP clients and external AI tools you connect follow their own privacy practices. Do not assume that requests or data never leave the device.

### Hosted web access

`shikin web`, or **Settings → Integrations & diagnostics → Hosted web access** in the desktop app, serves Shikin's web interface on **127.0.0.1** only. By default it answers only requests addressed to localhost. For private access from your other devices on your Tailscale network (tailnet), list your machine's Tailscale host name when you start it:

```bash
SHIKIN_WEB_ALLOWED_HOSTS=my-machine.my-tailnet.ts.net shikin web --port 8480
# in another terminal
tailscale serve --bg http://127.0.0.1:8480
```

`SHIKIN_WEB_ALLOWED_HOSTS` takes a comma-separated list of host names. An entry such as `name` matches any port, and `name:port` matches only that port (a request without a port matches `name:80` or `name:443`). Requests for any other host are refused. The desktop app reads the same variable from the environment it was launched with, needs the CLI support and Node.js installed, and must stay running (or in the tray) while hosted access is on.

This is private tailnet access, not a public service, and **it has no login: anyone who can reach the allowed host can see and change your data.** Do not use Tailscale Funnel. Run `tailscale serve reset` to stop sharing.

## CLI and MCP automation (optional)

The CLI works on the same local database as the app, and every tool is also a CLI command. `shikin mcp` is a local MCP server: an MCP client such as Claude Desktop or Cursor can use the same tools; Shikin does not ship its own chat. Over MCP, an assistant starts with a small set of everyday tools and opens other groups (cards, goals, investments, backups, and more) when it needs them.

Install it on Linux or macOS after the desktop app:

```bash
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-cli.sh | sh
```

It needs Node.js and npm; Node.js 24 LTS is best tested, and Node 20, 22, 23, 24, and 25 are supported.

```bash
shikin list-accounts
shikin add-transaction --amount 12.50 --type expense --description "Lunch"
shikin import-transactions --file statement.csv --account-id <account-id>   # CSV: preview only until --apply
shikin finance-sanity-check --days-ahead 14 --redacted
shikin mcp
```

MCP client configuration:

```json
{
  "mcpServers": {
    "shikin": {
      "command": "shikin",
      "args": ["mcp"]
    }
  }
}
```

To let an assistant answer questions without being able to change anything, use `"args": ["mcp", "--read-only"]` (or set `SHIKIN_MCP_READ_ONLY=1`). That connection offers only tools that read and opens your ledger read-only.

Safety notes:

- Deletes and database restores only show a preview until you add `apply: true` (`--apply` in a terminal). Review the preview first. Other destructive tools may write immediately, so confirm before running them.
- `shikin tools --json` is the tool catalog. Every built-in tool declares what it reads and writes; a plugin tool without declared `effects` is unaudited, not read-only.

Commands, environment variables, assistant skills, and answer formats: [cli/README.md](cli/README.md) and [Automation workflows](docs/reference/AUTOMATION-WORKFLOWS.md).

## Development

Source work is best tested on **Node.js 24 LTS** and **pnpm 11.1.1**.

```bash
git clone https://github.com/g0dxn4/Shikin.git
cd Shikin
pnpm install
pnpm dev          # http://localhost:1420  (isolated temp DB by default)
```

Development, CI, and releases use `main`. Create a feature branch from `main` and open the pull request against `main`. Install released versions rather than treating `main` as a stable build. See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/guides/CONTRIBUTING.md](docs/guides/CONTRIBUTING.md).

## Docs

| Document                                                                    | Description                                |
| --------------------------------------------------------------------------- | ------------------------------------------ |
| [CLI and MCP](cli/README.md)                                                | Install, commands, hosted web, environment |
| [Automation workflows](docs/reference/AUTOMATION-WORKFLOWS.md)              | Previews, effects, tool groups, imports    |
| [Backend map](docs/reference/BACKEND-MAP.md)                                | CLI, MCP, bridge, and local backend        |
| [Frontend map](docs/reference/FRONTEND-MAP.md)                              | Routes, stores, dialogs                    |
| [Database](docs/reference/DATABASE.md)                                      | SQLite schema and migrations               |
| [Contributing](docs/guides/CONTRIBUTING.md)                                 | Setup and conventions                      |
| [Support](SUPPORT.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) | Help, private reports, release notes       |

## License

[MIT](LICENSE) — Copyright (c) 2025 ASF
