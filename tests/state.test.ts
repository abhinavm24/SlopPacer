import { afterEach, describe, expect, it, vi } from "vitest";
import { createBackup } from "../src/backup";
import { normalizeUsd } from "../src/normalization";
import { createInitialState, getState, normalizeBudgetUsd, recordSnapshot, restoreBackup, saveSettings, saveState } from "../src/state";
import * as backupModule from "../src/backup";

describe("extension settings", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps scheduled Cursor focus disabled by default", () => {
    expect(createInitialState().settings.allowScheduledCursorFocus).toBe(false);
  });

  it("persists the scheduled Cursor focus preference", async () => {
    let stored = createInitialState();
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ aiUsageMeterState: stored })),
          set: vi.fn(async ({ aiUsageMeterState }) => { stored = aiUsageMeterState; }),
        },
      },
    });

    const state = await saveSettings(
      { claude: 2_000, chatgpt: 2_000, cursor: 2_000 },
      13,
      15,
      true,
    );

    expect(state.settings.allowScheduledCursorFocus).toBe(true);
    expect(stored.settings.allowScheduledCursorFocus).toBe(true);
  });

  it("rejects NaN budgets in saveSettings", async () => {
    let stored = createInitialState();
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ aiUsageMeterState: stored })),
          set: vi.fn(async ({ aiUsageMeterState }) => { stored = aiUsageMeterState; }),
        },
      },
    });

    await expect(saveSettings(
      { claude: Number.NaN, chatgpt: 2_000, cursor: 2_000 },
      13,
      15,
      false,
    )).rejects.toThrow(/budget/i);
  });

  it("normalizes valid budgets", () => {
    expect(normalizeBudgetUsd(0)).toBe(0);
    expect(normalizeBudgetUsd(1_500)).toBe(1_500);
    expect(() => normalizeBudgetUsd(Number.NaN)).toThrow(/budget/i);
  });

  it("refuses to persist invalid extension state", async () => {
    const set = vi.fn();
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ aiUsageMeterState: createInitialState() })),
          set,
        },
      },
    });
    const invalid = createInitialState() as unknown as { schemaVersion: number };
    invalid.schemaVersion = 99;

    await expect(saveState(invalid as ReturnType<typeof createInitialState>)).rejects.toThrow(
      /invalid extension state/i,
    );
    expect(set).not.toHaveBeenCalled();
  });

  it("resets invalid stored state with an explicit warning message", async () => {
    let stored = createInitialState();
    const set = vi.fn(async ({ aiUsageMeterState }) => { stored = aiUsageMeterState; });
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ aiUsageMeterState: stored })),
          set,
        },
      },
    });
    vi.spyOn(backupModule, "parseExtensionState").mockReturnValueOnce(undefined);

    const state = await getState();

    expect(state.providers.claude.message).toBe("Local data was reset because stored state was invalid.");
    expect(set).toHaveBeenCalled();
  });

  it("defaults only a corrupt setting while preserving exportable state", async () => {
    const stored = createInitialState();
    stored.providers.claude.budgetUsd = 875;
    stored.providers.claude.history = [{
      date: "2026-07-18",
      equivalentUsedUsd: 17,
      nativeUsed: 17,
    }];
    stored.settings.retentionMonths = 6;
    stored.settings.allowScheduledCursorFocus = true;
    stored.lastRefreshAt = "2026-07-19T11:30:00.000Z";
    const corrupt = structuredClone(stored) as unknown as {
      settings: { syncMinutes: unknown };
    };
    corrupt.settings.syncMinutes = "often";
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ aiUsageMeterState: corrupt })),
        },
      },
    });

    const state = await getState();

    expect(state.providers.claude).toEqual(stored.providers.claude);
    expect(state.settings).toEqual({
      retentionMonths: 6,
      syncMinutes: createInitialState().settings.syncMinutes,
      allowScheduledCursorFocus: true,
    });
    expect(state.lastRefreshAt).toBe(stored.lastRefreshAt);
    expect(() => createBackup(state, "2026-07-19T12:00:00.000Z")).not.toThrow();
  });

  it("defaults a corrupt provider field and drops only invalid history entries", async () => {
    const stored = createInitialState();
    const validHistory = [
      { date: "2026-07-17", equivalentUsedUsd: 8, nativeUsed: 8 },
      { date: "2026-07-19", equivalentUsedUsd: 13, actualUsedUsd: 12 },
    ];
    stored.providers.claude = {
      id: "claude",
      status: "connected",
      budgetUsd: 950,
      snapshot: {
        provider: "claude",
        capturedAt: "2026-07-19T11:30:00.000Z",
        cycleStart: "2026-07-01",
        cycleEnd: "2026-07-31",
        nativeUnit: "usd",
        nativeUsed: 21,
        nativeLimit: 100,
        budgetUsd: 950,
        actualUsedUsd: 21,
        equivalentUsedUsd: 21,
        remainingUsd: 929,
        utilizationPercent: 2.21,
        source: "api",
      },
      history: validHistory,
      message: "Connected",
      lastAttemptAt: "2026-07-19T11:30:00.000Z",
      lastSuccessAt: "2026-07-19T11:30:00.000Z",
    };
    const corrupt = structuredClone(stored) as unknown as {
      providers: {
        claude: {
          status: unknown;
          history: unknown[];
        };
      };
    };
    corrupt.providers.claude.status = "mystery";
    corrupt.providers.claude.history.splice(
      1,
      0,
      { date: "not-a-date", equivalentUsedUsd: 999 },
      { date: "2026-07-18", equivalentUsedUsd: Number.POSITIVE_INFINITY },
    );
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ aiUsageMeterState: corrupt })),
        },
      },
    });

    const state = await getState();

    expect(state.providers.claude.status).toBe("not_configured");
    expect(state.providers.claude.budgetUsd).toBe(950);
    expect(state.providers.claude.snapshot).toEqual(stored.providers.claude.snapshot);
    expect(state.providers.claude.history).toEqual(validHistory);
    expect(state.providers.claude.message).toBe("Connected");
    expect(state.providers.claude.lastSuccessAt).toBe("2026-07-19T11:30:00.000Z");
    expect(() => createBackup(state, "2026-07-19T12:00:00.000Z")).not.toThrow();
  });

  it("preserves valid prior state while filling current defaults", async () => {
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({
            aiUsageMeterState: {
              schemaVersion: 2,
              providers: {
                claude: {
                  id: "claude",
                  status: "connected",
                  budgetUsd: 750,
                  history: [],
                },
              },
              settings: { retentionMonths: 6, syncMinutes: 60 },
            },
          })),
        },
      },
    });

    const state = await getState();

    expect(state.providers.claude.budgetUsd).toBe(750);
    expect(state.providers.cursor.status).toBe("not_configured");
    expect(state.settings).toEqual({
      retentionMonths: 6,
      syncMinutes: 60,
      allowScheduledCursorFocus: false,
    });
    expect(() => createBackup(state, "2026-07-19T12:00:00.000Z")).not.toThrow();
  });
});

