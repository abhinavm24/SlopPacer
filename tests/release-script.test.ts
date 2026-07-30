import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const releaseScriptUrl = new URL("../scripts/release.sh", import.meta.url);
const temporaryDirectories: string[] = [];
const gitIdentity = {
  GIT_AUTHOR_EMAIL: "release-test@example.com",
  GIT_AUTHOR_NAME: "Release Test",
  GIT_COMMITTER_EMAIL: "release-test@example.com",
  GIT_COMMITTER_NAME: "Release Test",
};

type ReleaseFixture = {
  binDirectory: string;
  makeLog: string;
  workDirectory: string;
};

async function run(command: string, args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync(command, args, {
    cwd,
    env: { ...process.env, ...gitIdentity },
  });
  return stdout;
}

async function writeExecutable(path: string, contents: string): Promise<void> {
  await writeFile(path, contents);
  await chmod(path, 0o755);
}

async function createFixture(): Promise<ReleaseFixture> {
  const root = await mkdtemp(join(tmpdir(), "slop-pacer-release-"));
  temporaryDirectories.push(root);

  const binDirectory = join(root, "bin");
  const remoteDirectory = join(root, "remote.git");
  const workDirectory = join(root, "work");
  const makeLog = join(root, "make.log");

  await mkdir(binDirectory);
  await mkdir(workDirectory);
  await run("git", ["init", "--bare", remoteDirectory], root);
  await run("git", ["init", "-b", "main"], workDirectory);
  await mkdir(join(workDirectory, "public"));
  await mkdir(join(workDirectory, "scripts"));
  await writeFile(join(workDirectory, "package.json"), '{"version":"0.1.0"}\n');
  await writeFile(join(workDirectory, "public/manifest.json"), '{"version":"0.1.0"}\n');
  await copyFile(releaseScriptUrl, join(workDirectory, "scripts/release.sh"));
  await chmod(join(workDirectory, "scripts/release.sh"), 0o755);
  await writeExecutable(
    join(binDirectory, "make"),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$MAKE_LOG"\nexit "${MAKE_EXIT:-0}"\n',
  );
  await run("git", ["add", "."], workDirectory);
  await run("git", ["commit", "-m", "Initial release"], workDirectory);
  await run("git", ["remote", "add", "origin", remoteDirectory], workDirectory);
  await run("git", ["push", "--set-upstream", "origin", "main"], workDirectory);

  return { binDirectory, makeLog, workDirectory };
}

async function executeRelease(
  fixture: ReleaseFixture,
  environment: Record<string, string> = {},
): Promise<{ code: number; stderr: string }> {
  try {
    await execFileAsync(join(fixture.workDirectory, "scripts/release.sh"), {
      cwd: fixture.workDirectory,
      env: {
        ...process.env,
        ...gitIdentity,
        ...environment,
        MAKE_LOG: fixture.makeLog,
        PATH: `${fixture.binDirectory}:${process.env.PATH ?? ""}`,
      },
    });
    return { code: 0, stderr: "" };
  } catch (error) {
    const executionError = error as { code?: number; stderr?: string };
    return {
      code: executionError.code ?? 1,
      stderr: executionError.stderr ?? "",
    };
  }
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

describe("release script", () => {
  it("publishes an annotated version tag only after packaging succeeds", async () => {
    const fixture = await createFixture();

    const result = await executeRelease(fixture);

    expect(result.code).toBe(0);
    expect(await readFile(fixture.makeLog, "utf8")).toBe("package\n");
    expect(await run("git", ["tag", "--list"], fixture.workDirectory)).toBe("v0.1.0\n");
    expect(await run("git", ["ls-remote", "--tags", "origin", "refs/tags/v0.1.0"], fixture.workDirectory))
      .toContain("refs/tags/v0.1.0");
  });

  it("does not create a tag when packaging fails", async () => {
    const fixture = await createFixture();

    const result = await executeRelease(fixture, { MAKE_EXIT: "1" });

    expect(result.code).not.toBe(0);
    expect(await readFile(fixture.makeLog, "utf8")).toBe("package\n");
    expect(await run("git", ["tag", "--list"], fixture.workDirectory)).toBe("");
  });

  it("fails closed when the remote tag check cannot complete", async () => {
    const fixture = await createFixture();
    const realGit = await run("which", ["git"], fixture.workDirectory);
    await writeExecutable(
      join(fixture.binDirectory, "git"),
      `#!/usr/bin/env bash\nif [[ "$1" == "ls-remote" ]]; then exit 128; fi\nexec "${realGit.trim()}" "$@"\n`,
    );

    const result = await executeRelease(fixture);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("could not verify whether tag v0.1.0 exists on origin");
    expect(await run("git", ["tag", "--list"], fixture.workDirectory)).toBe("");
  });
});
