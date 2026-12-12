# Contributing to Shikin

Thanks for contributing.

## Branch workflow

- Current development, CI, and GitHub Releases use `main`.
- Create feature branches from `main` using names like `feature/budget-fixes` or `fix/import-parser`.
- Open pull requests against `main`.
- Released versions on GitHub Releases are the install targets. Do not treat `main` as a blanket stable install.

## Before opening a pull request

Quality gates are local commands plus GitHub Actions. Git hooks are not used.

- Run `pnpm check` (lint, typecheck, format, and structure checks)
- Run `pnpm test:run`
- Run `pnpm build` if your change affects app behavior or packaging
- Run `pnpm release:preflight` when your change touches release versions, updater config, or the GitHub release flow

Do not attach databases, `.env` files, or real financial exports to issues or pull requests.

## CI and releases

- CI runs release preflight, `pnpm check`, and the packaged CLI smoke test, which builds the app itself. Playwright runs as two isolated browser jobs, desktop and mobile, each with its own checkout and app.
- On `main`, `pnpm test:run` runs in full in each of three time zones: UTC (canonical run, XDG isolation), Pacific/Kiritimati and Pacific/Pago_Pago (default storage settings). On pull requests the full suite runs in UTC; the two Pacific zones run a subset (all shared-core and CLI tests plus the relevant app areas), unless CI cannot classify the change, in which case they run in full.
- A pull request that only edits `README.md` or the five README screenshots under `docs/images/` skips the full jobs and runs the local README reference check instead. On `main`, that shortcut applies only when the preceding commit has a successful full CI run; otherwise everything runs. Any other file in the change runs everything.
- Create release tags only from `main` after `pnpm release:preflight` passes locally. Maintainers own tagging and GitHub Releases.
- The release workflow always runs tag preflight and the signing and asset checks. It skips its repeat lint, unit and CLI build only when it can prove the exact tagged commit passed every required job of a complete CI run on `main`; otherwise it runs them in full.
- The GitHub release workflow creates a draft release first and publishes it only after signed artifacts and `latest.json` finish uploading.

## Project guide

Source setup is best tested on **Node.js 24 LTS** and **pnpm 11.1.1**. For local setup, code conventions, testing notes, and architecture details, see `docs/guides/CONTRIBUTING.md`.
