// @vitest-environment jsdom

import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInitialState } from "../src/state";

const testModuleUrl = new URL(import.meta.url);
if (testModuleUrl.protocol !== "file:") {
  testModuleUrl.href = pathToFileURL(import.meta.filename).href;
}
const popupMarkup = await readFile(new URL("../popup.html", testModuleUrl), "utf8");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("popup load", () => {
  it("shows an error instead of crashing when GET_STATE returns undefined", async () => {
    vi.resetModules();
    document.open();
    document.write(popupMarkup);
    document.close();

    const sendMessage = vi.fn(async () => undefined);
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    await import("../src/popup");
    await vi.waitFor(() => {
      expect(document.querySelector("#providers .empty-state")?.textContent).toBe(
        "Slop Pacer background did not respond.",
      );
    });
    expect(document.querySelector("#data-status")?.textContent).toBe(
      "Slop Pacer background did not respond.",
    );
    expect(document.querySelector("#data-status")?.classList.contains("error")).toBe(true);
  });

  it("rejects non-state responses before render", async () => {
    vi.resetModules();
    document.open();
    document.write(popupMarkup);
    document.close();

    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "GET_STATE") return createInitialState();
      if (message.type === "GET_RUNTIME_STATUS") return { refreshInProgress: false };
      return { error: "boom" };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    vi.stubGlobal("confirm", () => true);

    await import("../src/popup");
    await vi.waitFor(() => {
      expect(document.querySelector("#providers")?.children).toHaveLength(3);
    });

    document.querySelector<HTMLButtonElement>("#refresh")!.click();
    await vi.waitFor(() => {
      expect(document.querySelector("#data-status")?.textContent).toBe(
        "Slop Pacer returned an unexpected response.",
      );
    });
    expect(document.querySelector("#providers")?.children).toHaveLength(3);
  });

  it("blocks export while a refresh is in progress", async () => {
    vi.resetModules();
    document.open();
    document.write(popupMarkup);
    document.close();

    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "GET_STATE") return createInitialState();
      if (message.type === "GET_RUNTIME_STATUS") return { refreshInProgress: true };
      throw new Error(`Unexpected message: ${message.type}`);
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    await import("../src/popup");
    await vi.waitFor(() => {
      expect(document.querySelector("#providers")?.children).toHaveLength(3);
    });

    document.querySelector<HTMLButtonElement>("#export")!.click();
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLOutputElement>("#data-status")?.textContent).toBe(
        "Refresh in progress — try again shortly.",
      );
    });
    expect(sendMessage).not.toHaveBeenCalledWith({ type: "EXPORT_DATA" });
  });
});
