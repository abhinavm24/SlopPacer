import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const manifestUrl = new URL("../public/manifest.json", import.meta.url);
const cursorAuthenticatorMatch = "https://authenticator.cursor.sh/*";

describe("extension manifest", () => {
  it("injects the content script into Cursor's authentication redirect without host access", async () => {
    const manifest = JSON.parse(await readFile(manifestUrl, "utf8")) as {
      content_scripts: Array<{ matches: string[] }>;
      host_permissions: string[];
    };

    expect(manifest.host_permissions).not.toContain(cursorAuthenticatorMatch);
    expect(manifest.content_scripts[0]?.matches).toContain(cursorAuthenticatorMatch);
  });
});
