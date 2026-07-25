import { providerForHost, sendPageUsage } from "./content-helpers";
import { parseUsagePage } from "./page-parser";
import type { ContentMessage, PageUsageResult } from "./types";

// Keep in sync with collection-session COLLECTING_KEY.
async function isCollectingActive(): Promise<boolean> {
  const session = chrome.storage?.session;
  if (!session) return false;
  const stored = await session.get("slopPacerCollecting");
  return stored.slopPacerCollecting === true;
}

function scrape(): PageUsageResult | undefined {
  const provider = providerForHost(location.hostname);
  return provider ? parseUsagePage(provider, document.body?.innerText ?? "", location.href) : undefined;
}

chrome.runtime.onMessage.addListener((message: ContentMessage, _sender, sendResponse) => {
  if (message.type === "SCRAPE_USAGE") {
    sendResponse(scrape());
    return true;
  }
  sendResponse(undefined);
  return false;
});

let lastResult = "";

export function publishUsageForTest(result: PageUsageResult): void {
  void sendPageUsage(result);
}

export async function runPublishForTest(): Promise<void> {
  await publish();
}

async function publish(): Promise<void> {
  if (await isCollectingActive()) return;
  const result = scrape();
  if (!result || result.kind === "unavailable") return;
  const serialized = JSON.stringify(result);
  if (serialized === lastResult) return;
  lastResult = serialized;
  void sendPageUsage(result);
}

setTimeout(() => { void publish(); }, 1500);
setTimeout(() => { void publish(); }, 5000);
if (typeof document !== "undefined") {
  new MutationObserver(() => {
    if (typeof document === "undefined") return;
    clearTimeout(Number(document.documentElement.dataset.aiUsageTimer));
    const timer = window.setTimeout(() => { void publish(); }, 800);
    document.documentElement.dataset.aiUsageTimer = String(timer);
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
}
