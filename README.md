# Slop Pacer

A local-first Chrome/Edge extension that combines month-to-date AI usage from:

- Claude
- ChatGPT
- Cursor

Each provider has a configurable monthly budget (default: **$2,000**). The extension
refreshes on a configurable interval (15 minutes by default), keeps normalized daily history locally, and shows both the
combined budget and provider-level detail. History plots Claude, ChatGPT, and Cursor together on a shared daily-dollar chart.

The combined Overview splits spend into Today, Week (Mon–Fri), and Month bars
against a pace-based allowance, with a projected month-end total (proj) and
remaining budget (left). The extension includes rendered Usage-page collectors,
local daily history, session recovery, export/import/reset controls, and in-popup
Overview, History, Settings, and How It Works views.

## Install

Download the latest ZIP from [GitHub Releases](https://github.com/abhinavm24/SlopPacer/releases), unzip it, and load the extracted folder as an unpacked extension from `chrome://extensions` or `edge://extensions`.

The release ZIP already contains the built extension, so nobody needs to run a compile step locally just to install it.

## Development

Requirement: Bun 1.3.14.

```bash
bun install
bun run test
bun run build
```

After building locally, load `dist/` as an unpacked extension from
`chrome://extensions` or `edge://extensions` with Developer mode enabled.

## Releasing

Update the matching versions in `package.json` and `public/manifest.json`, commit and push the change to `main`, then run:

```bash
make release
```

The command requires a clean `main` branch synchronized with `origin/main`. It installs locked dependencies, tests, builds, packages, creates the matching `v<version>` tag, and pushes the tag. GitHub Actions then publishes the ready-to-load ZIP on GitHub Releases.

## Privacy model

- Usage data stays in `chrome.storage.local`.
- Settings can export a versioned local backup or restore one. Restoring a backup
  replaces current Slop Pacer data after confirmation; backup contents are never
  uploaded.
- Cookies, bearer tokens, emails, and raw provider responses are never persisted.
- Host permissions are limited to Claude, ChatGPT, and Cursor.
- The extension reuses an open provider Usage page when available. Otherwise it briefly
  opens one, reads it, and closes only the tab it created. During a manual refresh,
  Cursor's page is temporarily shown because its dashboard defers loading usage data
  while hidden. Scheduled refreshes do this only when enabled in Settings (off by default).
- When a session expires, the extension marks that provider as requiring sign-in. The
  user can open the official provider page with **Sign in**.

## Provider behavior

- Claude and ChatGPT read normalized totals from their rendered Usage pages. Cursor
  additionally reads its rendered cumulative-spend chart and converts it into exact
  daily buckets; those daily values, rather than changes in the headline total, drive
  Cursor history and its current total.
- Private JSON endpoints, bearer tokens, and provider-specific API authentication are
  never inspected or stored.
- If a session expires, the last successful value remains visible and is marked stale.
  Use **Sign in**, finish authentication on the official provider page, and refresh.
