import { parseUsagePage } from "./page-parser";
import { isProviderUsageUrl } from "./providers";
import {
  PROVIDER_IDS,
  type ContentMessage,
  type PageUsageResult,
  type ProviderId,
} from "./types";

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

function isContentMessage(value: unknown): value is ContentMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { type?: unknown; provider?: unknown };
  return candidate.type === "SCRAPE_USAGE"
    && PROVIDER_IDS.some((provider) => provider === candidate.provider);
}

chrome.runtime.onMessage.addListener(
  (message: unknown, _sender, sendResponse) => {
    if (!isContentMessage(message)) return false;
    sendResponse(scrape(message.provider));
    return true;
  },
);
