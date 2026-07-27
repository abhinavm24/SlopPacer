# Refresh-only Usage Scraping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make provider scraping pull-only and accept values only from canonical Usage pages, including an exact local month-to-date Cursor range.

**Architecture:** A pure URL helper defines the canonical page contract. The background collector filters candidate tabs and sends provider-scoped `SCRAPE_USAGE` requests; the content script independently validates its current URL before parsing and never publishes data. Only the refresh alarm and `REFRESH_ALL` invoke collection.

**Tech Stack:** TypeScript 7, Chrome Manifest V3 APIs, Zod 4, Vitest 4, pnpm 11.

## Global Constraints

- Keep imports at module scope; do not add inline imports.
- Keep the content script request-only: no timers, observers, retries, or outbound runtime messages.
- Ignore invalid open tabs and open a temporary canonical Usage tab.
- Do not navigate a user's existing tab.
- Do not alter cumulative snapshot reconciliation in this change.
- Do not create git commits unless the user explicitly requests them.

## Execution environment

The current shell has Node.js but no `pnpm` or Corepack. Install dependencies once with
the repository-pinned package-manager version:

```bash
npx --yes pnpm@11.9.0 install --frozen-lockfile
```

Run every package script through `npx --yes pnpm@11.9.0`.

---

## File map

- `src/providers.ts`: canonical provider URL construction and validation.
- `src/types.ts`: provider-scoped `SCRAPE_USAGE` content-message contract.
- `src/content.ts`: minimal request/response scraper.
- `src/collectors.ts`: validated tab selection and request-driven scraping.
- `src/messages.ts`: popup/background message protocol without `PAGE_USAGE`.
- `src/background.ts`: refresh-only collection entry points.
- `src/content-helpers.ts`: delete after its publishing helpers become unused.
- `tests/providers.test.ts`: canonical URL validation.
- `tests/content.test.ts`: minimal content-script behavior.
- `tests/collectors.test.ts`: valid-tab reuse and invalid-tab fallback.
- `tests/messages.test.ts`: reject removed `PAGE_USAGE`.
- `tests/background-concurrency.test.ts`: startup/install do not collect; alarm/manual refresh still do.

---

### Task 1: Canonical provider URL contract

**Files:**
- Modify: `src/providers.ts`
- Modify: `src/types.ts`
- Modify: `tests/providers.test.ts`

**Interfaces:**
- Consumes: `providerUsageUrl(provider: ProviderId, now?: Date): string`
- Produces: `isProviderUsageUrl(provider: ProviderId, candidate: string, now?: Date): boolean`
- Produces: `ContentMessage = { type: "SCRAPE_USAGE"; provider: ProviderId }`

- [ ] **Step 1: Add failing URL-contract tests**

Add these cases to `tests/providers.test.ts`:

```typescript
import { describe, expect, it } from "vitest";
import { isProviderUsageUrl, providerUsageUrl } from "../src/providers";

describe("provider usage URL validation", () => {
  const now = new Date(2026, 6, 17, 12);

  it.each([
    ["claude", "https://claude.ai/new#settings/usage"],
    ["chatgpt", "https://chatgpt.com/#settings/Usage"],
    ["cursor", "https://cursor.com/dashboard/usage?from=2026-07-01&to=2026-07-17"],
  ] as const)("accepts the exact %s Usage URL", (provider, url) => {
    expect(isProviderUsageUrl(provider, url, now)).toBe(true);
  });

  it.each([
    "https://cursor.com/dashboard/usage",
    "https://cursor.com/dashboard/usage?from=2026-07-16&to=2026-07-17",
    "https://cursor.com/dashboard/usage?from=2026-07-01&to=2026-07-16",
    "https://cursor.com/dashboard/usage?from=2026-07-01&to=2026-07-17&team=1",
    "https://cursor.com/dashboard/usage?from=2026-07-01&from=2026-07-02&to=2026-07-17",
    "https://cursor.com/settings?from=2026-07-01&to=2026-07-17",
  ])("rejects non-MTD Cursor URL %s", (url) => {
    expect(isProviderUsageUrl("cursor", url, now)).toBe(false);
  });

  it("rejects malformed and cross-provider URLs", () => {
    expect(isProviderUsageUrl("claude", "not a URL", now)).toBe(false);
    expect(isProviderUsageUrl("claude", "https://chatgpt.com/#settings/Usage", now)).toBe(false);
    expect(isProviderUsageUrl("chatgpt", "https://chatgpt.com/", now)).toBe(false);
  });
});
```

