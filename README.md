# Shikin

<img src="src-tauri/icons/128x128.png" alt="Shikin" width="72" height="72">

**Local-first personal finance for desktop and private web access.**

[![CI](https://github.com/g0dxn4/Shikin/actions/workflows/ci.yml/badge.svg)](https://github.com/g0dxn4/Shikin/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/g0dxn4/Shikin)](https://github.com/g0dxn4/Shikin/releases/latest)
[![License: MIT](https://img.shields.io/github/license/g0dxn4/Shikin)](LICENSE)

Shikin is a personal finance app you run yourself. Budgets, accounts, investments, and bills live in local SQLite — no mandatory cloud account. Use the desktop app, optional loopback web access, and optional CLI/MCP automation. There is no built-in chat assistant.

## See it

![Shikin overview in native light appearance, with net worth, monthly cash flow, and spending categories](docs/images/overview-light.webp)

![Shikin transactions in native dark appearance, with search, filters, and a ledger](docs/images/transactions-dark.webp)

_Screenshots show synthetic demo data._

## Features

### Tracking

- Transactions with search, filters, splits, and OFX/QFX/QIF statement import (CSV import goes through the assistant)
- Recurring rules for rent, pay, and utilities
- Accounts: checking, savings, credit card, cash, investment, crypto, and other

### Planning and insights

- Category budgets with a Goals tab for savings goals, and upcoming bills with repeating rules
- Home overview, and Reports with Overview, Net worth, and Heatmap tabs
- Native light and dark appearance; English and Spanish

### Investments and currency

- Holdings in each account's side panel, with optional quotes from Alpha Vantage, CoinGecko, or Finnhub, plus manual prices
- Exchange rates as dated manual currency pairs you enter (no automatic online rate refresh)
- Legacy holdings stay stored; they may need a verified price or valuation identity before converted totals appear

### Automation (optional)

- Every tool is also a CLI command on the same local database; over MCP, the assistant starts with about 20 everyday tools and opens the others by group (cards, goals, investments, backups, and more) when it needs them
- Imports, reconciliation, payments, buckets, backup, audit, and diagnostics
- `shikin tools --json` is the catalog; every built-in tool declares its effects (plugin tools may not; missing `effects` means unaudited, not read-only)
- Connect Claude Desktop, Cursor, or any MCP client — Shikin does not ship a chat UI

### Current limits

- Recurring transfer rules are not supported yet (one-off transfers work)
- Debt payoff, forecast, receivables, and spending insights have no screen; their tools stay available through the CLI and MCP. The debt payoff tool infers card APR as 0% because accounts do not store APR
- Installment plans such as meses sin intereses are not first-class; record each installment as a recurring or monthly card transaction

## Install

Install a **released** desktop build from [GitHub Releases](https://github.com/g0dxn4/Shikin/releases/latest). Released packages do not need developer tools.

| Platform      | Assets                      |
| ------------- | --------------------------- |
| Linux (amd64) | `.deb`, `.rpm`, or AppImage |
| macOS         | `.dmg`                      |
| Windows       | `.msi` or setup `.exe`      |

**Linux helper** (amd64). Interactive by default: it recommends `.deb`, `.rpm`, or AppImage, then can install optional CLI/MCP support.

```bash
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-linux.sh | sh
```

Native `.deb`/`.rpm` packages may need sudo; declining sudo falls back to AppImage. Other Linux architectures are not in the helper — use the release assets above or build from source. Advanced helper flags: [Linux desktop installer](cli/README.md#linux-desktop-installer).

**Optional CLI/MCP** (Linux and macOS), after the desktop app or later:

```bash
curl -fsSL https://raw.githubusercontent.com/g0dxn4/Shikin/main/scripts/install-cli.sh | sh
```

Best tested on **Node.js 24 LTS** with npm. `better-sqlite3@12.8` supports Node 20, 22, 23, 24, and 25. Portable AI skill installers and extra flags: [cli/README.md](cli/README.md).

Desktop builds check GitHub Releases and can install **signed updates** from Settings. Export a backup before you upgrade.

## Backup, restore, and upgrades

- Export a SQLite snapshot from **Settings → Data**. Restoring that database snapshot is validated first, and a rollback copy of the current database is taken before replacement. CSV and statement imports are not full-database snapshots and do not use this restore/rollback path.
- Keep app settings and filesystem notebooks separately when moving machines; a SQLite snapshot is not a full setup backup.
- CLI/MCP restore previews by default. Review the preview before applying it.
- Hosted web cannot restore the database — stop hosted access and restore from the desktop app.
- Legacy holdings stay in the database; they may need a verified price or valuation identity before converted totals appear. Records are not discarded.
- Import statements from **Transactions → Import a bank file** (OFX, QFX, or QIF; CSV goes through the assistant). Maintain coverage and history from **Accounts → Maintain history**. Automation details: [Automation Workflows](docs/reference/AUTOMATION-WORKFLOWS.md).

## Privacy and network

Finance records are stored locally (SQLite under the platform app-data directory). There is no mandatory cloud account.

Shikin is not an offline-only app. Optional market quotes contact Alpha Vantage, CoinGecko, or Finnhub. Optional CLI/MCP clients and external AI tools follow their own privacy practices. Do not assume requests or data never leave the device.

`shikin web` serves the production app on **127.0.0.1** only and, by default, answers only requests addressed to localhost. For private access from another machine on your tailnet, list your machine's Tailscale host name when you start it:

```bash
SHIKIN_WEB_ALLOWED_HOSTS=my-machine.my-tailnet.ts.net shikin web --port 8480
# in another terminal
tailscale serve --bg http://127.0.0.1:8480
```

`SHIKIN_WEB_ALLOWED_HOSTS` takes a comma-separated list of host names; `name` matches any port and `name:port` only that port (a port-less request matches `name:80`/`name:443`). Requests for any other host are refused. The desktop app's hosted web server reads the same variable from the environment the app was launched with. That is private tailnet access, not public SaaS, and it has no login: anyone who can reach the allowed host can use your data. Do not use Tailscale Funnel. Keep the app running (or in the tray) while Settings → General → Hosted web access is on.

## Automation example

```bash
shikin list-accounts
shikin add-transaction --amount 12.50 --type expense --description "Lunch"
shikin finance-sanity-check --days-ahead 14 --redacted
shikin web --port 8480
shikin mcp
```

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

To let an assistant answer questions without being able to change anything, connect it with `--read-only` (or set `SHIKIN_MCP_READ_ONLY=1`). That connection serves only read tools and opens your ledger read-only:

```json
{
  "mcpServers": {
    "shikin": {
      "command": "shikin",
      "args": ["mcp", "--read-only"]
    }
  }
}
```

`shikin tools --json` is the catalog. Every built-in tool declares its effects; a plugin tool without `effects` is unaudited, not read-only. Deletes and database restores preview by default and change nothing until you add `apply: true`; review the preview first. Other destructive tools may write immediately, so confirm first. Tools reject input keys they do not declare, and `get-spending-summary`, `get-budget-status`, `automation-context` and `get-forecasted-cash-flow` answer briefly unless you pass `detail: "full"`. More: [cli/README.md](cli/README.md) and [Automation Workflows](docs/reference/AUTOMATION-WORKFLOWS.md).

## Development

Source work is best tested on **Node.js 24 LTS** and **pnpm 11.1.1**.

```bash
git clone https://github.com/g0dxn4/Shikin.git
cd Shikin
pnpm install
pnpm dev          # http://localhost:1420  (isolated temp DB by default)
```

Current development, CI, and releases use `main`. Create a feature branch from `main` and open the pull request against `main`. Install released versions rather than treating `main` as a stable install target. See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/guides/CONTRIBUTING.md](docs/guides/CONTRIBUTING.md).

## Docs

| Document                                                                    | Description                                |
| --------------------------------------------------------------------------- | ------------------------------------------ |
| [CLI and MCP](cli/README.md)                                                | Install, commands, hosted web, environment |
| [Backend map](docs/reference/BACKEND-MAP.md)                                | CLI, MCP, bridge, and local backend        |
| [Automation workflows](docs/reference/AUTOMATION-WORKFLOWS.md)              | Dry-run writes, provenance, smoke notes    |
| [Frontend map](docs/reference/FRONTEND-MAP.md)                              | Routes, stores, dialogs                    |
| [Database](docs/reference/DATABASE.md)                                      | SQLite schema and migrations               |
| [Contributing](docs/guides/CONTRIBUTING.md)                                 | Setup and conventions                      |
| [Support](SUPPORT.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) | Help, private reports, release notes       |

## License

[MIT](LICENSE) — Copyright (c) 2025 ASF
