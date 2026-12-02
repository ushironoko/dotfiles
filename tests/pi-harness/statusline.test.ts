import { afterEach, describe, expect, test } from "bun:test";
import { visibleWidth as piVisibleWidth } from "@earendil-works/pi-tui";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { HarnessConfig } from "../../pi/extensions/pi-harness/config";
import setupStatusline, {
  parseNumstat,
  parseOriginRepository,
} from "../../pi/extensions/pi-harness/features/statusline/index";
import {
  formatModelName,
  type GitStatus,
  remainingContextPercent,
  renderExtensionStatuses,
  renderStatusline,
  STATUSLINE_WIDGET_KEY,
  type StatuslineSnapshot,
  visibleStatuslineWidth,
} from "../../pi/extensions/pi-harness/features/statusline/render";
import { resolvePaths } from "../../pi/extensions/pi-harness/lib/paths";
import type {
  FooterComponentLike,
  ThemeLike,
  TuiLike,
  ToolResultEvent,
} from "../../pi/extensions/pi-harness/lib/pi-like";
import { worktreeIdentityDetails } from "../../pi/extensions/pi-harness/lib/worktree-identity";
import { cleanupTestDirectory, setupTestDirectory } from "../test-helpers";
import { createFakePi } from "./fake-pi";

const tempDirectories: string[] = [];
const identityTheme: ThemeLike = { fg: (_color, text) => text };
const ansiTheme: ThemeLike = {
  fg: (color, text) => {
    const code = {
      accent: 36,
      success: 32,
      error: 31,
      warning: 33,
      muted: 90,
      dim: 90,
    }[color];
    return `\u001B[${code}m${text}\u001B[0m`;
  },
};

const tempDirectory = async (prefix: string): Promise<string> => {
  const directory = await setupTestDirectory(prefix);
  tempDirectories.push(directory);
  return directory;
};

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map(cleanupTestDirectory));
});

const makeConfig = (
  home: string,
  trustedRoots: string[] = [],
): HarnessConfig => ({
  isChild: false,
  features: {
    "hook-bridge": true,
    subagent: true,
    workflow: true,
    "bit-task": true,
    statusline: true,
    "provider-log": false,
    "asuku-notify": true,
    "ask-user-question": true,
  },
  trust: { trustedRoots },
  paths: resolvePaths(home),
});

const sampleCache = (label = "TS") => ({
  project_root: "/repo",
  language: "ts",
  label,
  updated_at: 123,
  checks: {
    lint: { status: "ok" },
    typecheck: { status: "running" },
    test: { status: "fail" },
  },
});

const gitStatus = (overrides: Partial<GitStatus> = {}): GitStatus => ({
  isRepository: true,
  repository: "ushironoko/dotfiles",
  additions: 0,
  deletions: 0,
  ...overrides,
});

const snapshot = (
  overrides: Partial<StatuslineSnapshot> = {},
): StatuslineSnapshot => ({
  directory: "dotfiles",
  git: gitStatus(),
  ...overrides,
});

/** Seed a cache file exactly where the bash runner writes it. */
const seedCache = async (
  cacheDir: string,
  projectRoot: string,
  payload: unknown,
): Promise<void> => {
  const hash = createHash("sha1").update(projectRoot).digest("hex");
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(join(cacheDir, `${hash}.json`), JSON.stringify(payload));
};

const markAsProject = async (root: string): Promise<void> => {
  await fs.writeFile(join(root, "package.json"), "{}");
  await fs.writeFile(join(root, "tsconfig.json"), "{}");
};

