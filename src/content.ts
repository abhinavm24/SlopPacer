import { providerForHost, sendPageUsage } from "./content-helpers";
import { parseUsagePage } from "./page-parser";
import type { ContentMessage, PageUsageResult } from "./types";

export const MUTATION_PUBLISH_DEBOUNCE_MS = 1_500;
export const MIN_PUBLISH_INTERVAL_MS = 2_000;

// Ask the background worker; content scripts cannot read chrome.storage.session.
async function isCollectingActive(): Promise<boolean> {
  try {
    const status = await chrome.runtime.sendMessage({ type: "GET_RUNTIME_STATUS" });
    return typeof status === "object"
      && status !== null
      && "collectingActive" in status
      && status.collectingActive === true;
  } catch {
    return false;
  }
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
let lastPublishedAt = 0;

export function publishUsageForTest(result: PageUsageResult): void {
  void sendPageUsage(result);
}

export async function runPublishForTest(): Promise<void> {
  await publish();
}

export function scheduleMutationPublishForTest(): void {
  scheduleMutationPublish();
}

async function publish(): Promise<void> {
  if (await isCollectingActive()) return;
  const result = scrape();
  if (!result || result.kind === "unavailable") return;
  const serialized = JSON.stringify(result);
  if (serialized === lastResult) return;
  if (Date.now() - lastPublishedAt < MIN_PUBLISH_INTERVAL_MS) return;
  lastResult = serialized;
  lastPublishedAt = Date.now();
  void sendPageUsage(result);
}

function scheduleMutationPublish(): void {
  if (typeof document === "undefined") return;
  clearTimeout(Number(document.documentElement.dataset.aiUsageTimer));
  const timer = window.setTimeout(() => { void publish(); }, MUTATION_PUBLISH_DEBOUNCE_MS);
  document.documentElement.dataset.aiUsageTimer = String(timer);
}

setTimeout(() => { void publish(); }, 1500);
setTimeout(() => { void publish(); }, 5000);
if (typeof document !== "undefined") {
  new MutationObserver(() => {
    if (typeof document === "undefined") return;
    scheduleMutationPublish();
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
}
