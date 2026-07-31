import { trackTempTab, untrackTempTab } from "./collection-session";
import { normalizeCredits, normalizeUsd } from "./normalization";
import {
  PROVIDERS,
  isProviderUsageUrl,
  providerUsageUrl,
} from "./providers";
import type { DailyUsage, PageUsageResult, ProviderId, ProviderSnapshot } from "./types";

export type CollectionResult =
  | { kind: "success"; snapshot: ProviderSnapshot; dailyUsage?: DailyUsage[] }
  | { kind: "auth_required"; message: string }
  | { kind: "page_required" | "retryable_error" | "error"; message: string };

const TEMPORARY_PAGE_TIMEOUT_MS = 10_000;
const TEMPORARY_PAGE_POLL_MS = 500;

function cycle(now = new Date()): { start: string; end: string } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    start: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10),
    end: new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10),
  };
}

function cycleForDailyUsage(date: string): { start: string; end: string } | undefined {
  const match = date.match(/^(\d{4})-(\d{2})-\d{2}$/);
  if (!match?.[1] || !match[2]) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || month < 1 || month > 12) return undefined;
  return {
    start: `${match[1]}-${match[2]}-01`,
    end: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
  };
}

function pageSnapshot(result: PageUsageResult, budgetUsd: number): CollectionResult {
  if (result.kind === "auth_required") return { kind: "auth_required", message: result.message ?? "Sign in required." };
  if (result.kind !== "usage" || result.used === undefined || result.limit === undefined || !result.nativeUnit) {
    return { kind: "error", message: result.message ?? "Usage values were not found on the page." };
  }
  const now = new Date().toISOString();
  const dailyUsage = result.dailyUsage?.map(({ date, usedUsd }) => ({
    date,
    equivalentUsedUsd: usedUsd,
    actualUsedUsd: usedUsd,
    nativeUsed: usedUsd,
  }));
  const used = dailyUsage?.length
    ? Math.round(dailyUsage.reduce((sum, item) => sum + item.equivalentUsedUsd, 0) * 100) / 100
    : result.used;
  const current = dailyUsage?.[0]
    ? cycleForDailyUsage(dailyUsage[0].date) ?? cycle()
    : cycle();
  const snapshot = result.nativeUnit === "credits"
    ? normalizeCredits(result.provider, used, result.limit, budgetUsd, now, current.start, current.end, "page")
    : normalizeUsd(result.provider, used, result.limit || budgetUsd, now, current.start, current.end, "page");
  return { kind: "success", snapshot, ...(dailyUsage?.length ? { dailyUsage } : {}) };
}

function orderTabs(tabs: chrome.tabs.Tab[]): chrome.tabs.Tab[] {
  return [...tabs].sort((a, b) => {
    if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
    return (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
  });
}

async function scrapeTab(
  tabId: number,
  provider: ProviderId,
  budgetUsd: number,
): Promise<CollectionResult | undefined> {
  const result = await chrome.tabs.sendMessage(tabId, {
    type: "SCRAPE_USAGE",
    provider,
  }) as PageUsageResult | undefined;
  return result && result.kind !== "unavailable"
    ? pageSnapshot(result, budgetUsd)
    : undefined;
}

async function fromOpenPage(provider: ProviderId, budgetUsd: number): Promise<CollectionResult | undefined> {
  const origin = new URL(PROVIDERS[provider].usageUrl).origin;
  const tabs = await chrome.tabs.query({ url: `${origin}/*` });
  const validTabs = tabs.filter(
    (tab) => tab.url !== undefined && isProviderUsageUrl(provider, tab.url),
  );
  for (const tab of orderTabs(validTabs)) {
    if (!tab.id) continue;
    try {
      const result = await scrapeTab(tab.id, provider, budgetUsd);
      if (result) return result;
    } catch {
      // Older tabs may predate installation; a temporary page can still be used.
    }
  }
  return undefined;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fromTemporaryPage(
  provider: ProviderId,
  budgetUsd: number,
  allowVisiblePage: boolean,
): Promise<CollectionResult | undefined> {
  const needsVisiblePage = provider === "cursor" && allowVisiblePage;
  const [previousTab] = needsVisiblePage ? await chrome.tabs.query({ active: true, currentWindow: true }) : [];
  const tab = await chrome.tabs.create({ url: providerUsageUrl(provider), active: needsVisiblePage });
  if (!tab.id) return undefined;
  await trackTempTab(tab.id);
  const deadline = Date.now() + TEMPORARY_PAGE_TIMEOUT_MS;
  try {
    while (Date.now() < deadline) {
      try {
        const result = await scrapeTab(tab.id, provider, budgetUsd);
        if (result) return result;
      } catch {
        // The content script is not ready while the temporary page is loading.
      }
      await wait(TEMPORARY_PAGE_POLL_MS);
    }
    return {
      kind: "retryable_error",
      message: `Timed out after ${TEMPORARY_PAGE_TIMEOUT_MS / 1_000}s waiting for ${PROVIDERS[provider].name} usage to load.`,
    };
  } finally {
    try {
      await chrome.tabs.remove(tab.id);
    } catch {
      // The user may have closed the temporary tab first.
    }
    await untrackTempTab(tab.id);
    if (needsVisiblePage && previousTab?.id) {
      try {
        await chrome.tabs.update(previousTab.id, { active: true });
      } catch {
        // The previous tab or its window may have been closed during refresh.
      }
    }
  }
}

export async function collectProvider(
  provider: ProviderId,
  budgetUsd: number,
  allowVisiblePage = false,
): Promise<CollectionResult> {
  return (await fromOpenPage(provider, budgetUsd)) ?? (await fromTemporaryPage(provider, budgetUsd, allowVisiblePage)) ?? {
    kind: "page_required",
    message: `Open ${PROVIDERS[provider].name} Usage to update its current total.`,
  };
}