const runGit = async (cwd: string, args: string[]): Promise<void> => {
  const process = Bun.spawn(["git", "-c", "commit.gpgSign=false", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stderr] = await Promise.all([
    process.exited,
    new Response(process.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
};

const gitText = async (cwd: string, args: string[]): Promise<string> => {
  const process = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
  return stdout.trim();
};

const createdWorktreeDetails = async (path: string) => {
  const [rootStats, dotGitStats, gitDir] = await Promise.all([
    fs.lstat(path, { bigint: true }),
    fs.lstat(join(path, ".git"), { bigint: true }),
    gitText(path, ["rev-parse", "--absolute-git-dir"]),
  ]);
  return worktreeIdentityDetails({
    version: 1,
    path,
    root: {
      dev: rootStats.dev.toString(10),
      ino: rootStats.ino.toString(10),
    },
    dotGit: {
      dev: dotGitStats.dev.toString(10),
      ino: dotGitStats.ino.toString(10),
    },
    gitDir: await fs.realpath(gitDir),
  });
};

describe("Claude-compatible statusline rendering", () => {
  test("renders every Claude field in the same order", () => {
    const lines = renderStatusline(
      snapshot({
        git: gitStatus({ additions: 12, deletions: 3 }),
      }),
      {
        branch: "feat/pi",
        modelName: "Opus 4.8",
        remainingContext: 42,
      },
      200,
      identityTheme,
    );

    expect(lines).toEqual([
      "ushironoko/dotfiles | dotfiles | feat/pi | +12 -3 | Opus 4.8 | 42%",
    ]);
  });

  test("renders extension statuses safely in stable key order", () => {
    const line = renderExtensionStatuses(
      new Map([
        ["z-last", "\u001b[31m赤い状態\u001b[0m"],
        ["a-first", "  first\r\nstatus\tready\vnow\u2028safe  "],
        ["m-empty", "\n\t"],
      ]),
      200,
    );

    expect(line).toBe(
      "first status ready now safe \u001b[31m赤い状態\u001b[0m",
    );
    expect(renderExtensionStatuses(new Map(), 80)).toBeUndefined();
    expect(
      renderExtensionStatuses(new Map([["busy", "answering"]]), 0),
    ).toBeUndefined();
    expect(
      renderExtensionStatuses(new Map([["empty", "\r\n\t"]]), 80),
    ).toBeUndefined();
    expect(
      renderExtensionStatuses(
        new Map([["styled-empty", "\u001b[31m \t\r\u001b[0m"]]),
        80,
      ),
    ).toBeUndefined();

    const sanitized = renderExtensionStatuses(
      new Map([
        [
          "unsafe",
          "safe\u001b[2Jspoof\u001b]0;bad\u0007end\u0008done\u001b[31\u0007mring",
        ],
      ]),
      200,
    );
    expect(sanitized).toBe("safe spoof end done ring");
    expect(
      renderExtensionStatuses(
        new Map([
          ["a-styled", "\u001b[31mbusy"],
          ["b-plain", "ready"],
        ]),
        80,
      ),
    ).toBe("\u001b[31mbusy\u001b[0m ready");
    expect(
      renderExtensionStatuses(
        new Map([
          ["a-extended-color", "\u001b[38;5;0mblack"],
          ["b-plain", "ready"],
        ]),
        80,
      ),
    ).toBe("\u001b[38;5;0mblack\u001b[0m ready");

    const truncated = renderExtensionStatuses(
      new Map([["colored", "\u001b[31m回答生成中です回答生成中です\u001b[0m"]]),
      7,
    );
    expect(truncated).toContain("\u001b[31m");
    expect(truncated).not.toMatch(/[\r\n\t]/);
    expect(piVisibleWidth(truncated ?? "")).toBeLessThanOrEqual(7);
  });

  test("uses theme colors for metadata, diffs, model, and context", () => {
    const [line = ""] = renderStatusline(
      snapshot({
        git: gitStatus({ additions: 2, deletions: 1 }),
      }),
      { branch: "main", modelName: "Sonnet", remainingContext: 9 },
      200,
      ansiTheme,
    );

    expect(line).toContain(
      "\u001B[90mushironoko/dotfiles | dotfiles | main | \u001B[0m",
    );
    expect(line).toContain("\u001B[32m+2\u001B[0m");
    expect(line).toContain("\u001B[31m-1\u001B[0m");
    expect(line).toContain("\u001B[36mSonnet\u001B[0m");
    expect(line).toContain("\u001B[31m9%\u001B[0m");
  });

  test("omits detached HEAD like git branch --show-current", () => {
    expect(
      renderStatusline(snapshot(), { branch: "detached" }, 100, identityTheme),
    ).toEqual(["ushironoko/dotfiles | dotfiles"]);
  });

  test("sanitizes controls and truncates CJK fields to the component width", () => {
    const [line = ""] = renderStatusline(
      snapshot({
        directory: "日本語-project\nspoofed",
        git: {
          isRepository: false,
          additions: 0,
          deletions: 0,
        },
      }),
      {},
      8,
      identityTheme,
    );

    expect(line).not.toContain("\n");
    expect(line.endsWith("…")).toBe(true);
    expect(visibleStatuslineWidth(line)).toBeLessThanOrEqual(8);
  });

  test("matches pi-tui width for emoji and East Asian wide graphemes", () => {
    for (const directory of ["☕abcde", "\uA960abcde", "\u{17000}abcde"]) {
      const [line = ""] = renderStatusline(
        snapshot({
          directory,
          git: {
            isRepository: false,
            additions: 0,
            deletions: 0,
          },
        }),
        {},
        5,
        identityTheme,
      );

      expect(piVisibleWidth(line)).toBeLessThanOrEqual(5);
    }
  });

  test("matches pi-tui for text emoji and multi-code-point graphemes", () => {
    for (const grapheme of ["❤", "❤️", "가"]) {
      expect(visibleStatuslineWidth(grapheme)).toBe(piVisibleWidth(grapheme));
    }

    const [line = ""] = renderStatusline(
      snapshot({
        directory: "가a",
        git: { isRepository: false, additions: 0, deletions: 0 },
      }),
      {},
      3,
      identityTheme,
    );
    expect(line).toBe("가a");
  });

  test("normalizes model names and reports full-window remaining context", () => {
    expect(
      formatModelName({ id: "claude-opus", name: "Opus 4.8 (1M context)" }),
    ).toBe("Opus 4.8");
    expect(remainingContextPercent({ percent: 70.4 })).toBe(30);
    expect(remainingContextPercent({ percent: 70.5 })).toBe(30);
    expect(remainingContextPercent({ percent: 71.5 })).toBe(28);
    expect(remainingContextPercent({ percent: 110 })).toBe(0);
    expect(remainingContextPercent({ percent: null })).toBeUndefined();
  });

  test("parses remote and numstat inputs defensively", () => {
    expect(parseOriginRepository("git@github.com:org/repo.git\n")).toBe(
      "org/repo",
    );
    expect(parseOriginRepository("https://github.com/org/repo.git")).toBe(
      "org/repo",
    );
    expect(parseNumstat("3\t2\ta.ts\n-\t-\timage.png\n4\t0\tb.ts\n")).toEqual({
      additions: 7,
      deletions: 2,
    });
  });
});

describe("pi-harness statusline lifecycle", () => {
  test("inherits trust only while a registered linked worktree stays intact", async () => {
    const home = await tempDirectory("pi-statusline-worktree-trust");
    const project = join(home, "repo");
    const worktree = join(home, "topic-worktree");
    const replacement = join(home, "replacement");
    await fs.mkdir(project, { recursive: true });
    await markAsProject(project);
    await runGit(project, ["init", "-b", "main"]);
    await runGit(project, ["config", "user.email", "test@example.com"]);
    await runGit(project, ["config", "user.name", "Status Test"]);
    await runGit(project, ["add", "."]);
    await runGit(project, ["commit", "-m", "initial"]);
    await runGit(project, ["worktree", "add", "-b", "topic", worktree]);
    const canonicalProject = await fs.realpath(project);
    const canonicalWorktree = await fs.realpath(worktree);

    const gitReads: string[] = [];
    const pi = createFakePi({ cwd: canonicalProject, gitBranch: "main" });
    const config = makeConfig(home, [canonicalProject]);
    setupStatusline(pi, config, {
      getGitStatus: async (cwd) => {
        gitReads.push(cwd);
        return gitStatus({ repository: undefined });
      },
      getBranch: async (cwd) => (cwd === canonicalWorktree ? "topic" : "main"),
    });

    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    const details = await createdWorktreeDetails(canonicalWorktree);
    await pi.emitToolResult({
      type: "tool_result",
      toolName: "worktree_create",
      input: { name: "topic" },
      content: [{ type: "text", text: canonicalWorktree }],
      details,
      isError: false,
    });
    await pi.emitAgentSettled();
    expect(gitReads).toEqual([
      canonicalProject,
      canonicalWorktree,
      canonicalWorktree,
    ]);

    config.trust.trustedRoots = [];
    await pi.emitAgentSettled();
    expect(gitReads).toEqual([
      canonicalProject,
      canonicalWorktree,
      canonicalWorktree,
    ]);
    config.trust.trustedRoots = [canonicalProject];

    // Git still has stale registration metadata, but neither a plain
    // replacement nor a retargeted symlink may inherit trust.
    await fs.rm(worktree, { recursive: true, force: true });
    await fs.mkdir(worktree);
    await pi.emitAgentSettled();
    await fs.rm(worktree, { recursive: true, force: true });
    await fs.mkdir(replacement);
    await fs.symlink(replacement, worktree, "dir");
    await pi.emitAgentSettled();

    expect(gitReads).toEqual([
      canonicalProject,
      canonicalWorktree,
      canonicalWorktree,
    ]);
  });

  test("rejects a copied foreign linked-worktree identity", async () => {
    const home = await tempDirectory("pi-statusline-worktree-foreign");
    const project = join(home, "repo");
    const worktreeA = join(home, "worktree-a");
    const worktreeB = join(home, "worktree-b");
    await fs.mkdir(project, { recursive: true });
    await markAsProject(project);
    await runGit(project, ["init", "-b", "main"]);
    await runGit(project, ["config", "user.email", "test@example.com"]);
    await runGit(project, ["config", "user.name", "Status Test"]);
    await runGit(project, ["add", "."]);
    await runGit(project, ["commit", "-m", "initial"]);
    await runGit(project, ["worktree", "add", "-b", "topic-a", worktreeA]);
    await runGit(project, ["worktree", "add", "-b", "topic-b", worktreeB]);
    const canonicalProject = await fs.realpath(project);
    const canonicalWorktreeA = await fs.realpath(worktreeA);
    const canonicalWorktreeB = await fs.realpath(worktreeB);

    const gitReads: string[] = [];
    const pi = createFakePi({ cwd: canonicalProject, gitBranch: "main" });
    setupStatusline(pi, makeConfig(home, [canonicalProject]), {
      getGitStatus: async (cwd) => {
        gitReads.push(cwd);
        return gitStatus({ repository: undefined });
      },
      getBranch: async (cwd) =>
        cwd === canonicalWorktreeA ? "topic-a" : "main",
    });

    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    await pi.emitToolResult({
      type: "tool_result",
      toolName: "worktree_create",
      input: { name: "topic-a" },
      content: [{ type: "text", text: canonicalWorktreeA }],
      details: await createdWorktreeDetails(canonicalWorktreeA),
      isError: false,
    });
    await pi.emitAgentSettled();

    const foreignGitDir = await gitText(canonicalWorktreeB, [
      "rev-parse",
      "--absolute-git-dir",
    ]);
    await fs.rm(worktreeA, { recursive: true, force: true });
    await fs.mkdir(worktreeA);
    await fs.copyFile(
      join(canonicalWorktreeB, ".git"),
      join(canonicalWorktreeA, ".git"),
    );

    const [sourceCommon, replacedCommon, replacedTop, replacedGitDir, list] =
      await Promise.all([
        gitText(canonicalProject, [
          "rev-parse",
          "--path-format=absolute",
          "--git-common-dir",
        ]),
        gitText(canonicalWorktreeA, [
          "rev-parse",
          "--path-format=absolute",
          "--git-common-dir",
        ]),
        gitText(canonicalWorktreeA, [
          "rev-parse",
          "--path-format=absolute",
          "--show-toplevel",
        ]),
        gitText(canonicalWorktreeA, ["rev-parse", "--absolute-git-dir"]),
        gitText(canonicalProject, ["worktree", "list", "--porcelain"]),
      ]);
    expect(await fs.realpath(replacedCommon)).toBe(
      await fs.realpath(sourceCommon),
    );
    expect(await fs.realpath(replacedTop)).toBe(canonicalWorktreeA);
    expect(await fs.realpath(replacedGitDir)).toBe(foreignGitDir);
    expect(list).toContain(`worktree ${canonicalWorktreeA}`);
    expect(list).toContain(`worktree ${canonicalWorktreeB}`);

    await pi.emitAgentSettled();
    expect(gitReads).toEqual([
      canonicalProject,
      canonicalWorktreeA,
      canonicalWorktreeA,
    ]);
  });

  test("rejects a foreign admin backlink with unchanged filesystem and Git identity", async () => {
    const home = await tempDirectory("pi-statusline-worktree-backlink");
    const project = join(home, "repo");
    const worktreeA = join(home, "worktree-a");
    const worktreeB = join(home, "worktree-b");
    await fs.mkdir(project, { recursive: true });
    await markAsProject(project);
    await runGit(project, ["init", "-b", "main"]);
    await runGit(project, ["config", "user.email", "test@example.com"]);
    await runGit(project, ["config", "user.name", "Status Test"]);
    await runGit(project, ["add", "."]);
    await runGit(project, ["commit", "-m", "initial"]);
    await runGit(project, ["worktree", "add", "-b", "topic-a", worktreeA]);
    await runGit(project, ["worktree", "add", "-b", "topic-b", worktreeB]);
    const canonicalProject = await fs.realpath(project);
    const canonicalWorktreeA = await fs.realpath(worktreeA);
    const canonicalWorktreeB = await fs.realpath(worktreeB);
    const details = await createdWorktreeDetails(canonicalWorktreeA);
    const gitDirA = await fs.realpath(details.worktreeIdentity.gitDir);
    const gitDirB = await gitText(canonicalWorktreeB, [
      "rev-parse",
      "--absolute-git-dir",
    ]);
    const dotGitA = join(canonicalWorktreeA, ".git");
    const dotGitB = join(canonicalWorktreeB, ".git");
    const [rootBefore, dotGitBefore, pointerBefore, backlinkA, backlinkB] =
      await Promise.all([
        fs.lstat(canonicalWorktreeA, { bigint: true }),
        fs.lstat(dotGitA, { bigint: true }),
        fs.readFile(dotGitA),
        fs.readFile(join(gitDirA, "gitdir"), "utf8"),
        fs.readFile(join(gitDirB, "gitdir"), "utf8"),
      ]);
    expect(await fs.realpath(backlinkA.trim())).toBe(dotGitA);
    expect(await fs.realpath(backlinkB.trim())).toBe(dotGitB);

    const gitReads: string[] = [];
    const pi = createFakePi({ cwd: canonicalProject, gitBranch: "main" });
    setupStatusline(pi, makeConfig(home, [canonicalProject]), {
      getGitStatus: async (cwd) => {
        gitReads.push(cwd);
        return gitStatus({ repository: undefined });
      },
      getBranch: async (cwd) =>
        cwd === canonicalWorktreeA ? "topic-a" : "main",
    });

    try {
      await pi.emitSessionStart({ type: "session_start", reason: "startup" });
      await pi.emitToolResult({
        type: "tool_result",
        toolName: "worktree_create",
        input: { name: "topic-a" },
        content: [{ type: "text", text: canonicalWorktreeA }],
        details,
        isError: false,
      });
      await pi.emitAgentSettled();
      expect(gitReads).toEqual([
        canonicalProject,
        canonicalWorktreeA,
        canonicalWorktreeA,
      ]);

      await fs.writeFile(join(gitDirA, "gitdir"), backlinkB);
      await fs.writeFile(join(gitDirB, "gitdir"), backlinkA);
      const [rootAfter, dotGitAfter, pointerAfter] = await Promise.all([
        fs.lstat(canonicalWorktreeA, { bigint: true }),
        fs.lstat(dotGitA, { bigint: true }),
        fs.readFile(dotGitA),
      ]);
      expect(await fs.realpath(canonicalWorktreeA)).toBe(canonicalWorktreeA);
      expect(rootAfter.isDirectory()).toBe(true);
      expect(dotGitAfter.isFile()).toBe(true);
      expect([rootAfter.dev, rootAfter.ino]).toEqual([
        rootBefore.dev,
        rootBefore.ino,
      ]);
      expect([dotGitAfter.dev, dotGitAfter.ino]).toEqual([
        dotGitBefore.dev,
        dotGitBefore.ino,
      ]);
      expect(pointerAfter).toEqual(pointerBefore);

      const [sourceCommon, worktreeCommon, worktreeTop, detectedGitDir, list] =
        await Promise.all([
          gitText(canonicalProject, [
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ]),
          gitText(canonicalWorktreeA, [
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ]),
          gitText(canonicalWorktreeA, [
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
          ]),
          gitText(canonicalWorktreeA, ["rev-parse", "--absolute-git-dir"]),
          gitText(canonicalProject, ["worktree", "list", "--porcelain"]),
        ]);
      expect(await fs.realpath(sourceCommon)).toBe(
        join(canonicalProject, ".git"),
      );
      expect(await fs.realpath(worktreeCommon)).toBe(
        join(canonicalProject, ".git"),
      );
      expect(await fs.realpath(worktreeTop)).toBe(canonicalWorktreeA);
      expect(await fs.realpath(detectedGitDir)).toBe(gitDirA);
      expect(dirname(gitDirA)).toBe(
        join(canonicalProject, ".git", "worktrees"),
      );
      expect(list.split("\n")).toContain(`worktree ${canonicalWorktreeA}`);
      expect(list.split("\n")).toContain(`worktree ${canonicalWorktreeB}`);
      const backlinkFile = join(gitDirA, "gitdir");
      const backlinkStats = await fs.lstat(backlinkFile);
      expect(backlinkStats.isFile()).toBe(true);
      expect(backlinkStats.size).toBeLessThanOrEqual(4_096);
      expect(await fs.readFile(backlinkFile, "utf8")).toBe(backlinkB);
      expect(await fs.realpath(backlinkB.trim())).toBe(dotGitB);
      expect(await fs.realpath(backlinkB.trim())).not.toBe(
        await fs.realpath(dotGitA),
      );

      await pi.emitAgentSettled();
      expect(gitReads).toEqual([
        canonicalProject,
        canonicalWorktreeA,
        canonicalWorktreeA,
      ]);
    } finally {
      await pi.emitSessionShutdown();
    }
  });

  test("rejects recreation at the same path with the original .git contents", async () => {
    const home = await tempDirectory("pi-statusline-worktree-recreated");
    const project = join(home, "repo");
    const worktree = join(home, "topic-worktree");
    await fs.mkdir(project, { recursive: true });
    await markAsProject(project);
    await runGit(project, ["init", "-b", "main"]);
    await runGit(project, ["config", "user.email", "test@example.com"]);
    await runGit(project, ["config", "user.name", "Status Test"]);
    await runGit(project, ["add", "."]);
    await runGit(project, ["commit", "-m", "initial"]);
    await runGit(project, ["worktree", "add", "-b", "topic", worktree]);
    const canonicalProject = await fs.realpath(project);
    const canonicalWorktree = await fs.realpath(worktree);
    const originalDotGit = await fs.readFile(join(worktree, ".git"));
    const originalGitDir = await gitText(canonicalWorktree, [
      "rev-parse",
      "--absolute-git-dir",
    ]);

    const gitReads: string[] = [];
    const pi = createFakePi({ cwd: canonicalProject, gitBranch: "main" });
    setupStatusline(pi, makeConfig(home, [canonicalProject]), {
      getGitStatus: async (cwd) => {
        gitReads.push(cwd);
        return gitStatus({ repository: undefined });
      },
      getBranch: async (cwd) => (cwd === canonicalWorktree ? "topic" : "main"),
    });

    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    await pi.emitToolResult({
      type: "tool_result",
      toolName: "worktree_create",
      input: { name: "topic" },
      content: [{ type: "text", text: canonicalWorktree }],
      details: await createdWorktreeDetails(canonicalWorktree),
      isError: false,
    });
    await pi.emitAgentSettled();

    await fs.rm(worktree, { recursive: true, force: true });
    await fs.mkdir(worktree);
    await markAsProject(worktree);
    await fs.writeFile(join(worktree, ".git"), originalDotGit);

    // Restoring the original .git contents satisfies every live Git/backlink
    // check. The creation-time root and .git inodes are what distinguish this
    // attacker-controlled replacement from the worktree produced by the tool.
    const [replacementTop, replacementGitDir, list, backlink] =
      await Promise.all([
        gitText(canonicalWorktree, [
          "rev-parse",
          "--path-format=absolute",
          "--show-toplevel",
        ]),
        gitText(canonicalWorktree, ["rev-parse", "--absolute-git-dir"]),
        gitText(canonicalProject, ["worktree", "list", "--porcelain"]),
        fs.readFile(join(originalGitDir, "gitdir"), "utf8"),
      ]);
    expect(await fs.realpath(replacementTop)).toBe(canonicalWorktree);
    expect(await fs.realpath(replacementGitDir)).toBe(originalGitDir);
    expect(list).toContain(`worktree ${canonicalWorktree}`);
    expect(await fs.realpath(backlink.trim())).toBe(
      join(canonicalWorktree, ".git"),
    );

    await pi.emitAgentSettled();
    expect(gitReads).toEqual([
      canonicalProject,
      canonicalWorktree,
      canonicalWorktree,
    ]);
  });

  test("rechecks identity after concurrent Git and backlink validation", async () => {
    const home = await tempDirectory("pi-statusline-worktree-validation-race");
    const project = join(home, "repo");
    const worktree = join(home, "topic-worktree");
    await fs.mkdir(project, { recursive: true });
    await markAsProject(project);
    await runGit(project, ["init", "-b", "main"]);
    await runGit(project, ["config", "user.email", "test@example.com"]);
    await runGit(project, ["config", "user.name", "Status Test"]);
    await runGit(project, ["add", "."]);
    await runGit(project, ["commit", "-m", "initial"]);
    await runGit(project, ["worktree", "add", "-b", "topic", worktree]);
    const canonicalProject = await fs.realpath(project);
    const canonicalWorktree = await fs.realpath(worktree);
    const originalDotGit = await fs.readFile(join(worktree, ".git"));
    const details = await createdWorktreeDetails(canonicalWorktree);

    let raceEnabled = false;
    let arrivals = 0;
    let releaseBarrier: (() => void) | undefined;
    const barrier = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const readGit = async (
      cwd: string,
      args: string[],
    ): Promise<string | undefined> => {
      if (raceEnabled) {
        arrivals += 1;
        if (arrivals === 5) {
          await fs.rm(worktree, { recursive: true, force: true });
          await fs.mkdir(worktree);
          await markAsProject(worktree);
          await fs.writeFile(join(worktree, ".git"), originalDotGit);
          releaseBarrier?.();
        }
        await barrier;
      }
      try {
        return await gitText(cwd, args);
      } catch {
        return undefined;
      }
    };

    const gitReads: string[] = [];
    const pi = createFakePi({ cwd: canonicalProject, gitBranch: "main" });
    setupStatusline(pi, makeConfig(home, [canonicalProject]), {
      gitOutput: readGit,
      getGitStatus: async (cwd) => {
        gitReads.push(cwd);
        return gitStatus({ repository: undefined });
      },
      getBranch: async (cwd) => (cwd === canonicalWorktree ? "topic" : "main"),
    });

    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    await pi.emitToolResult({
      type: "tool_result",
      toolName: "worktree_create",
      input: { name: "topic" },
      content: [{ type: "text", text: canonicalWorktree }],
      details,
      isError: false,
    });
    await pi.emitAgentSettled();

    raceEnabled = true;
    await pi.emitAgentSettled();
    expect(arrivals).toBe(5);
    expect(gitReads).toEqual([
      canonicalProject,
      canonicalWorktree,
      canonicalWorktree,
    ]);
  });

  test("accepts a valid relative admin gitdir backlink", async () => {
    const home = await tempDirectory("pi-statusline-worktree-relative");
    const project = join(home, "repo");
    const worktree = join(home, "topic-worktree");
    await fs.mkdir(project, { recursive: true });
    await markAsProject(project);
    await runGit(project, ["init", "-b", "main"]);
    await runGit(project, ["config", "user.email", "test@example.com"]);
    await runGit(project, ["config", "user.name", "Status Test"]);
    await runGit(project, ["add", "."]);
    await runGit(project, ["commit", "-m", "initial"]);
    await runGit(project, ["worktree", "add", "-b", "topic", worktree]);
    const canonicalProject = await fs.realpath(project);
    const canonicalWorktree = await fs.realpath(worktree);
    const gitDir = await gitText(canonicalWorktree, [
      "rev-parse",
      "--absolute-git-dir",
    ]);
    const backlinkFile = join(gitDir, "gitdir");
    const relativeBacklink = relative(gitDir, join(canonicalWorktree, ".git"));
    expect(isAbsolute(relativeBacklink)).toBe(false);
    await fs.writeFile(backlinkFile, `${relativeBacklink}\n`);
    const backlinkContents = await fs.readFile(backlinkFile, "utf8");
    expect(backlinkContents.trim()).toBe(relativeBacklink);

    const gitReads: string[] = [];
    const pi = createFakePi({ cwd: canonicalProject, gitBranch: "main" });
    setupStatusline(pi, makeConfig(home, [canonicalProject]), {
      getGitStatus: async (cwd) => {
        gitReads.push(cwd);
        return gitStatus({ repository: undefined });
      },
      getBranch: async (cwd) => (cwd === canonicalWorktree ? "topic" : "main"),
    });

    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    const details = await createdWorktreeDetails(canonicalWorktree);
    await pi.emitToolResult({
      type: "tool_result",
      toolName: "worktree_create",
      input: { name: "topic" },
      content: [{ type: "text", text: canonicalWorktree }],
      details,
      isError: false,
    });
    await pi.emitAgentSettled();
    expect(gitReads).toEqual([
      canonicalProject,
      canonicalWorktree,
      canonicalWorktree,
    ]);
  });

  test("session_start installs a dynamic custom footer", async () => {
    const home = await tempDirectory("pi-statusline-render");
    const project = join(home, "repo");
    await fs.mkdir(project, { recursive: true });
    await markAsProject(project);

    const pi = createFakePi({
      cwd: project,
      gitBranch: "feat/pi",
      model: { id: "claude-opus", name: "Opus 4.8 (1M context)" },
      contextUsage: { percent: 58.2 },
    });
    setupStatusline(pi, makeConfig(home, [project]), {
      getGitStatus: async () =>
        gitStatus({ repository: "acme/repo", additions: 5, deletions: 2 }),
    });

    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    expect(pi.renderFooter(200)).toEqual([
      "acme/repo | repo | feat/pi | +5 -2 | Opus 4.8 | 42%",
    ]);
    expect(pi.widgets.get(STATUSLINE_WIDGET_KEY)).toBeUndefined();
    expect(pi.footerRenderRequests).toBeGreaterThan(0);
  });

  test("reflects live extension status updates without reinstalling", async () => {
    const home = await tempDirectory("pi-statusline-extension-status");
    const project = join(home, "repo");
    await fs.mkdir(project, { recursive: true });

    const pi = createFakePi({ cwd: project, gitBranch: "main" });
    const statuses = new Map<string, string>();
    let footer: FooterComponentLike | undefined;
    let footerInstallations = 0;
    let renderRequests = 0;
    const tui: TuiLike = {
      requestRender() {
        renderRequests += 1;
      },
    };
    const footerData = {
      getGitBranch: () => "main",
      getExtensionStatuses: () => statuses,
      onBranchChange: (_callback: () => void) => () => {},
    };
    pi.ctx.ui.setFooter = (factory) => {
      footerInstallations += 1;
      footer?.dispose?.();
      footer = factory?.(tui, identityTheme, footerData);
    };
    const statusUi = pi.ctx.ui as typeof pi.ctx.ui & {
      setStatus(key: string, value: string | undefined): void;
    };
    statusUi.setStatus = (key, value) => {
      if (value === undefined) statuses.delete(key);
      else statuses.set(key, value);
      tui.requestRender();
    };

    setupStatusline(pi, makeConfig(home, [project]), {
      getGitStatus: async () => gitStatus({ repository: undefined }),
    });
    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    const requestsAfterInstall = renderRequests;

    expect(footer?.render(100)).toEqual(["repo | main"]);
    statusUi.setStatus("pi-harness-btw", "btw: answering");
    expect(footer?.render(100)).toEqual(["repo | main", "btw: answering"]);
    statusUi.setStatus("pi-harness-btw", "btw: retrying");
    expect(footer?.render(100)).toEqual(["repo | main", "btw: retrying"]);
    statusUi.setStatus("other-extension", "other: busy");
    expect(footer?.render(100)).toEqual([
      "repo | main",
      "other: busy btw: retrying",
    ]);
    statusUi.setStatus("other-extension", undefined);
    statusUi.setStatus("pi-harness-btw", undefined);
    expect(footer?.render(100)).toEqual(["repo | main"]);
    expect(footerInstallations).toBe(1);
    expect(renderRequests).toBe(requestsAfterInstall + 5);
  });

  test("branch, model, and context updates are reflected without reinstalling", async () => {
    const home = await tempDirectory("pi-statusline-dynamic");
    const plainDirectory = join(home, "plain");
    await fs.mkdir(plainDirectory, { recursive: true });
    const pi = createFakePi({
      cwd: plainDirectory,
      gitBranch: "main",
      model: { id: "model-a", name: "Model A" },
      contextUsage: { percent: 20 },
    });
    setupStatusline(pi, makeConfig(home, [plainDirectory]), {
      getGitStatus: async () => gitStatus({ repository: undefined }),
    });
    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    const requestsBeforeBranchChange = pi.footerRenderRequests;

    pi.setGitBranch("topic");
    pi.ctx.model = { id: "model-b", name: "Model B" };
    pi.setContextUsage({ percent: 91 });

    expect(pi.footerRenderRequests).toBeGreaterThan(requestsBeforeBranchChange);
    expect(pi.renderFooter(100)).toEqual(["plain | topic | Model B | 9%"]);
  });

  test("follows a created worktree until that active worktree is removed", async () => {
    const home = await tempDirectory("pi-statusline-worktree");
    const project = join(home, "repo");
    const worktree = join(home, "topic-worktree");
    await fs.mkdir(project, { recursive: true });
    await fs.mkdir(worktree, { recursive: true });
    await markAsProject(project);
    await markAsProject(worktree);

    const gitReads: string[] = [];
    let worktreeBranch = "topic";
    let worktreeValid = true;

    const pi = createFakePi({ cwd: project, gitBranch: "main" });
    setupStatusline(pi, makeConfig(home, [project]), {
      getGitStatus: async (cwd) => {
        gitReads.push(cwd);
        return gitStatus({ repository: undefined });
      },
      getBranch: async (cwd) => (cwd === worktree ? worktreeBranch : "main"),
      validateInheritedWorktree: async () => worktreeValid,
    });

    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    await pi.emitToolResult({
      type: "tool_result",
      toolName: "worktree_create",
      input: { name: "topic" },
      content: [{ type: "text", text: worktree }],
      details: worktreeIdentityDetails({
        version: 1,
        path: worktree,
        root: { dev: "1", ino: "1" },
        dotGit: { dev: "1", ino: "2" },
        gitDir: join(worktree, ".git", "worktrees", "topic"),
      }),
      isError: false,
    });
    expect(pi.renderFooter(100)).toEqual(["topic-worktree | topic"]);

    // The built-in footer provider remains tied to the session checkout. Its
    // stale update must not replace the active worktree branch.
    pi.setGitBranch("stale-main");
    worktreeBranch = "topic-next";
    await pi.emitAgentSettled();
    expect(pi.renderFooter(100)).toEqual(["topic-worktree | topic-next"]);

    worktreeValid = false;
    worktreeBranch = "replacement-branch";
    await pi.emitAgentSettled();
    expect(pi.renderFooter(100)).toEqual(["topic-worktree | topic-next"]);
    expect(gitReads).toEqual([project, worktree, worktree]);

    await pi.emitToolResult({
      type: "tool_result",
      toolName: "worktree_remove",
      input: { path: worktree, confirmed: true },
      content: [{ type: "text", text: `Removed worktree: ${worktree}` }],
      isError: false,
    });
    expect(pi.renderFooter(100)).toEqual(["repo | stale-main"]);
    expect(gitReads).toEqual([project, worktree, worktree, project]);
  });

  test("rejects unsuccessful and malformed worktree result identities", async () => {
    const home = await tempDirectory("pi-statusline-worktree-invalid-result");
    const project = join(home, "repo");
    const worktree = join(home, "topic-worktree");
    await fs.mkdir(project);
    await fs.mkdir(worktree);
    let gitReads = 0;
    const pi = createFakePi({ cwd: project, gitBranch: "main" });
    setupStatusline(pi, makeConfig(home, [project]), {
      getGitStatus: async () => {
        gitReads += 1;
        return gitStatus({ repository: undefined });
      },
    });
    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    const base: ToolResultEvent = {
      type: "tool_result",
      toolName: "worktree_create",
      input: { name: "topic" },
      content: [{ type: "text", text: worktree }],
      isError: false,
    };
    const rejected: ToolResultEvent[] = [
      { ...base, isError: true },
      { ...base, toolName: "other_tool" },
      { ...base, content: [] },
      {
        ...base,
        content: [
          { type: "text", text: worktree },
          { type: "text", text: worktree },
        ],
      },
      { ...base, content: [{ type: "text", text: "relative-worktree" }] },
      { ...base, content: [{ type: "text", text: `${worktree}\nextra` }] },
    ];
    for (const event of rejected) {
      await pi.emitToolResult(event);
      expect(pi.renderFooter(100)).toEqual(["repo | main"]);
      expect(gitReads).toBe(1);
    }
  });

  test("missing creation details follow display state without inheriting trust", async () => {
    const home = await tempDirectory("pi-statusline-worktree-capture-fail");
    const project = join(home, "repo");
    const worktree = join(home, "topic-worktree");
    await fs.mkdir(project, { recursive: true });
    await fs.mkdir(worktree, { recursive: true });
    await markAsProject(project);
    await markAsProject(worktree);

    const gitReads: string[] = [];
    let validatorCalls = 0;
    const pi = createFakePi({ cwd: project, gitBranch: "main" });
    setupStatusline(pi, makeConfig(home, [project]), {
      getGitStatus: async (cwd) => {
        gitReads.push(cwd);
        return gitStatus({ repository: undefined });
      },
      getBranch: async () => "main",
      validateInheritedWorktree: async () => {
        validatorCalls += 1;
        return true;
      },
    });

    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    await pi.emitToolResult({
      type: "tool_result",
      toolName: "worktree_create",
      input: { name: "topic" },
      content: [{ type: "text", text: worktree }],
      isError: false,
    });
    await pi.emitAgentSettled();

    expect(pi.renderFooter(100)).toEqual(["topic-worktree | topic"]);
    expect(validatorCalls).toBe(0);
    expect(gitReads).toEqual([project]);
  });

  test("default git collection renders origin and tracked diff totals", async () => {
    const home = await tempDirectory("pi-statusline-git");
    const project = join(home, "repo");
    await fs.mkdir(project, { recursive: true });
    await markAsProject(project);
    await fs.writeFile(join(project, "source.txt"), "one\ntwo\n");
    await runGit(project, ["init", "-b", "main"]);
    await runGit(project, ["config", "user.email", "test@example.com"]);
    await runGit(project, ["config", "user.name", "Status Test"]);
    await runGit(project, ["add", "."]);
    await runGit(project, ["commit", "-m", "initial"]);
    await runGit(project, [
      "remote",
      "add",
      "origin",
      "git@github.com:owner/project.git",
    ]);
    await fs.writeFile(
      join(project, "source.txt"),
      "one changed\ntwo\nthree\n",
    );

    const pi = createFakePi({ cwd: project, gitBranch: "main" });
    setupStatusline(pi, makeConfig(home, [project]));
    await pi.emitSessionStart({ type: "session_start", reason: "startup" });

    expect(pi.renderFooter(200)).toEqual([
      "owner/project | repo | main | +2 -1",
    ]);
    await fs.writeFile(join(project, "source.txt"), "one\ntwo\nthree\n");
    await pi.emitAgentSettled();
    expect(pi.renderFooter(200)).toEqual([
      "owner/project | repo | main | +1 -0",
    ]);
  });

  test("lifecycle ignores stale quality caches and executable runners", async () => {
    const home = await tempDirectory("pi-statusline-retired-checks");
    const project = join(home, "repo");
    const worktree = join(home, "topic-worktree");
    const cacheDir = join(home, "cache");
    const runner = join(
      resolvePaths(home).claudeHooksDir,
      "lib/statusline_checks_run.sh",
    );
    const captureFile = join(dirname(runner), "runner-called.txt");
    await fs.mkdir(project);
    await markAsProject(project);
    await runGit(project, ["init", "-b", "main"]);
    await runGit(project, ["config", "user.email", "test@example.com"]);
    await runGit(project, ["config", "user.name", "Status Test"]);
    await runGit(project, ["add", "."]);
    await runGit(project, ["commit", "-m", "initial"]);
    await runGit(project, ["worktree", "add", "-b", "topic", worktree]);
    const canonicalProject = await fs.realpath(project);
    const canonicalWorktree = await fs.realpath(worktree);
    await fs.mkdir(dirname(runner), { recursive: true });
    await fs.writeFile(
      runner,
      `#!/bin/bash\nprintf "called\\n" >> "\${0%/*}/runner-called.txt"\n`,
      { mode: 0o755 },
    );
    const previousCache = process.env.STATUSLINE_CACHE_DIR;
    process.env.STATUSLINE_CACHE_DIR = cacheDir;
    try {
      const control = Bun.spawn(["bash", runner], {
        stdout: "ignore",
        stderr: "pipe",
      });
      expect(await control.exited).toBe(0);
      expect(await fs.readFile(captureFile, "utf8")).toBe("called\n");
      await fs.rm(captureFile);
      const details = await createdWorktreeDetails(canonicalWorktree);
      for (const label of ["TS", "RS", "MB"]) {
        await seedCache(cacheDir, canonicalProject, sampleCache(label));
        await seedCache(cacheDir, canonicalWorktree, sampleCache(label));
        for (const mode of ["tui", "rpc", "print", "json"] as const) {
          const pi = createFakePi({
            cwd: canonicalProject,
            gitBranch: "main",
            mode,
          });
          setupStatusline(pi, makeConfig(home, [canonicalProject]));
          await pi.emitSessionStart({
            type: "session_start",
            reason: "startup",
          });
          await pi.emitToolResult({
            type: "tool_result",
            toolName: "worktree_create",
            input: { name: "topic" },
            content: [{ type: "text", text: canonicalWorktree }],
            details,
            isError: false,
          });
          await pi.emitAgentSettled();
          if (mode === "tui") {
            expect(pi.renderFooter(200)).toEqual(["topic-worktree | topic"]);
          } else if (mode === "rpc") {
            expect(pi.widgets.get(STATUSLINE_WIDGET_KEY)).toEqual([
              "topic-worktree | topic",
            ]);
          } else {
            expect(pi.renderFooter(200)).toBeUndefined();
            expect(pi.widgets.size).toBe(0);
          }
          await pi.emitToolResult({
            type: "tool_result",
            toolName: "worktree_remove",
            input: { path: canonicalWorktree, confirmed: true },
            content: [
              { type: "text", text: `Removed worktree: ${canonicalWorktree}` },
            ],
            isError: false,
          });
          await pi.emitAgentSettled();
          if (mode === "tui") {
            expect(pi.renderFooter(200)).toEqual(["repo | main"]);
          } else if (mode === "rpc") {
            expect(pi.widgets.get(STATUSLINE_WIDGET_KEY)).toEqual([
              "repo | main",
            ]);
          }
        }
      }
      await Bun.sleep(150);
      expect(await Bun.file(captureFile).exists()).toBe(false);
    } finally {
      if (previousCache === undefined) delete process.env.STATUSLINE_CACHE_DIR;
      else process.env.STATUSLINE_CACHE_DIR = previousCache;
    }
  }, 15_000);

  test("an untrusted root skips Git and branch reads in TUI and RPC", async () => {
    const home = await tempDirectory("pi-statusline-untrusted");
    const project = join(home, "repo");
    await fs.mkdir(project);
    for (const mode of ["tui", "rpc"] as const) {
      let gitReads = 0;
      let branchReads = 0;
      const pi = createFakePi({ cwd: project, gitBranch: "main", mode });
      setupStatusline(pi, makeConfig(home), {
        getGitStatus: async () => {
          gitReads += 1;
          return gitStatus({ repository: undefined });
        },
        getBranch: async () => {
          branchReads += 1;
          return "unsafe-branch";
        },
      });
      await pi.emitSessionStart({ type: "session_start", reason: "startup" });
      await pi.emitAgentSettled();
      expect(gitReads).toBe(0);
      expect(branchReads).toBe(0);
      if (mode === "tui") expect(pi.renderFooter(100)).toEqual(["repo | main"]);
      else expect(pi.widgets.get(STATUSLINE_WIDGET_KEY)).toEqual(["repo"]);
    }
  });

  test("skips git and UI collection in print and JSON modes", async () => {
    const home = await tempDirectory("pi-statusline-headless");
    const project = join(home, "repo");
    const worktree = join(home, "topic-worktree");
    await fs.mkdir(project);
    await markAsProject(project);
    await runGit(project, ["init", "-b", "main"]);
    await runGit(project, ["config", "user.email", "test@example.com"]);
    await runGit(project, ["config", "user.name", "Status Test"]);
    await runGit(project, ["add", "."]);
    await runGit(project, ["commit", "-m", "initial"]);
    await runGit(project, ["worktree", "add", "-b", "topic", worktree]);
    const canonicalProject = await fs.realpath(project);
    const canonicalWorktree = await fs.realpath(worktree);
    const details = await createdWorktreeDetails(canonicalWorktree);

    for (const mode of ["print", "json"] as const) {
      let gitReads = 0;
      let branchReads = 0;
      let validationReads = 0;
      const pi = createFakePi({ cwd: canonicalProject, mode });
      setupStatusline(pi, makeConfig(home, [canonicalProject]), {
        getGitStatus: async () => {
          gitReads += 1;
          return gitStatus();
        },
        getBranch: async () => {
          branchReads += 1;
          return "main";
        },
        gitOutput: async () => {
          validationReads += 1;
          return undefined;
        },
      });

      await pi.emitSessionStart({ type: "session_start", reason: "startup" });
      await pi.emitToolResult({
        type: "tool_result",
        toolName: "worktree_create",
        input: { name: "topic" },
        content: [{ type: "text", text: canonicalWorktree }],
        details,
        isError: false,
      });
      await pi.emitAgentSettled();
      expect(validationReads).toBe(0);
      expect(gitReads).toBe(0);
      expect(branchReads).toBe(0);
      expect(pi.renderFooter(100)).toBeUndefined();
      expect(pi.widgets.size).toBe(0);
    }
  });

  test("uses the widget fallback in RPC mode", async () => {
    const home = await tempDirectory("pi-statusline-fallback");
    const project = join(home, "repo");
    await fs.mkdir(project, { recursive: true });
    await markAsProject(project);
    const pi = createFakePi({ cwd: project, mode: "rpc" });
    setupStatusline(pi, makeConfig(home, [project]), {
      getGitStatus: async () => gitStatus({ repository: undefined }),
      getBranch: async () => "main",
    });

    await pi.emitSessionStart({ type: "session_start", reason: "startup" });
    expect(pi.widgets.get(STATUSLINE_WIDGET_KEY)).toEqual(["repo | main"]);
  });
});
