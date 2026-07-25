// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { isCollectingActive, setCollectingActive } from "../src/collection-session";
import { providerForHost, sendPageUsage } from "../src/content-helpers";
import type { PageUsageResult } from "../src/types";

describe("content helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("matches provider hosts with subdomains", () => {
    expect(providerForHost("www.claude.ai")).toBe("claude");
    expect(providerForHost("chatgpt.com")).toBe("chatgpt");
    expect(providerForHost("dashboard.cursor.com")).toBe("cursor");
    expect(providerForHost("example.com")).toBeUndefined();
  });

  it("retries PAGE_USAGE when sendMessage rejects once", async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn()
      .mockRejectedValueOnce(new Error("Receiving end does not exist."))
      .mockResolvedValue({ ok: true });

    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    const result: PageUsageResult = {
      provider: "claude",
      kind: "usage",
      used: 10,
      limit: 2000,
      nativeUnit: "usd",
    };
    void sendPageUsage(result);
    await vi.runAllTimersAsync();

    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage).toHaveBeenCalledWith({ type: "PAGE_USAGE", result });
  });

  it("tracks whether extension collection is active in session storage", async () => {
    const sessionStorage: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStorage[key] })),
          set: vi.fn(async (value: Record<string, unknown>) => {
            Object.assign(sessionStorage, value);
          }),
        },
      },
    });

    expect(await isCollectingActive()).toBe(false);
    await setCollectingActive(true);
    expect(await isCollectingActive()).toBe(true);
    await setCollectingActive(false);
    expect(await isCollectingActive()).toBe(false);
  });
});

describe("content publish", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("skips auto publish while extension collection is active", async () => {
    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "GET_RUNTIME_STATUS") {
        return { refreshInProgress: true, collectingActive: true };
      }
      return { ok: true };
    });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
        onMessage: { addListener: vi.fn() },
      },
    });
    vi.stubGlobal("location", {
      hostname: "claude.ai",
      href: "https://claude.ai/settings/usage",
    });
    document.body.textContent = "$120.00 of $2,000.00 spent";
    Object.defineProperty(document.body, "innerText", {
      configurable: true,
      value: "$120.00 of $2,000.00 spent",
    });

    const { runPublishForTest } = await import("../src/content");
    await runPublishForTest();
    expect(sendMessage).toHaveBeenCalledWith({ type: "GET_RUNTIME_STATUS" });
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "PAGE_USAGE" }));
  });

  it("does not publish when scraped usage is unavailable", async () => {
    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "GET_RUNTIME_STATUS") {
        return { refreshInProgress: false, collectingActive: false };
      }
      return { ok: true };
    });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
        onMessage: { addListener: vi.fn() },
      },
    });
    vi.stubGlobal("location", {
      hostname: "claude.ai",
      href: "https://claude.ai/settings/usage",
    });
    document.body.textContent = "Loading settings...";
    Object.defineProperty(document.body, "innerText", {
      configurable: true,
      value: "Loading settings...",
    });

    vi.resetModules();
    const { runPublishForTest } = await import("../src/content");
    await runPublishForTest();

    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "PAGE_USAGE" }));
  });

  it("does not publish the same scraped result twice", async () => {
    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "GET_RUNTIME_STATUS") {
        return { refreshInProgress: false, collectingActive: false };
      }
      return { ok: true };
    });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
        onMessage: { addListener: vi.fn() },
      },
    });
    vi.stubGlobal("location", {
      hostname: "claude.ai",
      href: "https://claude.ai/settings/usage",
    });
    document.body.textContent = "$120.00 of $2,000.00 spent";
    Object.defineProperty(document.body, "innerText", {
      configurable: true,
      value: "$120.00 of $2,000.00 spent",
    });

    vi.resetModules();
    const { runPublishForTest } = await import("../src/content");
    await runPublishForTest();
    await runPublishForTest();

    const pageUsageCalls = sendMessage.mock.calls.filter(
      ([message]) => typeof message === "object" && message !== null && message.type === "PAGE_USAGE",
    );
    expect(pageUsageCalls).toHaveLength(1);
  });

  it("coalesces mutation-driven publishes behind a debounce window", async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "GET_RUNTIME_STATUS") {
        return { refreshInProgress: false, collectingActive: false };
      }
      return { ok: true };
    });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
        onMessage: { addListener: vi.fn() },
      },
    });
    vi.stubGlobal("location", {
      hostname: "claude.ai",
      href: "https://claude.ai/settings/usage",
    });
    document.body.textContent = "$120.00 of $2,000.00 spent";
    Object.defineProperty(document.body, "innerText", {
      configurable: true,
      value: "$120.00 of $2,000.00 spent",
    });

    vi.resetModules();
    const { MUTATION_PUBLISH_DEBOUNCE_MS, scheduleMutationPublishForTest } = await import("../src/content");
    scheduleMutationPublishForTest();
    scheduleMutationPublishForTest();
    scheduleMutationPublishForTest();
    await vi.advanceTimersByTimeAsync(MUTATION_PUBLISH_DEBOUNCE_MS);

    const pageUsageCalls = sendMessage.mock.calls.filter(
      ([message]) => typeof message === "object" && message !== null && message.type === "PAGE_USAGE",
    );
    expect(pageUsageCalls).toHaveLength(1);
  });

  it("rate-limits publishes that arrive within the minimum interval", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-25T12:00:00.000Z"));
    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "GET_RUNTIME_STATUS") {
        return { refreshInProgress: false, collectingActive: false };
      }
      return { ok: true };
    });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
        onMessage: { addListener: vi.fn() },
      },
    });
    vi.stubGlobal("location", {
      hostname: "claude.ai",
      href: "https://claude.ai/settings/usage",
    });
    Object.defineProperty(document.body, "innerText", {
      configurable: true,
      value: "$120.00 of $2,000.00 spent",
    });

    vi.resetModules();
    const { MIN_PUBLISH_INTERVAL_MS, runPublishForTest } = await import("../src/content");
    const pageUsageCount = () => sendMessage.mock.calls.filter(
      ([message]) => typeof message === "object" && message !== null && message.type === "PAGE_USAGE",
    ).length;

    await runPublishForTest();

    document.body.textContent = "$130.00 of $2,000.00 spent";
    Object.defineProperty(document.body, "innerText", {
      configurable: true,
      value: "$130.00 of $2,000.00 spent",
    });
    vi.setSystemTime(new Date("2026-07-25T12:00:01.000Z"));
    await runPublishForTest();
    expect(pageUsageCount()).toBe(1);

    vi.setSystemTime(new Date(Date.parse("2026-07-25T12:00:00.000Z") + MIN_PUBLISH_INTERVAL_MS));
    await runPublishForTest();
    expect(pageUsageCount()).toBe(2);
  });

  it("exposes publishUsageForTest for direct send retries", async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn()
      .mockRejectedValueOnce(new Error("Receiving end does not exist."))
      .mockResolvedValue({ ok: true });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
        onMessage: { addListener: vi.fn() },
      },
    });

    const { publishUsageForTest } = await import("../src/content");
    publishUsageForTest({
      provider: "claude",
      kind: "usage",
      used: 10,
      limit: 2000,
      nativeUnit: "usd",
    });

    await vi.runAllTimersAsync();
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });
});
