# Extension Reliability Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate reliability bugs similar to the merged popup `GET_STATE` crash — refresh failures, queued read paths, silent content-script drops, data corruption, and missing UX contracts — across three independently shippable PRs.

**Architecture:** Keep the existing MV3 layout (popup ↔ background service worker ↔ content scripts ↔ `chrome.storage.local`). Harden at message boundaries: never leave providers in `checking`, bypass the serial queue for read-only handlers, validate state before persistence, and add targeted tests per subsystem. Each task below is sized for one subagent + one PR branch.

**Tech Stack:** TypeScript 7, Vitest 4, Vite 8, Chrome MV3 extension APIs, Zod 4.

## Global Constraints

- Imports at top of file only (no inline imports).
- Exhaustive `switch` with `never` in default cases.
- Match existing code style; minimal scope per task.
- Run `make test` and `make typecheck` before committing each task.
- One task = one branch = one PR unless tasks are explicitly batched.
- Do not commit unless the user asks.

## File map

| File | Responsibility |
|------|----------------|
| `src/background.ts` | Message routing, refresh orchestration, badge |
| `src/collectors.ts` | Tab scrape / temporary page collection |
| `src/content.ts` | DOM observer, auto `PAGE_USAGE` publish |
| `src/state.ts` | Storage read/write, migration, snapshots |
| `src/page-parser.ts` | Usage page text parsing |
| `src/popup.ts` | UI + `chrome.runtime.sendMessage` client |
| `src/messages.ts` | Zod message schemas |
| `src/backup.ts` | Backup parse/export schemas |
| `tests/*.test.ts` | Unit tests (jsdom for popup) |

## Subagent dispatch order

| Task | Branch suggestion | PR title |
|------|-------------------|----------|
| 1 | `fix/refresh-resilience` | Harden refresh against provider failures |
| 2 | `fix/export-queue-bypass` | Bypass serial queue for export reads |
| 3 | `fix/budget-validation` | Reject invalid budget settings |
| 4 | `fix/content-publish-retry` | Retry content script usage publishes |
| 5 | `fix/negative-deltas` | Clamp negative daily usage deltas |
| 6 | `fix/parser-auth-heuristics` | Reduce auth false positives in parser |
| 7 | `fix/content-hostname-match` | Match provider host suffixes |
| 8 | `fix/collector-tab-selection` | Prefer active usage tab when scraping |
| 9 | `fix/migration-failure-signal` | Surface corrupt storage instead of silent wipe |
| 10 | `fix/auth-rate-limit` | Rate-limit repeated auth_required updates |
| 11 | `fix/orphan-tab-cleanup` | Clean temp tabs after worker restart |
| 12 | `fix/stale-provider-ui` | Show stale indicator when auth expires |
| 13 | `fix/popup-refresh-busy` | Block popup writes during active refresh |
| 14 | `fix/suppress-duplicate-page-usage` | Skip auto publish during extension scrape |
| 15 | `test/content-script` | Add content script unit tests |

---

### Task 1: Harden refresh against provider failures

**Files:**
- Modify: `src/background.ts`
- Test: `tests/background-concurrency.test.ts`

**Interfaces:**
- Consumes: `collectProvider`, `applyResult`, `updateProvider`, `getState`, `saveState`, `updateBadge`
- Produces: `collectProviderSafe(provider, budgetUsd, allowVisibleCursor)` returning `{ provider, result: CollectionResult }` (private helper in `background.ts`)

- [ ] **Step 1: Write the failing test**

Add to `tests/background-concurrency.test.ts` inside `describe("background import coordination")`:

```typescript
it("marks a provider error when collection throws instead of leaving checking", async () => {
  const collectionCount = harness.collectProvider.mock.calls.length;
  harness.collectProvider.mockImplementationOnce(async () => {
    throw new Error("tabs.create failed");
  });
  harness.collectProvider.mockImplementation(async () => ({
    kind: "auth_required" as const,
    message: "Sign in required",
  }));

  const activeRefresh = harness.controlNextRefresh();
  harness.getAlarmListener()({ name: "refresh-ai-usage" });
  await vi.waitFor(() => {
    expect(harness.collectProvider.mock.calls.length).toBe(collectionCount + 3);
  });

  activeRefresh.resolve(undefined);
  await vi.waitFor(() => {
    expect(harness.updateProvider).toHaveBeenCalledWith(
      "claude",
      expect.objectContaining({ status: "error" }),
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `./node_modules/.bin/vitest run tests/background-concurrency.test.ts -t "marks a provider error"`
Expected: FAIL — claude stays `checking` or test never sees `status: "error"`.

- [ ] **Step 3: Write minimal implementation**

In `src/background.ts`, above `runRefresh`:

```typescript
async function collectProviderSafe(
  provider: ProviderId,
  budgetUsd: number,
  allowVisibleCursor: boolean,
): Promise<{ provider: ProviderId; result: CollectionResult }> {
  try {
    return {
      provider,
      result: await collectProvider(provider, budgetUsd, allowVisibleCursor),
    };
  } catch (error: unknown) {
    return {
      provider,
      result: {
        kind: "error",
        message: error instanceof Error ? error.message : "Usage collection failed.",
      },
    };
  }
}
```

Replace the `Promise.all` block in `runRefresh`:

```typescript
const results = await Promise.all(
  PROVIDER_IDS.map((provider) => collectProviderSafe(
    provider,
    state.providers[provider].budgetUsd,
    allowVisibleCursor,
  )),
);
for (const { provider, result } of results) {
  try {
    await applyResult(provider, result, attemptedAt);
  } catch (error: unknown) {
    await updateProvider(provider, {
      status: "error",
      message: error instanceof Error ? error.message : "Could not save usage result.",
      lastAttemptAt: attemptedAt,
    });
  }
}
```

Wrap the body of `runRefresh` in try/finally so `updateBadge()` still runs, or call `updateBadge()` in a `finally` block after the apply loop.

- [ ] **Step 4: Run tests**

Run: `make test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/background.ts tests/background-concurrency.test.ts
git commit -m "Harden refresh against provider collection failures"
```

---

### Task 2: Bypass serial queue for export reads

**Files:**
- Modify: `src/background.ts`
- Test: `tests/background-concurrency.test.ts`, `tests/popup-backup-behavior.test.ts` (optional export-during-refresh popup test)

**Interfaces:**
- Consumes: `createBackup`, `getState`, `stateTasks`
- Produces: `EXPORT_DATA` handler returns `createBackup(await getState())` without `stateTasks.run`

- [ ] **Step 1: Write the failing test**

Add to `tests/background-concurrency.test.ts`:

```typescript
it("answers EXPORT_DATA while a refresh still holds the serial queue", async () => {
  const collectionCount = harness.collectProvider.mock.calls.length;
  const activeRefresh = harness.controlNextRefresh();
  harness.getAlarmListener()({ name: "refresh-ai-usage" });
  await vi.waitFor(() => {
    expect(harness.collectProvider.mock.calls.length).toBe(collectionCount + 3);
  });

  const exportPromise = sendMessage({ type: "EXPORT_DATA" });
  await expect(exportPromise).resolves.toEqual(expect.objectContaining({
    format: "slop-pacer-backup",
    state: harness.importResult.state,
  }));

  activeRefresh.resolve(undefined);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `./node_modules/.bin/vitest run tests/background-concurrency.test.ts -t "answers EXPORT_DATA"`
Expected: FAIL — hangs or times out behind queue.

- [ ] **Step 3: Write minimal implementation**

In `src/background.ts` `handleMessage`:

```typescript
case "EXPORT_DATA":
  return createBackup(await getState());
```

- [ ] **Step 4: Run tests**

Run: `make test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/background.ts tests/background-concurrency.test.ts
git commit -m "Keep export responsive during background refresh"
```

---

### Task 3: Reject invalid budget settings

**Files:**
- Modify: `src/state.ts`, `src/popup.ts`
- Test: `tests/state.test.ts`, new `tests/popup-settings.test.ts`

**Interfaces:**
- Consumes: `saveSettings`, settings form in popup
- Produces: `normalizeBudgetUsd(value: number): number` in `state.ts` (exported for tests) — returns finite `>= 0`, else throws or falls back to previous; popup shows validation error in `#save-status`

- [ ] **Step 1: Write the failing test**

Create `tests/state.test.ts` addition (or new describe block):

```typescript
it("rejects NaN budgets in saveSettings", async () => {
  const initial = createInitialState();
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: vi.fn(async () => ({ aiUsageMeterState: initial })),
        set: vi.fn(async () => undefined),
      },
    },
  });

  await expect(saveSettings(
    { claude: Number.NaN, chatgpt: 2_000, cursor: 2_000 },
    13,
    15,
    false,
  )).rejects.toThrow(/budget/i);
});
```

Create `tests/popup-settings.test.ts` with jsdom: submit form with `claude` = `"abc"`, expect `#save-status` error text and no `sendMessage` with NaN.

- [ ] **Step 2: Run tests to verify they fail**

Run: `./node_modules/.bin/vitest run tests/state.test.ts tests/popup-settings.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write minimal implementation**

In `src/state.ts`:

```typescript
export function normalizeBudgetUsd(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error("Budget must be a non-negative number.");
  }
  return value;
}
```

In `saveSettings`:

```typescript
for (const provider of PROVIDER_IDS) {
  state.providers[provider].budgetUsd = normalizeBudgetUsd(budgets[provider]);
}
```

In `src/popup.ts` form submit handler, before `send`:

```typescript
const budgets = Object.fromEntries(PROVIDER_IDS.map((provider) => {
  const raw = Number((form.elements.namedItem(provider) as HTMLInputElement).value);
  if (!Number.isFinite(raw) || raw < 0) {
    throw new Error(`${PROVIDERS[provider].name} budget must be a non-negative number.`);
  }
  return [provider, raw];
})) as Record<ProviderId, number>;
```

Catch in submit handler and set `saveStatus.textContent` + error class.

- [ ] **Step 4: Run tests**

Run: `make test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/state.ts src/popup.ts tests/state.test.ts tests/popup-settings.test.ts
git commit -m "Reject invalid budget values before saving settings"
```

---

### Task 4: Retry content script usage publishes

**Files:**
- Modify: `src/content.ts`
- Create: `tests/content.test.ts`

**Interfaces:**
- Consumes: `scrape`, `chrome.runtime.sendMessage`
- Produces: `publishUsage(result: PageUsageResult): void` (testable export) with retry/backoff

- [ ] **Step 1: Write the failing test**

Create `tests/content.test.ts`:

```typescript
import { afterEach, describe, expect, it, vi } from "vitest";

describe("content publish", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("retries PAGE_USAGE when sendMessage rejects once", async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn()
      .mockRejectedValueOnce(new Error("Receiving end does not exist."))
      .mockResolvedValue({ ok: true });

    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    vi.stubGlobal("location", {
      hostname: "claude.ai",
      href: "https://claude.ai/settings/usage",
    });

    const { publishUsageForTest } = await import("../src/content");
    publishUsageForTest({
      provider: "claude",
      kind: "usage",
      used: 10,
      limit: 2000,
      nativeUnit: "usd",
    });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });
});
```

Refactor `content.ts` to export `publishUsageForTest` only under `import.meta.vitest` or export `publishUsage` from a small `src/content-publish.ts` module to keep test surface clean.

- [ ] **Step 2: Run test to verify it fails**

Run: `./node_modules/.bin/vitest run tests/content.test.ts`
Expected: FAIL — only one send attempt.

- [ ] **Step 3: Write minimal implementation**

Extract publish logic:

```typescript
const MAX_PUBLISH_ATTEMPTS = 3;
const RETRY_MS = 1_000;