- [ ] **Step 2: Run the focused test and verify failure**

Run:

```bash
npx --yes pnpm@11.9.0 test -- tests/providers.test.ts
```

Expected: failure because `isProviderUsageUrl` is not exported.

- [ ] **Step 3: Implement strict canonical validation**

Add to `src/providers.ts` after `providerUsageUrl`:

```typescript
function sameBaseUrl(actual: URL, expected: URL): boolean {
  return actual.origin === expected.origin
    && actual.pathname === expected.pathname
    && actual.hash === expected.hash;
}

export function isProviderUsageUrl(
  provider: ProviderId,
  candidate: string,
  now = new Date(),
): boolean {
  try {
    const actual = new URL(candidate);
    const expected = new URL(providerUsageUrl(provider, now));
    if (!sameBaseUrl(actual, expected)) return false;

    if (provider !== "cursor") {
      return actual.search === expected.search;
    }

    const actualEntries = [...actual.searchParams.entries()];
    return actualEntries.length === 2
      && actual.searchParams.getAll("from").length === 1
      && actual.searchParams.getAll("to").length === 1
      && actual.searchParams.get("from") === expected.searchParams.get("from")
      && actual.searchParams.get("to") === expected.searchParams.get("to");
  } catch {
    return false;
  }
}
```

Change `ContentMessage` in `src/types.ts`:

```typescript
export type ContentMessage = {
  type: "SCRAPE_USAGE";
  provider: ProviderId;
};
```

- [ ] **Step 4: Run the focused test and type-check**

Run:

```bash
npx --yes pnpm@11.9.0 test -- tests/providers.test.ts
npx --yes pnpm@11.9.0 typecheck
```

Expected: provider tests pass; type-check fails only at existing `SCRAPE_USAGE` call sites that do not yet include `provider`.

- [ ] **Step 5: Review checkpoint**

Confirm the helper rejects extra/duplicate Cursor query parameters and does not change `providerUsageUrl`.

---

### Task 2: Minimal request-only content script

**Files:**
- Modify: `src/content.ts`
- Delete: `src/content-helpers.ts`
- Rewrite: `tests/content.test.ts`

**Interfaces:**
- Consumes: `ContentMessage`, `isProviderUsageUrl`, `parseUsagePage`
- Produces: a response only for a valid provider-scoped `SCRAPE_USAGE` request

- [ ] **Step 1: Replace publishing tests with request-only behavior tests**

Rewrite `tests/content.test.ts` around captured `chrome.runtime.onMessage` listener:

```typescript
// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContentMessage, PageUsageResult } from "../src/types";

type ContentListener = (
  message: ContentMessage,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: PageUsageResult) => void,
) => boolean | undefined;

describe("content usage scraping", () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  async function loadContent(url: string, text: string): Promise<ContentListener> {
    let listener: ContentListener | undefined;
    vi.stubGlobal("location", new URL(url));
    Object.defineProperty(document.body, "innerText", {
      configurable: true,
      value: text,
    });
    vi.stubGlobal("chrome", {
      runtime: {
        onMessage: {
          addListener: vi.fn((value: ContentListener) => {
            listener = value;
          }),
        },
      },
    });

    await import("../src/content");
    return listener!;
  }

  async function scrape(
    listener: ContentListener,
    message: ContentMessage,
  ): Promise<PageUsageResult | undefined> {
    return new Promise((resolve) => {
      listener(message, {}, resolve);
    });
  }

  it("answers SCRAPE_USAGE on the expected provider Usage page", async () => {
    const listener = await loadContent(
      "https://claude.ai/new#settings/usage",
      "$120.00 of $2,000.00 spent",
    );

    await expect(scrape(listener, {
      type: "SCRAPE_USAGE",
      provider: "claude",
    })).resolves.toMatchObject({
      provider: "claude",
      kind: "usage",
      used: 120,
    });
  });

  it("returns unavailable when the provider does not match the page", async () => {
    const listener = await loadContent(
      "https://claude.ai/new#settings/usage",
      "$120.00 of $2,000.00 spent",
    );

    await expect(scrape(listener, {
      type: "SCRAPE_USAGE",
      provider: "cursor",
    })).resolves.toMatchObject({
      provider: "cursor",
      kind: "unavailable",
    });
  });

  it("returns unavailable for a custom Cursor range", async () => {
    const listener = await loadContent(
      "https://cursor.com/dashboard/usage?from=2026-07-16&to=2026-07-17",
      "Your monthly usage $57.06 / $2,000",
    );

    await expect(scrape(listener, {
      type: "SCRAPE_USAGE",
      provider: "cursor",
    })).resolves.toMatchObject({
      provider: "cursor",
      kind: "unavailable",
    });
  });
});
```

