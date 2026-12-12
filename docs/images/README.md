# Product screenshots

These are captures of the running Shikin browser app, not design-prototype renders. The root [README](../../README.md) shows all five: Home as the large picture at the top, Transactions, Budgets, and the Heatmap as clickable thumbnails in the screenshot tour, and the Spanish phone capture in a collapsed section.

| Image                    | Screen            | Language | Appearance   | Viewport                     |
| ------------------------ | ----------------- | -------- | ------------ | ---------------------------- |
| `overview-light.webp`    | Home              | English  | Native light | Desktop, about 1440 wide     |
| `transactions-dark.webp` | Transactions      | English  | Native dark  | Desktop, about 1440 wide     |
| `budgets-light.webp`     | Budgets           | English  | Native light | Desktop, about 1440 wide     |
| `heatmap-dark.webp`      | Reports → Heatmap | English  | Native dark  | Desktop, about 1600 wide     |
| `home-es-mobile.webp`    | Home              | Spanish  | Native light | Phone, 390 wide at 2× pixels |

The English desktop captures alternate light and dark appearance so the README shows both. Each desktop screen is populated with demo budgets, transactions, and daily spending, not an empty state. The Heatmap capture is a little wider than the others.

The Spanish phone capture uses Mexican pesos (MXN) as the main currency, so it shows the Mexican number style the Spanish interface uses, for example `19,533.25 MXN`. The README shows it at phone size rather than full width.

All five use an isolated synthetic dataset. Account names, transactions, balances, investment costs, and manual prices are illustrative, not personal records or live market quotes. No external provider requests were made.

The images are WebP files kept under about 250 KB each. To refresh them, use current production assets with a separate demo database, wait for startup and data loading to finish, and capture through the app's normal navigation, language, and appearance controls. Keep the file names above so the README links stay valid. Do not publish real databases, logs, tokens, or customer information alongside images.

Design studies remain under [`designs/`](../../designs/shikin-data-forward/README.md); they are not substitutes for product screenshots.