describe("recordSnapshot first capture", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubStorage(): void {
    let stored = createInitialState();
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ aiUsageMeterState: stored })),
          set: vi.fn(async ({ aiUsageMeterState }) => { stored = aiUsageMeterState; }),
        },
      },
    });
  }

  it("spreads first-capture month-to-date evenly across elapsed days", async () => {
    stubStorage();
    const state = await recordSnapshot(
      normalizeUsd("claude", 100, 2_000, "2026-07-05T09:00:00.000Z", "2026-07-01", "2026-07-31", "page"),
    );
    const history = state.providers.claude.history;

    expect(history.map((entry) => entry.date)).toEqual([
      "2026-07-01", "2026-07-02", "2026-07-03", "2026-07-04", "2026-07-05",
    ]);
    for (const entry of history) expect(entry.equivalentUsedUsd).toBeCloseTo(20);
    expect(history.reduce((sum, entry) => sum + entry.equivalentUsedUsd, 0)).toBeCloseTo(100);
  });

  it("records the full amount on a single day when captured on the cycle start", async () => {
    stubStorage();
    const state = await recordSnapshot(
      normalizeUsd("claude", 60, 2_000, "2026-07-01T09:00:00.000Z", "2026-07-01", "2026-07-31", "page"),
    );

    expect(state.providers.claude.history).toEqual([
      { date: "2026-07-01", equivalentUsedUsd: 60, actualUsedUsd: 60, nativeUsed: 60 },
    ]);
  });

  it("attributes only the incremental delta on later same-cycle captures", async () => {
    stubStorage();
    await recordSnapshot(
      normalizeUsd("claude", 100, 2_000, "2026-07-05T09:00:00.000Z", "2026-07-01", "2026-07-31", "page"),
    );
    const state = await recordSnapshot(
      normalizeUsd("claude", 130, 2_000, "2026-07-05T15:00:00.000Z", "2026-07-01", "2026-07-31", "page"),
    );
    const today = state.providers.claude.history.find((entry) => entry.date === "2026-07-05")!;

    expect(today.equivalentUsedUsd).toBeCloseTo(50);
    expect(state.providers.claude.history.reduce((sum, entry) => sum + entry.equivalentUsedUsd, 0)).toBeCloseTo(130);
  });

  it("does not record negative daily deltas when usage decreases", async () => {
    stubStorage();
    await recordSnapshot(
      normalizeUsd("claude", 100, 2_000, "2026-07-05T09:00:00.000Z", "2026-07-01", "2026-07-31", "page"),
    );
    const state = await recordSnapshot(
      normalizeUsd("claude", 80, 2_000, "2026-07-05T15:00:00.000Z", "2026-07-01", "2026-07-31", "page"),
    );
    const today = state.providers.claude.history.find((entry) => entry.date === "2026-07-05")!;

    expect(today.equivalentUsedUsd).toBeGreaterThanOrEqual(0);
    expect(today.equivalentUsedUsd).toBeCloseTo(0);
  });

  it("replaces inferred cycle days with authoritative rendered daily usage", async () => {
    stubStorage();
    await recordSnapshot(
      normalizeUsd("cursor", 100, 2_000, "2026-07-03T09:00:00.000Z", "2026-07-01", "2026-07-31", "page"),
    );
    const state = await recordSnapshot(
      normalizeUsd("cursor", 100, 2_000, "2026-07-03T15:00:00.000Z", "2026-07-01", "2026-07-31", "page"),
      [
        { date: "2026-07-01", equivalentUsedUsd: 10, actualUsedUsd: 10, nativeUsed: 10 },
        { date: "2026-07-02", equivalentUsedUsd: 25, actualUsedUsd: 25, nativeUsed: 25 },
        { date: "2026-07-03", equivalentUsedUsd: 65, actualUsedUsd: 65, nativeUsed: 65 },
      ],
    );

    expect(state.providers.cursor.history).toEqual([
      { date: "2026-07-01", equivalentUsedUsd: 10, actualUsedUsd: 10, nativeUsed: 10 },
      { date: "2026-07-02", equivalentUsedUsd: 25, actualUsedUsd: 25, nativeUsed: 25 },
      { date: "2026-07-03", equivalentUsedUsd: 65, actualUsedUsd: 65, nativeUsed: 65 },
    ]);
  });
});

describe("backup restore", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("replaces the complete stored state after validation", async () => {
    let stored = createInitialState();
    stored.providers.claude.budgetUsd = 100;
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ aiUsageMeterState: stored })),
          set: vi.fn(async ({ aiUsageMeterState }) => { stored = aiUsageMeterState; }),
        },
      },
    });
    const imported = createInitialState();
    imported.providers.claude.budgetUsd = 900;
    imported.providers.cursor.history = [{
      date: "2026-07-18",
      equivalentUsedUsd: 12,
      nativeUsed: 120,
    }];
    imported.settings.syncMinutes = 60;
    const exportedAt = "2026-07-19T12:00:00.000Z";

    const result = await restoreBackup(createBackup(imported, exportedAt));

    expect(result).toEqual({ ok: true, state: imported, exportedAt });
    expect(stored).toEqual(imported);
  });

  it("does not write an invalid backup", async () => {
    const set = vi.fn();
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async () => ({ aiUsageMeterState: createInitialState() })),
          set,
        },
      },
    });

    expect(await restoreBackup(createInitialState())).toEqual({
      ok: false,
      error: "invalid_format",
    });
    expect(set).not.toHaveBeenCalled();
  });
});
