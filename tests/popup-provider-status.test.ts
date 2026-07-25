// @vitest-environment jsdom

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeUsd } from "../src/normalization";
import { createInitialState } from "../src/state";
import type { ExtensionState, ProviderSnapshot } from "../src/types";

const testModuleUrl = new URL(import.meta.url);
if (testModuleUrl.protocol !== "file:") {
  testModuleUrl.href = pathToFileURL(import.meta.filename).href;
}
const popupMarkup = await readFile(new URL("../popup.html", testModuleUrl), "utf8");

function stateWithAuthRequiredSnapshot(): ExtensionState {
  const state = createInitialState();
  state.providers.claude.status = "auth_required";
  state.providers.claude.snapshot = normalizeUsd(
    "claude",
    400,
    2_000,
    "2026-07-17T12:00:00.000Z",
    "2026-07-01",
    "2026-07-31",
    "page",
  ) as ProviderSnapshot<"claude">;
  return state;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("popup provider status", () => {
  it("shows a stale indicator when sign-in is required but a snapshot exists", async () => {
    vi.resetModules();
    document.open();
    document.write(popupMarkup);
    document.close();

    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: { type: string }) => {
          if (message.type === "GET_STATE") return stateWithAuthRequiredSnapshot();
          if (message.type === "GET_RUNTIME_STATUS") return { refreshInProgress: false };
          throw new Error(`Unexpected message: ${message.type}`);
        }),
      },
    });

    await import("../src/popup");
    await vi.waitFor(() => {
      expect(document.querySelector(".provider-stale")?.textContent).toBe(
        "Last known value — sign in to refresh",
      );
    });
  });
});
