import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const projectRoot = new URL("..", import.meta.url);
const contentBundle = new URL("../dist/content.js", import.meta.url);

describe("content script bundle", () => {
  it("is a standalone classic script", async () => {
    await execFileAsync("npm", ["run", "build"], {
      cwd: projectRoot,
    });

    const bundle = await readFile(contentBundle, "utf8");
    expect(() => new Script(bundle)).not.toThrow();
  });
});
