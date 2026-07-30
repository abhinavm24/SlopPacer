import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const packageUrl = new URL("../package.json", import.meta.url);
const manifestUrl = new URL("../public/manifest.json", import.meta.url);
const makefileUrl = new URL("../Makefile", import.meta.url);
const releaseScriptUrl = new URL("../scripts/release.sh", import.meta.url);
const ciWorkflowUrl = new URL("../.github/workflows/ci.yml", import.meta.url);
const releaseWorkflowUrl = new URL("../.github/workflows/release.yml", import.meta.url);

describe("release configuration", () => {
  it("uses the pinned Bun version and keeps package versions aligned", async () => {
    const packageJson = JSON.parse(await readFile(packageUrl, "utf8")) as {
      engines: Record<string, string>;
      packageManager: string;
      version: string;
    };
    const manifest = JSON.parse(await readFile(manifestUrl, "utf8")) as {
      version: string;
    };

    expect(packageJson.packageManager).toBe("bun@1.3.14");
    expect(packageJson.engines).toEqual({ bun: ">=1.3.14" });
    expect(manifest.version).toBe(packageJson.version);
  });

  it("provides guarded package and release commands", async () => {
    const [makefile, releaseScript] = await Promise.all([
      readFile(makefileUrl, "utf8"),
      readFile(releaseScriptUrl, "utf8"),
    ]);

    expect(makefile).toMatch(/^\.PHONY:.*\bpackage\b.*\brelease\b/m);
    expect(makefile).toContain('ARCHIVE = slop-pacer-v$(shell bun -p');
    expect(makefile).toContain("bun install --frozen-lockfile");
    expect(makefile).toContain("bun run test");
    expect(makefile).toContain("bun run build");
    expect(makefile).toContain('cd dist && zip -qr "../$$archive" .');
    expect(makefile).toContain("./scripts/release.sh");
    expect(makefile).not.toMatch(/\b(?:npm|pnpm)\b/);

    expect(releaseScript).toContain('"main"');
    expect(releaseScript).toContain("git status --porcelain");
    expect(releaseScript).toContain("origin/main");
    expect(releaseScript).toContain("public/manifest.json");
    expect(releaseScript).toContain("git ls-remote");
    expect(releaseScript).toContain("make package");
    expect(releaseScript).toContain('git push origin "$tag"');
  });

  it("runs CI and tagged releases with Bun", async () => {
    const [ciWorkflow, releaseWorkflow] = await Promise.all([
      readFile(ciWorkflowUrl, "utf8"),
      readFile(releaseWorkflowUrl, "utf8"),
    ]);

    for (const workflow of [ciWorkflow, releaseWorkflow]) {
      expect(workflow).toContain("oven-sh/setup-bun@v2");
      expect(workflow).toContain("bun-version: 1.3.14");
      expect(workflow).not.toContain("pnpm");
    }
    expect(releaseWorkflow).toContain("make package");
    expect(releaseWorkflow).toContain('expected_tag="v$(bun -p');
    expect(releaseWorkflow).toContain('test "$GITHUB_REF_NAME" = "$expected_tag"');
    expect(releaseWorkflow).toContain('git fetch origin main');
    expect(releaseWorkflow).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
    expect(releaseWorkflow).toContain('tags:\n      - "v*"');
    expect(releaseWorkflow).toContain("uses: softprops/action-gh-release@v2");
    expect(releaseWorkflow).toContain("files: slop-pacer-${{ github.ref_name }}.zip");
  });
});
