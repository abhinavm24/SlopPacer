import { createBackup } from "./backup";
import { cleanupOrphanTempTabs, isCollectingActive, setCollectingActive } from "./collection-session";
import { collectProvider, normalizePageResult, type CollectionResult } from "./collectors";
import {
  INVALID_EXTENSION_MESSAGE_RESPONSE,
  parseExtensionMessage,
  type ExtensionMessage,
  type ImportDataResult,
} from "./messages";
import { providerUsageUrl } from "./providers";
import { SerialTaskQueue } from "./serial-queue";
import {
  createInitialState,
  getState,
  recordSnapshot,
  resetHistory,
  restoreBackup,
  saveSettings,
  saveState,
  updateProvider,
} from "./state";
import { normalizeSyncMinutes } from "./sync";
import {
  PROVIDER_IDS,
  type ExtensionState,
  type ProviderId,
  type ProviderState,
} from "./types";

const REFRESH_ALARM = "refresh-ai-usage";
const AUTH_PROMPT_COOLDOWN_MS = 15 * 60 * 1000;
const stateTasks = new SerialTaskQueue();
const pendingSignIns = new Map<ProviderId, Promise<ExtensionState>>();
let refreshPromise: Promise<void> | undefined;
let refreshAllowsVisibleCursor = false;

async function scheduleRefresh(minutes: number): Promise<void> {
  await chrome.alarms.clear(REFRESH_ALARM);
  await chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: normalizeSyncMinutes(minutes) });
}

async function ensureInitialized(): Promise<void> {
  await cleanupOrphanTempTabs();
  await stateTasks.run(async () => {
    const stored = await chrome.storage.local.get("aiUsageMeterState");
    if (!stored.aiUsageMeterState) await saveState(createInitialState());
    await scheduleRefresh((await getState()).settings.syncMinutes);
  });
}

async function collectProviderSafe(
  provider: ProviderId,
  budgetUsd: number,
  allowVisibleCursor: boolean,
): Promise<{ provider: ProviderId; result: CollectionResult }> {
  try {
    return {
      provider,
      result: await collectProvider(provider, budgetUsd, allowVisibleCursor),
    };
  } catch (error: unknown) {
    return {
      provider,
      result: {
        kind: "error",
        message: error instanceof Error ? error.message : "Usage collection failed.",
      },
    };
  }
}

async function applyResult(
  provider: ProviderId,
  result: CollectionResult,
  attemptedAt: string,
  beforeRefresh?: ProviderState,
): Promise<void> {
  if (result.kind === "success") {
    await recordSnapshot(result.snapshot);
    return;
  }
  const prior = beforeRefresh ?? (await getState()).providers[provider];
  if (
    result.kind === "auth_required"
    && prior.status === "auth_required"
    && prior.message === result.message
    && prior.lastAttemptAt
    && Date.parse(attemptedAt) - Date.parse(prior.lastAttemptAt) < AUTH_PROMPT_COOLDOWN_MS
  ) {
    return;
  }
  const current = (await getState()).providers[provider];
  await updateProvider(provider, {
    status: result.kind === "page_required" && current.snapshot ? "connected" : result.kind,
    message: result.kind === "page_required" && current.snapshot ? `${result.message} Last successful value is retained.` : result.message,
    lastAttemptAt: attemptedAt,
  });
}

async function updateBadge(): Promise<void> {
  const state = await getState();
  const needsAuth = PROVIDER_IDS.some((id) => state.providers[id].status === "auth_required");
  await chrome.action.setBadgeBackgroundColor({ color: "#b45309" });
  await chrome.action.setBadgeText({ text: needsAuth ? "!" : "" });
}

async function runRefresh(allowVisibleCursor: boolean): Promise<void> {
  const attemptedAt = new Date().toISOString();
  await setCollectingActive(true);
  try {
    const state = await getState();
    const previousProviders = Object.fromEntries(
      PROVIDER_IDS.map((id) => [id, { ...state.providers[id] }]),
    ) as Record<ProviderId, ProviderState>;
    for (const provider of PROVIDER_IDS) {
      await updateProvider(provider, { status: "checking", lastAttemptAt: attemptedAt });
    }
    const results = await Promise.all(
      PROVIDER_IDS.map((provider) => collectProviderSafe(
        provider,
        state.providers[provider].budgetUsd,
        allowVisibleCursor,
      )),
    );
    for (const { provider, result } of results) {
      try {
        await applyResult(provider, result, attemptedAt, previousProviders[provider]);
      } catch (error: unknown) {
        await updateProvider(provider, {
          status: "error",
          message: error instanceof Error ? error.message : "Could not save usage result.",
          lastAttemptAt: attemptedAt,
        });
      }
    }
    const refreshed = await getState();
    refreshed.lastRefreshAt = attemptedAt;
    await saveState(refreshed);
  } finally {
    await setCollectingActive(false);
    await updateBadge();
  }
}

