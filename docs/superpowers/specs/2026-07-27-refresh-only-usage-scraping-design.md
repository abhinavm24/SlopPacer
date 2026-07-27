# Refresh-only usage scraping

Date: 2026-07-27

## Goal

Make usage collection request-only and guarantee that rendered values come from each
provider's canonical Usage page. Cursor values must represent the local calendar
month-to-date range.

## Scope

This change:

- keeps a minimal content script that only answers `SCRAPE_USAGE`;
- removes timers, mutation observation, publish retries, and unsolicited `PAGE_USAGE`;
- validates provider Usage URLs before scraping;
- skips invalid open tabs and opens a temporary canonical Usage tab instead;
- permits collection only from a scheduled alarm or explicit manual refresh.

Repairing cumulative snapshot reconciliation and legacy history is a follow-up change.

## URL contract

A shared pure helper will validate a URL for a provider and time:

- Claude must match the configured Claude Usage route.
- ChatGPT must match the configured ChatGPT Usage route.
- Cursor must use `https://cursor.com/dashboard/usage` with exactly:
  - `from`: the first day of the current local month;
  - `to`: the current local date.

Query parameter order is irrelevant. Missing, duplicate, unexpected, or incorrect
parameters make the URL invalid. Origin, path, and provider must match exactly.

## Message contract

`SCRAPE_USAGE` will include the expected provider. The content script will:

1. accept only a valid `SCRAPE_USAGE` message;
2. confirm the current URL satisfies the expected provider's URL contract;
3. parse the rendered page and return the result;
4. return `unavailable` when the URL is invalid or usage is not ready.

The content script will not send runtime messages. `PAGE_USAGE` and its background
handler will be removed.

## Collection flow

Manual `REFRESH_ALL` and the refresh alarm are the only collection entry points.
Installation, browser startup, and service-worker startup initialize state and schedule
the alarm without scraping.

For each provider, the collector will:

1. query provider-origin tabs;
2. retain only tabs whose URLs satisfy the canonical Usage-page contract;
3. prefer the active or most recently accessed valid tab;
4. send `SCRAPE_USAGE` with the expected provider;
5. if no valid tab yields usage, open the canonical temporary URL and poll it;
6. close only the temporary tab it created.

For Cursor, existing custom-range tabs are ignored and never navigated.

## Error handling

- Invalid open tabs are skipped silently.
- A temporary page that never becomes scrapeable retains the existing timeout error.
- Authentication detection remains page-parser behavior on a canonical Usage URL.
- Provider failures remain isolated by the existing refresh coordinator.
- No stale page result can arrive after collection through a content-script retry,
  because the content script has no outbound message path.

## Tests

Tests will cover:

- exact Claude and ChatGPT Usage routes;
- Cursor's correct local MTD range;
- missing, custom, duplicate, and unexpected Cursor query parameters;
- collector rejection of invalid open tabs and fallback to a temporary canonical tab;
- reuse of a valid open tab;
- content script response on a valid URL;
- content script refusal on an invalid URL or mismatched provider;
- absence of timers, mutation publishing, and `PAGE_USAGE`;
- no immediate collection on install/startup;
- collection from alarm and manual refresh.

## Success criteria

- Opening or changing a provider page never updates stored usage by itself.
- A custom-range Cursor tab cannot influence MTD state.
- Every accepted page scrape is attributable to a refresh and a validated canonical URL.
- Existing manual and scheduled refresh behavior continues to collect all providers.
