import { parseUsagePage } from "./page-parser";
import { parseCursorDailyUsage } from "./cursor-chart";
import {
  type ContentMessage,
  type PageUsageResult,
  type ProviderId,
} from "./types";

const CONTENT_PROVIDER_IDS = ["claude", "chatgpt", "cursor"] as const;
const CONTENT_PROVIDER_USAGE_URLS = {
  claude: "https://claude.ai/new#settings/usage",
  chatgpt: "https://chatgpt.com/#settings/Usage",
  cursor: "https://cursor.com/dashboard/usage",
} as const;
const CONTENT_PROVIDER_LOGIN_PATHS: Record<ProviderId, readonly string[]> = {
  claude: ["/login"],
  chatgpt: [],
  cursor: ["/login"],
};
const CURSOR_AUTHENTICATOR_ORIGIN = "https://authenticator.cursor.sh";

function expectedUsageUrl(provider: ProviderId, now = new Date()): URL {
  if (provider !== "cursor") return new URL(CONTENT_PROVIDER_USAGE_URLS[provider]);

  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const to = String(now.getDate()).padStart(2, "0");
  return new URL(`${CONTENT_PROVIDER_USAGE_URLS.cursor}?from=${year}-${month}-01&to=${year}-${month}-${to}`);
}

function sameBaseUrl(actual: URL, expected: URL): boolean {
  return actual.origin === expected.origin
    && actual.pathname === expected.pathname
    && actual.hash === expected.hash;
}

function isContentProviderUsageUrl(provider: ProviderId, candidate: string): boolean {
  try {
    const actual = new URL(candidate);
    const expected = expectedUsageUrl(provider);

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

function isContentProviderLoginUrl(provider: ProviderId, candidate: string): boolean {
  try {
    const actual = new URL(candidate);
    if (provider === "cursor" && actual.origin === CURSOR_AUTHENTICATOR_ORIGIN) {
      return true;
    }
    return actual.origin === expectedUsageUrl(provider).origin
      && CONTENT_PROVIDER_LOGIN_PATHS[provider].includes(actual.pathname);
  } catch {
    return false;
  }
}

function unavailable(provider: ProviderId): PageUsageResult {
  return {
    provider,
    kind: "unavailable",
    message: "Open the provider Usage page and wait for it to finish loading.",
  };
}

function scrape(provider: ProviderId): PageUsageResult {
  if (
    !isContentProviderUsageUrl(provider, location.href)
    && !isContentProviderLoginUrl(provider, location.href)
  ) {
    return unavailable(provider);
  }
  const result = parseUsagePage(provider, document.body?.innerText ?? "", location.href);
  if (provider !== "cursor" || result.kind !== "usage") return result;

  const dailyUsage = parseCursorDailyUsage(document, location.href);
  return dailyUsage
    ? { ...result, dailyUsage }
    : {
      provider,
      kind: "unavailable",
      message: "Wait for Cursor's daily usage chart to finish loading.",
    };
}

function isContentMessage(value: unknown): value is ContentMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { type?: unknown; provider?: unknown };
  return candidate.type === "SCRAPE_USAGE"
    && CONTENT_PROVIDER_IDS.some((provider) => provider === candidate.provider);
}

chrome.runtime.onMessage.addListener(
  (message: unknown, _sender, sendResponse) => {
    if (!isContentMessage(message)) return false;
    sendResponse(scrape(message.provider));
    return true;
  },
);