async function sendPageUsage(result: PageUsageResult, attempt = 1): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ type: "PAGE_USAGE", result });
  } catch (error: unknown) {
    if (attempt >= MAX_PUBLISH_ATTEMPTS) return;
    window.setTimeout(() => {
      void sendPageUsage(result, attempt + 1);
    }, RETRY_MS * attempt);
  }
}

function publish(): void {
  const result = scrape();
  if (!result || result.kind === "unavailable") return;
  const serialized = JSON.stringify(result);
  if (serialized === lastResult) return;
  lastResult = serialized;
  void sendPageUsage(result);
}
```

- [ ] **Step 4: Run tests**

Run: `make test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/content.ts tests/content.test.ts
git commit -m "Retry content script usage publishes on send failures"
```

---

### Task 5: Clamp negative daily usage deltas

**Files:**
- Modify: `src/state.ts`
- Test: `tests/state.test.ts`

**Interfaces:**
- Consumes: `recordSnapshot`
- Produces: daily delta `equivalentUsedUsd` clamped to `>= 0`; on new cycle (different `cycleStart`), skip subtracting prior snapshot from different cycle

- [ ] **Step 1: Write the failing test**

```typescript
it("does not record negative daily deltas when usage decreases", async () => {
  // seed state with snapshot at 100, then record new snapshot at 80 same cycle
  // expect today's history entry equivalentUsedUsd === 0 (or omitted), not -20
});
```

Use existing `state.test.ts` patterns with stubbed `chrome.storage`.

- [ ] **Step 2: Run test — expect FAIL**

- [ ] **Step 3: In `recordSnapshot` delta branch**

```typescript
const rawEquivalent = snapshot.equivalentUsedUsd - priorEquivalent;
const deltaEquivalent = Math.max(0, rawEquivalent);
```

Apply same clamp to `actualUsedUsd` and `nativeUsed` when defined.

- [ ] **Step 4: `make test` — all pass**

- [ ] **Step 5: Commit**

```bash
git commit -m "Clamp negative daily usage deltas to zero"
```

---

### Task 6: Reduce auth false positives in parser

**Files:**
- Modify: `src/page-parser.ts`
- Test: `tests/page-parser.test.ts`

**Interfaces:**
- Consumes: `parseUsagePage`
- Produces: auth heuristic runs only when usage numbers are not found

- [ ] **Step 1: Write failing test**

```typescript
it("parses usage even when help text mentions sign in", () => {
  const text = "$120.00 of $2,000.00 spent. Sign in on mobile to view receipts.";
  expect(parseUsagePage("claude", text, "https://claude.ai/settings/usage")).toMatchObject({
    kind: "usage",
    used: 120,
    limit: 2000,
  });
});
```

- [ ] **Step 2: Run — expect FAIL** (currently returns `auth_required`)

- [ ] **Step 3: Reorder `parseUsagePage`**

Try provider-specific usage regexes first. Only if no usage match, then check auth:

```typescript
// ... existing usage parsing for chatgpt / claude+cursor ...

