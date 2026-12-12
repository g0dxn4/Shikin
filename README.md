# Shikin

<img src="src-tauri/icons/128x128.png" alt="Shikin logo" width="72" height="72">

**Your money, on your terms.**

Shikin is a free, open-source app for keeping track of your money. No subscription, no required sign-up, and your records stay on your computer.

**[Download Shikin for Windows, macOS, or Linux](https://github.com/g0dxn4/Shikin/releases/latest)** · [Which file?](#get-started)

<a href="docs/images/overview-light.webp"><img src="docs/images/overview-light.webp" alt="Shikin Home: net worth with a six-month chart, this month's income, spending and savings, spending by category, and upcoming bills" width="100%"></a>

_Home: net worth, this month at a glance, and bills coming up. All screenshots use made-up demo data._

## What you can do

Use the expense tracker to see where your money went this month. Check how much is left in your budget and how your investments affect your net worth.

Select a picture to see it full size.

<table>
  <tr>
    <td width="33%" valign="top">
      <a href="docs/images/transactions-dark.webp"><img src="docs/images/transactions-dark.webp" alt="Transactions in dark mode: search, filters, spending totals, and purchases grouped by day" width="100%"></a>
      <br><sub><b>Find any purchase.</b> How much went to takeout this month? Filter and see the total.</sub>
    </td>
    <td width="33%" valign="top">
      <a href="docs/images/budgets-light.webp"><img src="docs/images/budgets-light.webp" alt="Budgets in light mode: spent, budget, and amount left for each category" width="100%"></a>
      <br><sub><b>Stay on budget.</b> See what is left for groceries and whether you are ahead of pace.</sub>
    </td>
    <td width="33%" valign="top">
      <a href="docs/images/heatmap-dark.webp"><img src="docs/images/heatmap-dark.webp" alt="Spending heatmap in dark mode: a three-month calendar where brighter days mean more spending" width="100%"></a>
      <br><sub><b>Spot patterns.</b> A calendar shows your biggest spending days.</sub>
    </td>
  </tr>
</table>

Also: bank accounts, cards, cash, stocks, CETES, and crypto in one net worth; rent and pay day that repeat on their own; and savings goals.

<details>
<summary><b>En español, también en el celular</b></summary>
<br>
<a href="docs/images/home-es-mobile.webp"><img src="docs/images/home-es-mobile.webp" alt="Shikin Home in Spanish on a phone-sized screen, with amounts in Mexican pesos" width="260"></a>
<br>
Shikin está en español, con montos en pesos y números al estilo mexicano.
</details>

## Why Shikin

- **Your records, your computer.** No bank login, no account to create.
- **Several currencies.** Pesos and dollars stay separate until you enter an exchange rate. If one is missing, Shikin says so instead of guessing.
- **English and Spanish,** light or dark.

## Get started

1. **Download** from [the latest release](https://github.com/g0dxn4/Shikin/releases/latest):
   - **Windows:** `x64-setup.exe`
   - **Mac:** `aarch64.dmg` for Apple silicon (M1 and newer), `x64.dmg` for Intel
   - **Linux (Intel/AMD):** `AppImage` for most systems, `.deb` for Ubuntu or Debian, `.rpm` for Fedora, or the [install helper](cli/README.md#linux-desktop-installer)
2. **Open Shikin** and pick your language and main currency in Settings. Windows and macOS may warn you at first because Shikin is not signed by Microsoft or Apple.
3. **Add an account**, then type purchases or import a bank file.

## Optional: ask an AI

Shikin has no built-in chat, but you can [connect an assistant](cli/README.md#mcp-server) such as Claude Desktop (Linux and macOS) and ask, “Did I overspend on eating out last month?” A read-only connection cannot change anything. Some assistants send what they read to their company, under that company's privacy rules.

## Questions

**Does it connect to my bank?** No. Import OFX, QFX, or QIF files from your bank, or type purchases. CSV import works only through the [command line](cli/README.md) or an AI assistant.

**Does anything go online?** Shikin checks GitHub for updates. Optional investment prices contact Alpha Vantage, CoinGecko, or Finnhub.

**How do I back up?** Go to Settings → App & data → Data → Export Data. This saves your accounts, transactions, and budgets. Your app preferences and notebook files are not included, so keep a separate copy of those. Restoring a backup replaces your current records.

**Updates?** Shikin offers new versions when it opens. Back up first. If you also use the command line, update the desktop app and open it once, then update the command line.

**Phone app?** No. You can [open Shikin from your phone](cli/README.md#private-hosted-web-access) over Tailscale while your computer runs it, but that page has **no login**: anyone who reaches it can see and change your data.

**What is missing?** Automatic bank sync, recurring transfers between your accounts, installment plans (enter meses sin intereses as monthly charges), and shared use: Shikin is for one person on one computer.

## For developers

[Command line and MCP](cli/README.md) · [Automation](docs/reference/AUTOMATION-WORKFLOWS.md) · [Contributing](docs/guides/CONTRIBUTING.md) · [All docs](docs/README.md) · [Support](SUPPORT.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT License](LICENSE)
