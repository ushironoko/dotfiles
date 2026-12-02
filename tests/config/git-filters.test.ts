import { expect, test } from "bun:test";
import { copyFile, mkdir, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cleanupTestDirectory, setupTestDirectory } from "../test-helpers";

const SETUP = resolve(import.meta.dir, "../../scripts/setup-git-filters.sh");

const FILTERS = {
  "codex-scrub": "awk -f codex/scrub-config.awk",
  "claude-scrub": "bun claude/scrub-settings.ts",
  "pi-scrub": "bun pi/scrub-settings.ts",
};

test("sets up required local filters and skips writes when they are already correct", async () => {
  const repo = await setupTestDirectory("git-filter-setup");
  try {
    const run = (...command: string[]) =>
      Bun.spawnSync(command, {
        cwd: repo,
        env: {
          PATH: process.env.PATH,
          HOME: repo,
          TMPDIR: repo,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
        stdout: "pipe",
        stderr: "pipe",
      });
    const checked = (...command: string[]) => {
      const result = run(...command);
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      return result.stdout.toString().trim();
    };
    const localConfig = (...args: string[]) =>
      checked("git", "config", "--local", ...args);
    const script = join(repo, "scripts", "setup-git-filters.sh");
    const lock = join(repo, ".git", "config.lock");
    const required = "filter.pi-scrub.required";

    checked("git", "init", "-q");
    await mkdir(join(repo, "scripts"));
    await copyFile(SETUP, script);
    checked("bash", script);
    for (const [driver, clean] of Object.entries(FILTERS)) {
      expect(localConfig("--get-all", `filter.${driver}.clean`)).toBe(clean);
      expect(localConfig("--get-all", `filter.${driver}.smudge`)).toBe("cat");
      expect(localConfig("--get-all", `filter.${driver}.required`)).toBe(
        "true",
      );
    }

    await writeFile(lock, "");
    checked("bash", script);
    await unlink(lock);

    localConfig(required, "false");
    await writeFile(lock, "");
    const blocked = run("bash", script);
    expect(blocked.exitCode).not.toBe(0);
    expect(blocked.stderr.toString()).toContain("could not lock config file");
    expect(localConfig("--get-all", required)).toBe("false");
    await unlink(lock);

    checked("bash", script);
    expect(localConfig("--get-all", required)).toBe("true");
  } finally {
    await cleanupTestDirectory(repo);
  }
}, 15_000);
