import { afterEach, describe, expect, it, vi } from "vitest";
import { collectProvider } from "../src/collectors";
import { providerUsageUrl } from "../src/providers";

function sessionChrome(extra: Record<string, unknown> = {}) {
  return {
    storage: {
      session: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => undefined),
      },
    },
    ...extra,
  };
}

describe("page collectors", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    ["claude", "Claude"],
    ["chatgpt", "ChatGPT"],
    ["cursor", "Cursor"],
  ] as const)("times out %s collection after 10 seconds", async (provider, name) => {
    vi.useFakeTimers();
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      ...sessionChrome(),
      tabs: {
        query: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 55 }),
        sendMessage: vi.fn().mockResolvedValue({ provider, kind: "unavailable" }),
        remove,
        update: vi.fn(),
      },
    });

    const resultPromise = collectProvider(provider, 2_000);
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(resultPromise).resolves.toMatchObject({
      kind: "retryable_error",
      message: `Timed out after 10s waiting for ${name} usage to load.`,
    });
    expect(remove).toHaveBeenCalledWith(55);
  });

  it("succeeds when usage appears before the 10 second cutoff", async () => {
    vi.useFakeTimers();
    let scrapeCount = 0;
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      ...sessionChrome(),
      tabs: {
        query: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 42 }),
        sendMessage: vi.fn().mockImplementation(async () => {
          scrapeCount += 1;
          return scrapeCount >= 3
            ? { provider: "cursor", kind: "usage", used: 58, limit: 2_000, nativeUnit: "usd" }
            : { provider: "cursor", kind: "unavailable" };
        }),
        remove,
        update: vi.fn(),
      },
    });

    const resultPromise = collectProvider("cursor", 2_000);
    await vi.advanceTimersByTimeAsync(1_500);

    await expect(resultPromise).resolves.toMatchObject({
      kind: "success",
      snapshot: { provider: "cursor", nativeUsed: 58 },
    });
    expect(remove).toHaveBeenCalledWith(42);
  });

  it("uses Cursor's rendered daily buckets instead of an unstable headline total", async () => {
    vi.stubGlobal("chrome", {
      ...sessionChrome(),
      tabs: {
        query: vi.fn().mockResolvedValue([{
          id: 7,
          url: providerUsageUrl("cursor"),
          active: true,
        }]),
        sendMessage: vi.fn().mockResolvedValue({
          provider: "cursor",
          kind: "usage",
          used: 0,
          limit: 2_000,
          nativeUnit: "usd",
          dailyUsage: [
            { date: "2026-07-01", usedUsd: 10 },
            { date: "2026-07-02", usedUsd: 15.5 },
          ],
        }),
        create: vi.fn(),
        remove: vi.fn(),
        update: vi.fn(),
      },
    });

    await expect(collectProvider("cursor", 2_000)).resolves.toMatchObject({
      kind: "success",
      snapshot: {
        provider: "cursor",
        nativeUsed: 25.5,
        actualUsedUsd: 25.5,
        cycleStart: "2026-07-01",
        cycleEnd: "2026-07-31",
      },
      dailyUsage: [
        { date: "2026-07-01", equivalentUsedUsd: 10, actualUsedUsd: 10, nativeUsed: 10 },
        { date: "2026-07-02", equivalentUsedUsd: 15.5, actualUsedUsd: 15.5, nativeUsed: 15.5 },
      ],
    });
  });

  it("opens Cursor visibly so its dashboard fetches usage data", async () => {
    const create = vi.fn().mockResolvedValue({ id: 42 });
    vi.stubGlobal("chrome", {
      ...sessionChrome(),
      tabs: {
        query: vi.fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ id: 7 }]),
        create,
        sendMessage: vi.fn().mockResolvedValue({
          provider: "cursor", kind: "usage", used: 59, limit: 2_000, nativeUnit: "usd",
        }),
        remove: vi.fn().mockResolvedValue(undefined),
        update: vi.fn().mockResolvedValue(undefined),
      },
    });

    await expect(collectProvider("cursor", 2_000, true)).resolves.toMatchObject({ kind: "success" });
    expect(create).toHaveBeenCalledWith({
      url: expect.stringContaining("cursor.com/dashboard/usage"),
      active: true,
    });
  });

  it("does not take focus during a scheduled refresh", async () => {
    const create = vi.fn().mockResolvedValue({ id: 42 });
    const update = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      ...sessionChrome(),
      tabs: {
        query: vi.fn().mockResolvedValue([]),
        create,
        sendMessage: vi.fn().mockResolvedValue({
          provider: "cursor", kind: "usage", used: 59, limit: 2_000, nativeUnit: "usd",
        }),
        remove: vi.fn().mockResolvedValue(undefined),
        update,
      },
    });

    await collectProvider("cursor", 2_000);
    expect(create).toHaveBeenCalledWith({
      url: expect.stringContaining("cursor.com/dashboard/usage"),
      active: false,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("prefers the active provider tab when multiple tabs match", async () => {
    const sendMessage = vi.fn()
      .mockResolvedValueOnce({ provider: "claude", kind: "unavailable" })
      .mockResolvedValueOnce({ provider: "claude", kind: "usage", used: 120, limit: 2_000, nativeUnit: "usd" });
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined),
        },
      },
      tabs: {
        query: vi.fn().mockResolvedValue([
          { id: 1, url: "https://claude.ai/new#settings/usage", active: false, lastAccessed: 200 },
          { id: 2, url: "https://claude.ai/new#settings/usage", active: true, lastAccessed: 100 },
        ]),
        sendMessage,
        create: vi.fn(),
        remove: vi.fn(),
        update: vi.fn(),
      },
    });

    await expect(collectProvider("claude", 2_000)).resolves.toMatchObject({
      kind: "success",
      snapshot: { nativeUsed: 120 },
    });
    expect(sendMessage.mock.calls[0]?.[0]).toBe(2);
  });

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
    expect(sendMessage).not.toHaveBeenCalledWith(7, expect.anything());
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

  it("tracks and removes temporary tabs", async () => {
    const sessionStorage: Record<string, unknown> = {};
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStorage[key] })),
          set: vi.fn(async (value: Record<string, unknown>) => {
            Object.assign(sessionStorage, value);
          }),
        },
      },
      tabs: {
        query: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 99 }),
        sendMessage: vi.fn().mockResolvedValue({
          provider: "claude", kind: "usage", used: 10, limit: 2_000, nativeUnit: "usd",
        }),
        remove,
        update: vi.fn(),
      },
    });

    await collectProvider("claude", 2_000);
    expect(remove).toHaveBeenCalledWith(99);
    expect(sessionStorage.slopPacerTempTabIds).toEqual([]);
  });
});