- [ ] **Step 2: Run the content test and verify failure**

Run:

```bash
npx --yes pnpm@11.9.0 test -- tests/content.test.ts
```

Expected: failures because the current module publishes automatically, requires runtime status messaging, and does not validate provider URLs.

- [ ] **Step 3: Replace `src/content.ts` with the minimal listener**

```typescript
import { parseUsagePage } from "./page-parser";
import { isProviderUsageUrl } from "./providers";
import type { ContentMessage, PageUsageResult, ProviderId } from "./types";

function unavailable(provider: ProviderId): PageUsageResult {
  return {
    provider,
    kind: "unavailable",
    message: "Open the provider Usage page and wait for it to finish loading.",
  };
}

function scrape(provider: ProviderId): PageUsageResult {
  if (!isProviderUsageUrl(provider, location.href)) return unavailable(provider);
  return parseUsagePage(provider, document.body?.innerText ?? "", location.href);
}

chrome.runtime.onMessage.addListener(
  (message: ContentMessage, _sender, sendResponse) => {
    if (message.type !== "SCRAPE_USAGE") {
      sendResponse(undefined);
      return false;
    }
    sendResponse(scrape(message.provider));
    return true;
  },
);
```

Delete `src/content-helpers.ts`; it has no responsibility after outbound publishing and host inference are removed.

- [ ] **Step 4: Run focused tests and type-check**

Run:

```bash
npx --yes pnpm@11.9.0 test -- tests/content.test.ts tests/page-parser.test.ts
npx --yes pnpm@11.9.0 typecheck
```

Expected: content and parser tests pass; remaining type errors point only to collector messages that still need the provider field.

- [ ] **Step 5: Review checkpoint**

Confirm `src/content.ts` contains no `setTimeout`, `MutationObserver`, `sendMessage`, storage access, or module-level scrape.

---

### Task 3: Validate tabs before collector scraping

**Files:**
- Modify: `src/collectors.ts`
- Modify: `tests/collectors.test.ts`

**Interfaces:**
- Consumes: `isProviderUsageUrl(provider, candidate, now?)`
- Produces: `chrome.tabs.sendMessage(tabId, { type: "SCRAPE_USAGE", provider })`

- [ ] **Step 1: Add failing collector provenance tests**

Add to `tests/collectors.test.ts`:

```typescript
it("ignores a custom-range Cursor tab and opens an exact MTD tab", async () => {
  const create = vi.fn().mockResolvedValue({ id: 42 });
  const sendMessage = vi.fn().mockResolvedValue({
    provider: "cursor",
    kind: "usage",
    used: 59,
    limit: 2_000,
    nativeUnit: "usd",
  });
  vi.stubGlobal("chrome", {
    ...sessionChrome(),
    tabs: {
      query: vi.fn().mockResolvedValue([{
        id: 7,
        url: "https://cursor.com/dashboard/usage?from=2026-07-16&to=2026-07-17",
        active: true,
      }]),
      create,
      sendMessage,
      remove: vi.fn().mockResolvedValue(undefined),
      update: vi.fn(),
    },
  });

  await collectProvider("cursor", 2_000);

  expect(create).toHaveBeenCalledWith({
    url: expect.stringMatching(
      /^https:\/\/cursor\.com\/dashboard\/usage\?from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}$/,
    ),
    active: false,
  });
  expect(sendMessage).not.toHaveBeenCalledWith(
    7,
    expect.anything(),
  );
});

it("reuses an exact provider Usage tab with a provider-scoped request", async () => {
  const sendMessage = vi.fn().mockResolvedValue({
    provider: "claude",
    kind: "usage",
    used: 120,
    limit: 2_000,
    nativeUnit: "usd",
  });
  const create = vi.fn();
  vi.stubGlobal("chrome", {
    ...sessionChrome(),
    tabs: {
      query: vi.fn().mockResolvedValue([{
        id: 7,
        url: "https://claude.ai/new#settings/usage",
        active: true,
      }]),
      create,
      sendMessage,
      remove: vi.fn(),
      update: vi.fn(),
    },
  });

  await collectProvider("claude", 2_000);

  expect(sendMessage).toHaveBeenCalledWith(7, {
    type: "SCRAPE_USAGE",
    provider: "claude",
  });
  expect(create).not.toHaveBeenCalled();
});
```

