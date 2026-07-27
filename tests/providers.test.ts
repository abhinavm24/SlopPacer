import { describe, expect, it } from "vitest";
import { isProviderUsageUrl, providerUsageUrl } from "../src/providers";

describe("provider usage URLs", () => {
  it("opens Cursor with a month-to-date range", () => {
    const now = new Date(2026, 6, 17, 12);
    expect(providerUsageUrl("cursor", now)).toBe("https://cursor.com/dashboard/usage?from=2026-07-01&to=2026-07-17");
  });

  it("preserves the other provider URLs", () => {
    expect(providerUsageUrl("claude")).toBe("https://claude.ai/new#settings/usage");
    expect(providerUsageUrl("chatgpt")).toBe("https://chatgpt.com/#settings/Usage");
  });
});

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
