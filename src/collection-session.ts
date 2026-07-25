const TEMP_TAB_IDS_KEY = "slopPacerTempTabIds";
const COLLECTING_KEY = "slopPacerCollecting";

function sessionArea(): chrome.storage.SessionStorageArea | undefined {
  return chrome.storage?.session;
}

function tabIds(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((id): id is number => typeof id === "number") : [];
}

export async function trackTempTab(tabId: number): Promise<void> {
  const session = sessionArea();
  if (!session) return;
  const stored = await session.get(TEMP_TAB_IDS_KEY);
  const ids = tabIds(stored[TEMP_TAB_IDS_KEY]);
  if (!ids.includes(tabId)) {
    await session.set({ [TEMP_TAB_IDS_KEY]: [...ids, tabId] });
  }
}

export async function untrackTempTab(tabId: number): Promise<void> {
  const session = sessionArea();
  if (!session) return;
  const stored = await session.get(TEMP_TAB_IDS_KEY);
  const ids = tabIds(stored[TEMP_TAB_IDS_KEY]).filter((id) => id !== tabId);
  await session.set({ [TEMP_TAB_IDS_KEY]: ids });
}

export async function cleanupOrphanTempTabs(): Promise<void> {
  const session = sessionArea();
  if (!session) return;
  const stored = await session.get(TEMP_TAB_IDS_KEY);
  const ids = tabIds(stored[TEMP_TAB_IDS_KEY]);
  if (!ids.length) return;
  await Promise.allSettled(ids.map((id) => chrome.tabs.remove(id)));
  await session.set({ [TEMP_TAB_IDS_KEY]: [] });
}

export async function setCollectingActive(active: boolean): Promise<void> {
  const session = sessionArea();
  if (!session) return;
  await session.set({ [COLLECTING_KEY]: active });
}

export async function isCollectingActive(): Promise<boolean> {
  const session = sessionArea();
  if (!session) return false;
  const stored = await session.get(COLLECTING_KEY);
  return stored[COLLECTING_KEY] === true;
}