if (/log in|sign in|continue with google|continue with sso/i.test(normalized)
    && /login|auth/i.test(new URL(url).pathname)) {
  return { provider, kind: "auth_required", message: "..." };
}
```

Require pathname login signal OR (login phrases AND no dollar/credit numbers found).

- [ ] **Step 4: `make test`**

- [ ] **Step 5: Commit**

```bash
git commit -m "Parse usage before auth heuristics on provider pages"
```

---

### Task 7: Match provider host suffixes

**Files:**
- Modify: `src/content.ts`
- Test: `tests/content.test.ts`

- [ ] **Step 1: Failing test** — hostname `www.claude.ai` resolves to provider `claude`

- [ ] **Step 2: Implement**

```typescript
function providerForHost(host: string): ProviderId | undefined {
  const normalized = host.toLowerCase();
  if (normalized === "claude.ai" || normalized.endsWith(".claude.ai")) return "claude";
  if (normalized === "chatgpt.com" || normalized.endsWith(".chatgpt.com")) return "chatgpt";
  if (normalized === "cursor.com" || normalized.endsWith(".cursor.com")) return "cursor";
  return undefined;
}
```

- [ ] **Step 3–5: test, commit**

```bash
git commit -m "Recognize www and subdomain provider hosts in content script"
```

---

### Task 8: Prefer active usage tab when scraping

**Files:**
- Modify: `src/collectors.ts`
- Test: `tests/collectors.test.ts`

- [ ] **Step 1: Failing test** — two tabs match origin; active tab with usage wins over stale background tab

- [ ] **Step 2: Sort tabs** after `chrome.tabs.query`:

```typescript
const ordered = [...tabs].sort((a, b) => {
  if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
  return (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
});
```

Iterate `ordered` instead of `tabs`.

- [ ] **Step 3–5: test, commit**

```bash
git commit -m "Prefer active provider usage tab when collecting"
```

---

### Task 9: Surface corrupt storage instead of silent wipe

**Files:**
- Modify: `src/state.ts`, `src/backup.ts` (optional error code), `src/popup.ts`
- Test: `tests/state.test.ts`

- [ ] **Step 1: Failing test** — storage object that migrates but fails `parseExtensionState` returns a flagged result or throws a typed error consumed by popup

- [ ] **Step 2: Add `StorageCorruptError` or return `{ ok: false, error: "corrupt_state" }` from a new `loadState()` helper**

Simplest path: in `migrate`, if `parseExtensionState(migrated)` fails, set `settings.storageWarning = "corrupt_state"` on a repaired partial state OR throw from `getState` and catch in background `GET_STATE` to return `{ error: "corrupt_state" }` (requires `messages.ts` union update).

Recommended minimal change:
- Add optional `settings.storageWarning?: string` is too invasive.
- Instead: persist `createInitialState()` only when `!isRecord(value)`; when migration fails validation, keep `migrated` best-effort fields and log `console.error`; add `lastMigrationError` optional top-level field on `ExtensionState` (schema bump careful).

**Pragmatic approach for this codebase:** add `getStateOrThrow(): Promise<ExtensionState>` used internally; `getState()` catches validation failure, writes `createInitialState()` to storage once, and sets each provider `message` to `"Local data was reset because stored state was invalid."` — then add test asserting message is set and storage rewritten (explicit, not silent).

- [ ] **Step 3–5: implement, test, commit**

```bash
git commit -m "Reset invalid stored state with an explicit user-visible warning"
```

---

### Task 10: Rate-limit repeated auth_required updates

**Files:**
- Modify: `src/background.ts`, `src/state.ts` (optional per-provider `lastAuthPromptAt`)
- Test: `tests/background-concurrency.test.ts`

**Contract:** `docs/INVESTIGATION.md` § Authentication recovery #8.

- [ ] **Step 1: Failing test** — two refreshes both `auth_required` within 15 minutes: second refresh does not change `message` or re-set badge if unchanged

- [ ] **Step 2: In `applyResult` for `auth_required`**

```typescript
const AUTH_PROMPT_COOLDOWN_MS = 15 * 60 * 1000;
if (
  current.status === "auth_required"
  && current.message === result.message
  && current.lastAttemptAt
  && Date.now() - Date.parse(current.lastAttemptAt) < AUTH_PROMPT_COOLDOWN_MS
) {
  return; // skip noisy update
}
```

Still update `lastAttemptAt` only if you want freshness — document choice in test.

- [ ] **Step 3–5: test, commit**

```bash
git commit -m "Rate-limit repeated auth_required provider updates"
```

---

### Task 11: Clean temp tabs after worker restart

**Files:**
- Modify: `src/collectors.ts`, `src/background.ts`
- Test: `tests/collectors.test.ts`

- [ ] **Step 1: Track temp tab IDs in `chrome.storage.session`**

In `fromTemporaryPage` after create:

```typescript
const key = "slopPacerTempTabIds";
const stored = await chrome.storage.session.get(key);
const ids = Array.isArray(stored[key]) ? stored[key] as number[] : [];
await chrome.storage.session.set({ [key]: [...ids, tab.id] });
```

Remove id in `finally` after `tabs.remove`.

- [ ] **Step 2: On `ensureInitialized`**, read session ids and `tabs.remove` any that still exist.

- [ ] **Step 3: Test** — mock session storage; assert cleanup called on init.

- [ ] **Step 4–5: test, commit**

```bash
git commit -m "Clean orphaned temporary usage tabs on worker startup"
```

---

### Task 12: Show stale indicator when auth expires

**Files:**
- Modify: `src/popup.ts`, `src/styles.css`
- Test: `tests/popup-backup-behavior.test.ts` or new `tests/popup-provider-status.test.ts`

- [ ] **Step 1: Failing test** — provider `auth_required` with snapshot shows element with class `provider-stale` and text containing `Last known`

- [ ] **Step 2: In provider row render**

```typescript
if (provider.status === "auth_required" && snapshot) {
  const stale = document.createElement("span");
  stale.className = "provider-stale";
  stale.textContent = "Last known value — sign in to refresh";
  identity.append(stale);
}
```

- [ ] **Step 3–5: style, test, commit**

```bash
git commit -m "Mark provider totals stale when sign-in is required"
```

---

### Task 13: Block popup writes during active refresh

**Files:**
- Modify: `src/background.ts`, `src/messages.ts`, `src/popup.ts`
- Test: `tests/popup-load.test.ts`, `tests/background-concurrency.test.ts`

- [ ] **Step 1: Export refresh busy flag**

Option A: new message `GET_STATUS` returns `{ refreshing: boolean }`.
Option B: `GET_STATE` includes `meta: { refreshInProgress: boolean }` (requires type extension).

Minimal: add `refreshInProgress` to `ExtensionState` as optional ephemeral field NOT persisted — set in memory on background module:

```typescript
let refreshInProgress = false;
// set true at start of runRefresh, false in finally
```

Expose via `GET_STATE` return `{ ...state, refreshInProgress }` — **breaks schema**.

**Better:** add message type `GET_RUNTIME_STATUS` → `{ refreshInProgress: boolean }` validated in `messages.ts`.

- [ ] **Step 2: Popup** — on load and before save/reset/import, if busy show `#save-status` or `#data-status` "Refresh in progress — try again shortly." and return early.

- [ ] **Step 3–5: tests, commit**

```bash
git commit -m "Show refresh-in-progress state for popup writes"
```

---

### Task 14: Suppress auto PAGE_USAGE during extension scrape

**Files:**
- Modify: `src/collectors.ts`, `src/content.ts`, `src/background.ts`
- Test: `tests/content.test.ts`, `tests/collectors.test.ts`

- [ ] **Step 1: Set `chrome.storage.session` flag `slopPacerScraping=true` before temp tab collection; clear in finally**

- [ ] **Step 2: In `content.ts` `publish()`**, read session flag (async) or listen for `SCRAPE_USAGE` message type `COLLECTION_ACTIVE` broadcast.

Simpler: content script checks `document.documentElement.dataset.slopPacerCollecting` set by collector via `chrome.scripting.executeScript` — heavier.

**Recommended:** background sets session flag; content `publish` does:

```typescript
const { slopPacerCollecting } = await chrome.storage.session.get("slopPacerCollecting");
if (slopPacerCollecting) return;
```

Make `publish` async debounced.

- [ ] **Step 3–5: tests, commit**

```bash
git commit -m "Suppress content auto-publish during extension collection"
```

---

### Task 15: Content script unit test suite

**Files:**
- Create/expand: `tests/content.test.ts`
- Modify: `src/content.ts` (extract testable helpers if needed)

- [ ] **Step 1: Tests for `providerForHost`, debounced publish skip when unchanged, unavailable kind not sent**

- [ ] **Step 2: Run `make test`**

- [ ] **Step 3: Commit**

```bash
git commit -m "Add content script unit tests"
```

---

## Verification checklist (every task)

```bash
make typecheck
make test
make build
```

Manual smoke (after Task 1–4):
1. Load unpacked `dist/` in Chrome.
2. Open popup during manual refresh — should load without crash.
3. Export backup during refresh — should succeed.
4. Enter invalid budget — should show error, not save.

## Self-review (plan vs audit)

| Audit finding | Task |
|---------------|------|
| Providers stuck `checking` | 1 |
| `Promise.all` drops results | 1 |
| `EXPORT_DATA` queued | 2 |
| Writes blocked during refresh | 13 |
| Silent `PAGE_USAGE` loss | 4 |
| Orphan temp tabs | 11 |
| `NaN` budgets | 3 |
| Auth rate-limit | 10 |
| MutationObserver flood | 14 (partial); further debounce optional |
| Auth false positives | 6 |
| Negative deltas | 5 |
| Silent migrate wipe | 9 |
| Hostname exact match | 7 |
| Tab selection | 8 |
| Duplicate ingestion | 14 |
| Stale UI | 12 |
| Content tests missing | 15 |

## Execution handoff

**Plan saved to `docs/superpowers/plans/2026-07-25-extension-reliability.md`.**

**Recommended execution:** dispatch **one subagent per task** (1–15), in order within each phase. Tasks 1–4 can ship as Phase 1 PRs immediately; 5–9 as Phase 2; 10–15 as Phase 3.

**Subagent prompt template:**

```
Implement Task N from docs/superpowers/plans/2026-07-25-extension-reliability.md only.
Branch: <branch from table>. Run make test && make typecheck before finishing.
Do not implement other tasks. Return summary + test output.
```
