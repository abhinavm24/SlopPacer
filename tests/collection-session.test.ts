import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupOrphanTempTabs, trackTempTab, untrackTempTab } from "../src/collection-session";

describe("collection session", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("removes tracked temporary tabs during cleanup", async () => {
    const sessionStorage: Record<string, unknown> = {};
    const remove = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStorage[key] })),
          set: vi.fn(async (value: Record<string, unknown>) => {
            Object.assign(sessionStorage, value);
          }),
        },
      },
      tabs: { remove },
    });

    await trackTempTab(11);
    await trackTempTab(12);
    await cleanupOrphanTempTabs();

    expect(remove).toHaveBeenCalledWith(11);
    expect(remove).toHaveBeenCalledWith(12);
    expect(sessionStorage.slopPacerTempTabIds).toEqual([]);
  });

  it("drops a tab id after untrack", async () => {
    const sessionStorage: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStorage[key] })),
          set: vi.fn(async (value: Record<string, unknown>) => {
            Object.assign(sessionStorage, value);
          }),
        },
      },
      tabs: { remove: vi.fn().mockResolvedValue(undefined) },
    });

    await trackTempTab(21);
    await untrackTempTab(21);
    expect(sessionStorage.slopPacerTempTabIds).toEqual([]);
  });
});