async function refreshAll(allowVisibleCursor = false): Promise<void> {
  const activeRefresh = refreshPromise;
  if (activeRefresh && allowVisibleCursor && !refreshAllowsVisibleCursor) {
    await activeRefresh.catch(() => undefined);
    return refreshAll(true);
  }
  if (activeRefresh) return activeRefresh;
  refreshAllowsVisibleCursor = allowVisibleCursor;
  const queuedRefresh = stateTasks.run(() => runRefresh(allowVisibleCursor));
  const trackedRefresh = queuedRefresh.finally(() => {
    if (refreshPromise === trackedRefresh) {
      refreshPromise = undefined;
      refreshAllowsVisibleCursor = false;
    }
  });
  refreshPromise = trackedRefresh;
  return trackedRefresh;
}

function isRefreshInProgress(): boolean {
  return refreshPromise !== undefined;
}

async function refreshScheduled(): Promise<void> {
  const state = await stateTasks.run(getState);
  await refreshAll(state.settings.allowScheduledCursorFocus);
}

async function importData(backup: unknown): Promise<ImportDataResult> {
  return stateTasks.run(async () => {
    const result = await restoreBackup(backup);
    if (result.ok) {
      await Promise.allSettled([
        scheduleRefresh(result.state.settings.syncMinutes),
        updateBadge(),
      ]);
    }
    return result;
  });
}

async function openSignIn(provider: ProviderId): Promise<ExtensionState> {
  const inFlight = pendingSignIns.get(provider);
  if (inFlight) return inFlight;

  const signInPromise = (async () => {
    await chrome.tabs.create({ url: providerUsageUrl(provider), active: true });
    return stateTasks.run(() => updateProvider(provider, {
      status: "checking",
      message: "Usage page opened. If prompted, sign in; then return and refresh.",
    }));
  })();

  pendingSignIns.set(provider, signInPromise);
  return signInPromise.finally(() => {
    if (pendingSignIns.get(provider) === signInPromise) {
      pendingSignIns.delete(provider);
    }
  });
}

async function acceptPageUsage(message: Extract<ExtensionMessage, { type: "PAGE_USAGE" }>): Promise<void> {
  const state = await getState();
  await applyResult(message.result.provider, normalizePageResult(message.result, state.providers[message.result.provider].budgetUsd), new Date().toISOString());
  await updateBadge();
}

async function handleMessage(message: ExtensionMessage): Promise<unknown> {
  switch (message.type) {
    case "GET_STATE":
      return getState();
    case "GET_RUNTIME_STATUS":
      return {
        refreshInProgress: isRefreshInProgress(),
        collectingActive: await isCollectingActive(),
      };
    case "REFRESH_ALL":
      await refreshAll(true);
      return stateTasks.run(getState);
    case "SAVE_SETTINGS":
      return stateTasks.run(async () => {
        const state = await saveSettings(
          message.budgets,
          message.retentionMonths,
          message.syncMinutes,
          message.allowScheduledCursorFocus,
        );
        await scheduleRefresh(state.settings.syncMinutes);
        return state;
      });
    case "OPEN_SIGN_IN":
      return openSignIn(message.provider);
    case "PAGE_USAGE":
      await stateTasks.run(() => acceptPageUsage(message));
      return { ok: true };
    case "EXPORT_DATA":
      return createBackup(await getState());
    case "IMPORT_DATA":
      return importData(message.backup);
    case "RESET_HISTORY":
      return stateTasks.run(resetHistory);
    default: {
      const exhaustiveMessage: never = message;
      return exhaustiveMessage;
    }
  }
}

chrome.runtime.onInstalled.addListener(() => { void ensureInitialized().then(refreshScheduled); });
chrome.runtime.onStartup.addListener(() => { void ensureInitialized().then(refreshScheduled); });
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === REFRESH_ALARM) void refreshScheduled(); });

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  const parsed = parseExtensionMessage(message);
  if (!parsed.ok) {
    sendResponse(INVALID_EXTENSION_MESSAGE_RESPONSE);
    return true;
  }
  const validMessage = parsed.message;
  void handleMessage(validMessage).then(sendResponse).catch((error: unknown) => {
    if (validMessage.type === "IMPORT_DATA") {
      const result: ImportDataResult = { ok: false, error: "import_failed" };
      sendResponse(result);
      return;
    }
    sendResponse({ error: error instanceof Error ? error.message : "Unexpected error" });
  });
  return true;
});

void ensureInitialized();
