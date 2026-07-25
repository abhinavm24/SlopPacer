import type { PageUsageResult, ProviderId } from "./types";

export const MAX_PUBLISH_ATTEMPTS = 3;
export const RETRY_MS = 1_000;

export function providerForHost(host: string): ProviderId | undefined {
  const normalized = host.toLowerCase();
  if (normalized === "claude.ai" || normalized.endsWith(".claude.ai")) return "claude";
  if (normalized === "chatgpt.com" || normalized.endsWith(".chatgpt.com")) return "chatgpt";
  if (normalized === "cursor.com" || normalized.endsWith(".cursor.com")) return "cursor";
  return undefined;
}

export async function sendPageUsage(result: PageUsageResult, attempt = 1): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ type: "PAGE_USAGE", result });
  } catch {
    if (attempt >= MAX_PUBLISH_ATTEMPTS) return;
    globalThis.setTimeout(() => {
      void sendPageUsage(result, attempt + 1);
    }, RETRY_MS * attempt);
  }
}
