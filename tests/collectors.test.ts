import { afterEach, describe, expect, it, vi } from "vitest";
import { collectProvider } from "../src/collectors";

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

  it("allows a slow Cursor usage page more than 30 seconds to render", async () => {
    vi.useFakeTimers();
    let scrapeCount = 0;
    const remove = vi.fn().mockResolvedValue(undefined);
    const update = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      ...sessionChrome(),
      tabs: {
        query: vi.fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ id: 7 }]),
        create: vi.fn().mockResolvedValue({ id: 42 }),
        sendMessage: vi.fn().mockImplementation(async () => {
          scrapeCount += 1;
          return scrapeCount >= 62
            ? { provider: "cursor", kind: "usage", used: 58, limit: 2_000, nativeUnit: "usd" }
            : { provider: "cursor", kind: "unavailable" };
        }),
        remove,
        update,
      },
    });

    const resultPromise = collectProvider("cursor", 2_000, true);
    await vi.advanceTimersByTimeAsync(31_000);

    await expect(resultPromise).resolves.toMatchObject({
      kind: "success",
      snapshot: { provider: "cursor", nativeUsed: 58 },
    });
    expect(remove).toHaveBeenCalledWith(42);
    expect(update).toHaveBeenCalledWith(7, { active: true });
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
          { id: 1, active: false, lastAccessed: 200 },
          { id: 2, active: true, lastAccessed: 100 },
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

  it("times out ChatGPT collection after 10 seconds and closes the tab", async () => {
    vi.useFakeTimers();
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      ...sessionChrome(),
      tabs: {
        query: vi.fn().mockResolvedValue([]),
        create: vi.fn().mockResolvedValue({ id: 55 }),
        sendMessage: vi.fn().mockResolvedValue({
          provider: "chatgpt", kind: "unavailable",
        }),
        remove,
        update: vi.fn(),
      },
    });

    const resultPromise = collectProvider("chatgpt", 2_000);
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(resultPromise).resolves.toMatchObject({
      kind: "retryable_error",
      message: "Timed out after 10s waiting for ChatGPT usage to load.",
    });
    expect(remove).toHaveBeenCalledWith(55);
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
