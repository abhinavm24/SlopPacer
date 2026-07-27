// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContentMessage, PageUsageResult } from "../src/types";

type ContentListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: PageUsageResult) => void,
) => boolean | undefined;

describe("content usage scraping", () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function loadContent(
    url: string,
    text: string,
  ): Promise<{
    listener: ContentListener;
    sendMessage: ReturnType<typeof vi.fn>;
  }> {
    let listener: ContentListener | undefined;
    const sendMessage = vi.fn();
    vi.stubGlobal("location", {
      href: url,
    });
    Object.defineProperty(document.body, "innerText", {
      configurable: true,
      value: text,
    });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
        onMessage: {
          addListener: vi.fn((value: ContentListener) => {
            listener = value;
          }),
        },
      },
    });

    await import("../src/content");
    return { listener: listener!, sendMessage };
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
    const { listener } = await loadContent(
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
    const { listener } = await loadContent(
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
    const { listener } = await loadContent(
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

  it("answers SCRAPE_USAGE for the current month-to-date Cursor range", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 17, 12));
    const { listener } = await loadContent(
      "https://cursor.com/dashboard/usage?from=2026-07-01&to=2026-07-17",
      "Your monthly usage $57.06 / $2,000",
    );

    await expect(scrape(listener, {
      type: "SCRAPE_USAGE",
      provider: "cursor",
    })).resolves.toMatchObject({
      provider: "cursor",
      kind: "usage",
      used: 57.06,
    });
  });

  it.each([
    ["claude", "https://claude.ai/login"],
    ["cursor", "https://cursor.com/login"],
    ["cursor", "https://authenticator.cursor.sh/?returnTo=https%3A%2F%2Fcursor.com%2Fdashboard%2Fusage"],
  ] as const)("detects a logged-out %s redirect", async (provider, url) => {
    const { listener } = await loadContent(url, "Sign in to continue");

    await expect(scrape(listener, {
      type: "SCRAPE_USAGE",
      provider,
    })).resolves.toMatchObject({
      provider,
      kind: "auth_required",
    });
  });

  it("does not treat a non-login path as an authentication redirect", async () => {
    const { listener } = await loadContent(
      "https://cursor.com/dashboard/authorization",
      "Sign in to continue",
    );

    await expect(scrape(listener, {
      type: "SCRAPE_USAGE",
      provider: "cursor",
    })).resolves.toMatchObject({
      provider: "cursor",
      kind: "unavailable",
    });
  });

  it.each([
    null,
    { type: "OTHER" },
    { type: "SCRAPE_USAGE", provider: "other" },
  ])("ignores invalid messages without responding", async (message) => {
    const { listener } = await loadContent(
      "https://claude.ai/new#settings/usage",
      "$120.00 of $2,000.00 spent",
    );
    const sendResponse = vi.fn();

    expect(listener(message, {}, sendResponse)).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it("does not publish usage on load or DOM mutation", async () => {
    vi.useFakeTimers();
    const { sendMessage } = await loadContent(
      "https://claude.ai/new#settings/usage",
      "$120.00 of $2,000.00 spent",
    );

    document.body.append(document.createElement("div"));
    await vi.runAllTimersAsync();

    expect(sendMessage).not.toHaveBeenCalled();
  });
});