Update existing tab fixtures intended for reuse to include canonical `url` values.

- [ ] **Step 2: Run the collector test and verify failure**

Run:

```bash
npx --yes pnpm@11.9.0 test -- tests/collectors.test.ts
```

Expected: the custom-range tab is scraped and the request lacks `provider`.

- [ ] **Step 3: Filter candidate tabs and scope requests**

Update the import in `src/collectors.ts`:

```typescript
import {
  PROVIDERS,
  isProviderUsageUrl,
  providerUsageUrl,
} from "./providers";
```

Update `fromOpenPage`:

```typescript
async function fromOpenPage(
  provider: ProviderId,
  budgetUsd: number,
): Promise<CollectionResult | undefined> {
  const origin = new URL(PROVIDERS[provider].usageUrl).origin;
  const tabs = await chrome.tabs.query({ url: `${origin}/*` });
  const validTabs = tabs.filter(
    (tab) => tab.url !== undefined && isProviderUsageUrl(provider, tab.url),
  );
  for (const tab of orderTabs(validTabs)) {
    if (!tab.id) continue;
    try {
      const result = await chrome.tabs.sendMessage(tab.id, {
        type: "SCRAPE_USAGE",
        provider,
      }) as PageUsageResult | undefined;
      if (result && result.kind !== "unavailable") {
        return pageSnapshot(result, budgetUsd);
      }
    } catch {
      // Older tabs may predate installation; a temporary page can still be used.
    }
  }
  return undefined;
}
```

Update temporary-page polling:

```typescript
const result = await chrome.tabs.sendMessage(tab.id, {
  type: "SCRAPE_USAGE",
  provider,
}) as PageUsageResult | undefined;
```

Remove the now-unused `normalizePageResult` export from `src/collectors.ts`.

- [ ] **Step 4: Run collector/content/provider tests and type-check**

Run:

```bash
npx --yes pnpm@11.9.0 test -- tests/providers.test.ts tests/content.test.ts tests/collectors.test.ts
npx --yes pnpm@11.9.0 typecheck
```

Expected: all focused tests pass; any remaining type failure concerns `PAGE_USAGE` removal in the next task.

- [ ] **Step 5: Review checkpoint**

Confirm no invalid open tab receives a message and temporary tabs still close in `finally`.

---

### Task 4: Remove push messages and enforce refresh-only entry points

**Files:**
- Modify: `src/messages.ts`
- Modify: `src/background.ts`
- Modify: `tests/messages.test.ts`
- Modify: `tests/background-concurrency.test.ts`

**Interfaces:**
- Removes: `PAGE_USAGE`
- Retains collection entry points: alarm listener and `REFRESH_ALL`
- Changes install/startup listeners to initialization only

- [ ] **Step 1: Make protocol tests reject `PAGE_USAGE`**

Remove the valid `PAGE_USAGE` case and response-type assertion from `tests/messages.test.ts`.
Keep this payload in the malformed-data table:

```typescript
{
  type: "PAGE_USAGE",
  result: {
    provider: "claude",
    kind: "usage",
    used: 10,
    limit: 100,
    nativeUnit: "usd",
  },
},
```

In the background harness, capture install/startup listeners:

```typescript
let installedListener: (() => void) | undefined;
let startupListener: (() => void) | undefined;
```

Register them in the Chrome stub and expose getters:

```typescript
onInstalled: {
  addListener: vi.fn((listener: () => void) => {
    installedListener = listener;
  }),
},
onStartup: {
  addListener: vi.fn((listener: () => void) => {
    startupListener = listener;
  }),
},
```

Add:

```typescript
it("initializes on install and startup without collecting", async () => {
  const collectionCount = harness.collectProvider.mock.calls.length;

  harness.getInstalledListener()();
  harness.getStartupListener()();
  await flushWorkerTasks();

  expect(harness.collectProvider).toHaveBeenCalledTimes(collectionCount);
  expect(harness.alarmCreate).toHaveBeenCalled();
});
```

Retain existing alarm and `REFRESH_ALL` tests as positive collection coverage.
Delete the page-usage/import serialization test and page-usage controls from the harness.

- [ ] **Step 2: Run protocol and background tests and verify failure**

Run:

```bash
npx --yes pnpm@11.9.0 test -- tests/messages.test.ts tests/background-concurrency.test.ts
```

Expected: `PAGE_USAGE` is still accepted and install/startup initiate collection.

- [ ] **Step 3: Remove `PAGE_USAGE` from the background protocol**

In `src/messages.ts`:

- delete `pageUsageResultSchema`;
- delete the `PAGE_USAGE` discriminated-union member;
- delete `PAGE_USAGE` from `ExtensionResponseByType`.

In `src/background.ts`:

- remove `normalizePageResult` from the collector import;
- delete `acceptPageUsage`;
- delete the `PAGE_USAGE` switch case;
- retain the exhaustive `never` default.

Change event registration to initialization only:

```typescript
chrome.runtime.onInstalled.addListener(() => {
  void ensureInitialized();
});
chrome.runtime.onStartup.addListener(() => {
  void ensureInitialized();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === REFRESH_ALARM) void refreshScheduled();
});
```

Keep the module-level `void ensureInitialized()` because it initializes storage and the
alarm but does not call a collector.

- [ ] **Step 4: Run focused protocol and background tests**

Run:

```bash
npx --yes pnpm@11.9.0 test -- tests/messages.test.ts tests/background-concurrency.test.ts
npx --yes pnpm@11.9.0 typecheck
```

Expected: tests and type-check pass.

- [ ] **Step 5: Review checkpoint**

Search production code:

```bash
rg "PAGE_USAGE|MutationObserver|sendPageUsage|scheduleMutationPublish|MIN_PUBLISH_INTERVAL" src
```

Expected: no matches.

---

### Task 5: Full verification

**Files:**
- Verify all modified and deleted files above.

**Interfaces:**
- Consumes: completed Tasks 1–4
- Produces: verified refresh-only collection behavior

- [ ] **Step 1: Run all tests**

Run:

```bash
npx --yes pnpm@11.9.0 test
```

Expected: every Vitest suite passes.

- [ ] **Step 2: Run production build**

Run:

```bash
npx --yes pnpm@11.9.0 build
```

Expected: TypeScript emits no errors and Vite builds `dist/`.

- [ ] **Step 3: Inspect the final diff**

Run:

```bash
git diff --check
git status --short
git diff -- src tests public docs/superpowers
```

Expected:

- no whitespace errors;
- only the approved design, plan, source, and test changes;
- no generated `dist/` files unless already tracked;
- no lockfile or dependency changes.

- [ ] **Step 4: Manual extension smoke test**

Load the rebuilt `dist/` extension and verify:

1. Opening a Claude, ChatGPT, or Cursor page does not alter storage by itself.
2. Changing Cursor to a custom range does not alter storage.
3. Manual refresh ignores the custom-range tab and opens an exact MTD Cursor tab.
4. Manual refresh reuses an exact Claude or ChatGPT Usage tab.
5. Waiting for the configured alarm interval triggers one provider refresh cycle.
6. Browser/extension restart schedules the alarm but does not scrape immediately.

- [ ] **Step 5: Completion checkpoint**

Report changed files, test/build evidence, and any manual checks that could not be
performed. Do not commit unless the user explicitly requests it.
