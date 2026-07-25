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

describe("popup settings validation", () => {
  it("rejects non-numeric budget input before sending settings", async () => {
    vi.resetModules();
    document.open();
    document.write(popupMarkup);
    document.close();

    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "GET_STATE") return createInitialState();
      if (message.type === "GET_RUNTIME_STATUS") return { refreshInProgress: false };
      throw new Error(`Unexpected message: ${message.type}`);
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    await import("../src/popup");
    await vi.waitFor(() => {
      expect(document.querySelector("#providers")?.children).toHaveLength(3);
    });

    const claudeInput = document.querySelector<HTMLInputElement>('input[name="claude"]')!;
    const budgetForm = document.querySelector<HTMLFormElement>("#budget-form")!;
    claudeInput.removeAttribute("min");
    claudeInput.value = "-5";
    budgetForm.noValidate = true;
    budgetForm.requestSubmit();

    await vi.waitFor(() => {
      expect(document.querySelector<HTMLOutputElement>("#save-status")?.textContent).toBe(
        "Claude budget must be a non-negative number.",
      );
    });
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "SAVE_SETTINGS" }));
  });
});
