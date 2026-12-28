import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  copyFile,
  mkdir,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { BashOperations } from "@earendil-works/pi-coding-agent";
import { wrapCommandWithSandboxMacOS } from "@anthropic-ai/sandbox-runtime/dist/sandbox/macos-sandbox-utils.js";
import type {
  SandboxAskCallback,
  SandboxRuntimeConfig,
} from "@anthropic-ai/sandbox-runtime";
import {
  BASH_SANDBOX_PROVIDER_EVENT,
  setupBashSandbox,
  type BashSandboxOperationsProvider,
  type SandboxManagerLike,
} from "../../pi/extensions/pi-harness/features/bash-sandbox";
import {
  buildBashSandboxProfile,
  type BashSandboxProfile,
  withBashSandboxWritableRoots,
} from "../../pi/extensions/pi-harness/features/bash-sandbox/profile";
import {
  buildControlledBashEnv,
  CONTROLLED_BASH_PATH,
  createControlledBashOperations,
  type SpawnFunction,
} from "../../pi/extensions/pi-harness/features/bash-sandbox/runtime";
import {
  DEFAULT_BASH_SANDBOX_CONFIG,
  type BashSandboxConfig,
  type HarnessConfig,
} from "../../pi/extensions/pi-harness/config";
import { resolvePaths } from "../../pi/extensions/pi-harness/lib/paths";
import { cleanupTestDirectory, setupTestDirectory } from "../test-helpers";
import { createFakePi } from "./fake-pi";

const config = (): HarnessConfig => ({
  isChild: false,
  features: {
    "hook-bridge": false,
    subagent: false,
    workflow: false,
    "bit-task": false,
    statusline: false,
    "provider-log": false,
    "asuku-notify": false,
    "ask-user-question": false,
  },
  trust: { trustedRoots: [] },
  paths: resolvePaths("/tmp/pi-bash-sandbox-test-home"),
  bashSandbox: structuredClone(DEFAULT_BASH_SANDBOX_CONFIG),
});

const configWithReadDeny = (
  denyRead: string,
  allowWrite: string[] = [],
): BashSandboxConfig => ({
  network: { allowedDomains: [], deniedDomains: [] },
  filesystem: { denyRead: [denyRead], allowWrite, denyWrite: [] },
});

const profile = (cwd = "/repo"): BashSandboxProfile => ({
  cwd,
  writableRoots: [cwd, "/private/scratch"],
  configuredWriteRoots: [],
  networkMode: "denied",
  fingerprint: "a".repeat(64),
  runtimeConfig: {
    network: { allowedDomains: [], deniedDomains: [] },
    filesystem: {
      denyRead: ["/home/.ssh"],
      allowWrite: [cwd, "/private/scratch"],
      denyWrite: ["/home/.pi/agent/settings.json"],
    },
  },
});

interface FakeManager extends SandboxManagerLike {
  asks: SandboxAskCallback[];
  wrapped: string[];
  updates: SandboxRuntimeConfig[];
  resets: number;
}

const manager = (): FakeManager => ({
  asks: [],
  wrapped: [],
  updates: [],
  resets: 0,
  async initialize(_config, ask) {
    if (ask !== undefined) this.asks.push(ask);
  },
  async wrapWithSandbox(command) {
    this.wrapped.push(command);
    return `sandbox(${command})`;
  },
  updateConfig(config) {
    this.updates.push(config);
  },
  async reset() {
    this.resets += 1;
  },
});

const setup = (
  options: {
    hasUI?: boolean;
    attach?: boolean;
    commandPrefix?: string;
    spawnFn?: SpawnFunction;
    sandboxProfile?: BashSandboxProfile;
    userOwnerOrder?: "before" | "after";
    validateWritableWorktree?: (
      path: string,
      root: string,
    ) => Promise<
      | {
          ok: true;
          canonicalCwd: string;
          protectedGitPaths?: readonly string[];
        }
      | { ok: false; reason: string }
    >;
  } = {},
) => {
  const pi = createFakePi({ cwd: "/repo", hasUI: options.hasUI });
  const fakeManager = manager();
  let provider: BashSandboxOperationsProvider | undefined;
  let providerEvents = 0;
  pi.events.on(BASH_SANDBOX_PROVIDER_EVENT, (value) => {
    providerEvents += 1;
    provider = value as BashSandboxOperationsProvider;
    if (options.attach !== false) {
      provider.attach({ commandPrefix: options.commandPrefix });
    }
  });
  let userOwnerExecutions = 0;
  const ownerOperations: BashOperations = {
    exec(command, cwd, execution) {
      userOwnerExecutions += 1;
      if (provider === undefined) throw new Error("provider unavailable");
      return provider.userOperations.exec(command, cwd, execution);
    },
  };
  const registerUserOwner = (): void => {
    pi.on("user_bash", () =>
      provider === undefined ? undefined : { operations: ownerOperations },
    );
  };
  if (options.userOwnerOrder === "before") registerUserOwner();
  const removed: string[] = [];
  const { validateWritableWorktree } = options;
  const controller = setupBashSandbox(pi, config(), {
    loadRuntime: async () => ({ SandboxManager: fakeManager }),
    buildProfile: async () => options.sandboxProfile ?? profile(),
    makeTempDirectory: async () => "/private/scratch",
    chmodPath: async () => {},
    accessPath: async () => {},
    pinScratchDirectory: async (path) => path,
    removePath: async (path) => {
      removed.push(path);
    },
    ...(validateWritableWorktree === undefined
      ? {}
      : {
          validateWritableWorktree: async (path, active) => {
            const result = await validateWritableWorktree(path, active.cwd);
            return result.ok
              ? { ...result, protectedGitPaths: result.protectedGitPaths ?? [] }
              : result;
          },
        }),
    ...(options.spawnFn === undefined ? {} : { spawnFn: options.spawnFn }),
  });
  controller.registerExecutionBoundary({
    blockToolCall: (reason) => ({ block: true, reason }),
    confirm: async (ctx, title, message, options) =>
      ctx.hasUI && ctx.ui.confirm(title, message, options),
  });
  if (options.userOwnerOrder === "after") registerUserOwner();
  return {
    pi,
    fakeManager,
    removed,
    controller,
    getProvider: () => provider,
    getProviderEvents: () => providerEvents,
    getUserOwnerExecutions: () => userOwnerExecutions,
  };
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: {
      HOME: cwd,
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      GIT_CONFIG_NOSYSTEM: "1",
    },
    stdio: "pipe",
    encoding: "utf8",
    timeout: 5_000,
  }).trim();

const initCheckout = (primary: string): void => {
  git(primary, "init", "--template=");
  git(
    primary,
    "-c",
    "user.name=Sandbox Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "--allow-empty",
    "-m",
    "fixture",
  );
};

describe("Bash sandbox profile", () => {
  test("generates Seatbelt rules for local listeners, Rex and Go certificate verification", async () => {
    const { runtimeConfig } = await buildBashSandboxProfile(
      "/repo",
      "/scratch",
      DEFAULT_BASH_SANDBOX_CONFIG,
      undefined,
      {
        home: "/home/test",
        canonicalize: (path) => path,
        discoverProject: async () => undefined,
      },
    );
    const { allowLocalBinding, allowMachLookup } = runtimeConfig.network;
    expect(allowLocalBinding).toBe(true);
    expect(allowMachLookup).toEqual(["com.apple.trustd.agent"]);
    const wrapped = wrapCommandWithSandboxMacOS({
      command: "true",
      needsNetworkRestriction: true,
      ...runtimeConfig.network,
      readConfig: undefined,
      writeConfig: undefined,
    });
    expect(wrapped).toContain(
      '(allow mach-lookup (global-name "com.apple.trustd.agent"))',
    );
    expect(wrapped).not.toContain("(allow mach-lookup (global-name-prefix");
    expect(
      wrapped.split("\n").filter((line) => line.includes("with no-sandbox")),
    ).toEqual(['(allow process-exec (with no-sandbox) (literal "/bin/ps"))']);
    expect(wrapped).toContain('(allow network-bind (local ip "*:*"))');
    expect(wrapped).toContain(
      '(allow network-outbound (remote ip "localhost:*"))',
    );
    expect(wrapped).not.toContain('(allow network-outbound (remote ip "*:*"))');
    expect(
      wrapped.split("\n").filter((line) => line.includes("remote unix-socket")),
    ).toEqual(
      process.platform === "darwin"
        ? [
            '(allow network-outbound (remote unix-socket (subpath "/home/test/Library/Application Support/rex/server.sock")))',
          ]
        : [],
    );
  });

  test("grants the worktree, Git storage, scratch, narrow tool caches and trusted additions", async () => {
    const sandboxConfig = structuredClone(DEFAULT_BASH_SANDBOX_CONFIG);
    sandboxConfig.filesystem.allowWrite.push("~/trusted-output");
    const result = await buildBashSandboxProfile(
      "/repo/active/subdir",
      "/private/scratch",
      sandboxConfig,
      undefined,
      {
        home: "/home/test",
        canonicalize: (path) => path,
        discoverProject: async () => ({
          activeWorktree: "/repo/active",
          commonDir: "/repo/common.git",
          protectedGitPaths: [],
        }),
      },
    );

    expect(result.gitCommonDir).toBe("/repo/common.git");
    expect(result.configuredWriteRoots).toEqual([
      "/home/test/Library/Caches/vize",
      "/home/test/.cache/vize",
      "/home/test/.bun/install/cache",
      "/home/test/.cache/firebase/emulators",
      "/home/test/.npm/_cacache",
      "/home/test/.npm/_logs",
      "/home/test/trusted-output",
    ]);
    expect(result.writableRoots).toEqual([
      "/repo/active",
      "/repo/common.git",
      "/private/scratch",
      ...result.configuredWriteRoots,
    ]);
    expect(result.writableRoots).not.toContain("/repo/other-worktree");
    expect(result.runtimeConfig.filesystem.allowWrite).toEqual([
      ...result.writableRoots,
    ]);
    expect(result.runtimeConfig.filesystem.denyWrite).toEqual(
      expect.arrayContaining([
        { path: "/repo/common.git/config", literal: true },
        { path: "/repo/common.git/hooks", literal: true },
        { path: "/repo/common.git/codex-harness-worktrees", literal: true },
      ]),
    );
  });

  test("canonicalizes configured write roots while preserving a missing tail", async () => {
    const sandboxConfig = structuredClone(DEFAULT_BASH_SANDBOX_CONFIG);
    sandboxConfig.filesystem.allowWrite.push("/tmp/missing-parent/worktrees");
    const result = await buildBashSandboxProfile(
      "/repo",
      "/private/scratch",
      sandboxConfig,
      undefined,
      {
        canonicalize: (path) => {
          if (
            path === "/tmp/missing-parent/worktrees" ||
            path === "/tmp/missing-parent"
          ) {
            throw Object.assign(new Error("missing"), { code: "ENOENT" });
          }
          return path === "/tmp" ? "/private/tmp" : path;
        },
        discoverProject: async () => undefined,
      },
    );

    expect(result.configuredWriteRoots).toContain(
      "/private/tmp/missing-parent/worktrees",
    );
    expect(result.runtimeConfig.filesystem.allowWrite).toContain(
      "/private/tmp/missing-parent/worktrees",
    );
  });

  test("rejects initial and dynamic writes into denied directories through either spelling", async () => {
    const root = await setupTestDirectory("pi-bash-sandbox-overlap", [
      "workspace/private/nested",
      "workspace/private-sibling",
      "scratch",
    ]);
    try {
      const workspace = join(root, "workspace");
      const denied = join(workspace, "private");
      const alias = join(root, "alias");
      const scratch = join(root, "scratch");
      const sibling = join(workspace, "private-sibling");
      await symlink(denied, alias);
      const build = (denyRead: string, allowWrite: string[] = []) =>
        buildBashSandboxProfile(
          workspace,
          scratch,
          configWithReadDeny(denyRead, allowWrite),
        );

      const safe = await build(alias, [sibling]);
      expect(safe.runtimeConfig.filesystem.denyRead).toEqual([alias]);
      expect(
        withBashSandboxWritableRoots(safe, [
          workspace,
          scratch,
          sibling,
          join(workspace, "private-extra", "future"),
        ]).runtimeConfig.filesystem.denyRead,
      ).toEqual([alias]);

      for (const [denyRead, writable] of [
        [denied, denied],
        [denied, join(denied, "nested")],
        [alias, join(denied, "nested")],
        [denied, join(alias, "missing", "nested")],
        [join(alias, "missing"), join(denied, "missing", "nested")],
      ] as const) {
        await expect(build(denyRead, [writable])).rejects.toThrow(
          "writable root overlaps denyRead",
        );
        const current = await build(denyRead);
        expect(() =>
          withBashSandboxWritableRoots(current, [
            ...current.writableRoots,
            writable,
          ]),
        ).toThrow("writable root overlaps denyRead");
      }
      await expect(
        buildBashSandboxProfile(denied, scratch, configWithReadDeny(denied)),
      ).rejects.toThrow("writable root overlaps denyRead");
      await expect(
        buildBashSandboxProfile(workspace, denied, configWithReadDeny(denied)),
      ).rejects.toThrow("writable root overlaps denyRead");
    } finally {
      await cleanupTestDirectory(root);
    }
  });

  test("keeps verified writable directory names literal even when they contain glob characters", async () => {
    const root = await setupTestDirectory("pi-bash-sandbox-literal", [
      "release[stable]",
      "output[stable]",
      "scratch",
    ]);
    try {
      const workspace = join(root, "release[stable]");
      const output = join(root, "output[stable]");
      const current = await buildBashSandboxProfile(
        workspace,
        join(root, "scratch"),
        {
          network: { allowedDomains: [], deniedDomains: [] },
          filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
        },
      );
      expect(current.runtimeConfig.filesystem.allowWrite).toContainEqual({
        path: current.cwd,
        literal: true,
      });
      const updated = withBashSandboxWritableRoots(current, [
        ...current.writableRoots,
        output,
      ]);
      expect(updated.runtimeConfig.filesystem.allowWrite).toContainEqual({
        path: output,
        literal: true,
      });
    } finally {
      await cleanupTestDirectory(root);
    }
  });

  test("fails closed on dangling links, symlink loops, and non-directory ancestors", async () => {
    const root = await setupTestDirectory("pi-bash-sandbox-invalid-paths", [
      "workspace",
      "scratch",
    ]);
    try {
      const workspace = join(root, "workspace");
      const scratch = join(root, "scratch");
      const dangling = join(root, "dangling");
      const loop = join(root, "loop");
      const file = join(root, "file");
      const allowedDeny = join(root, "private");
      await symlink(join(root, "absent"), dangling);
      await symlink(loop, loop);
      await writeFile(file, "marker");

      const current = await buildBashSandboxProfile(
        workspace,
        scratch,
        configWithReadDeny(allowedDeny),
      );
      for (const path of [dangling, loop, file].map((p) => join(p, "child"))) {
        await expect(
          buildBashSandboxProfile(workspace, scratch, configWithReadDeny(path)),
        ).rejects.toThrow();
        await expect(
          buildBashSandboxProfile(
            workspace,
            scratch,
            configWithReadDeny(allowedDeny, [path]),
          ),
        ).rejects.toThrow();
        expect(() =>
          withBashSandboxWritableRoots(current, [
            ...current.writableRoots,
            path,
          ]),
        ).toThrow();
      }
    } finally {
      await cleanupTestDirectory(root);
    }
  });

  test("grants only the verified active worktree and rejects a foreign admin backlink", async () => {
    const root = await setupTestDirectory("pi-sandbox-linked");
    try {
      const directory = await realpath(root);
      const primary = join(directory, "primary");
      const linked = join(directory, "linked");
      const sibling = join(directory, "sibling");
      const scratch = join(directory, "scratch");
      await mkdir(primary);
      await mkdir(scratch);
      initCheckout(primary);
      git(primary, "worktree", "add", "--detach", linked);
      git(primary, "worktree", "add", "--detach", sibling);
      const subdir = join(linked, "subdir");
      await mkdir(subdir);

      const result = await buildBashSandboxProfile(
        subdir,
        scratch,
        structuredClone(DEFAULT_BASH_SANDBOX_CONFIG),
        undefined,
        { home: directory },
      );
      const commonDir = join(primary, ".git");
      expect(result.gitCommonDir).toBe(commonDir);
      expect(result.runtimeConfig.filesystem.allowWrite).toEqual([
        linked,
        commonDir,
        scratch,
        ...result.configuredWriteRoots,
      ]);
      expect(result.runtimeConfig.filesystem.denyWrite).not.toContainEqual({
        path: commonDir,
        literal: true,
      });
      expect(result.runtimeConfig.filesystem.denyWrite).toEqual(
        expect.arrayContaining(
          [
            join(linked, ".git"),
            join(commonDir, "worktrees", "linked", "gitdir"),
            join(commonDir, "worktrees", "linked", "commondir"),
            join(sibling, ".git"),
            join(commonDir, "config"),
            join(commonDir, "hooks"),
            join(commonDir, "config.worktree"),
            join(commonDir, "worktrees", "linked", "config.worktree"),
            join(commonDir, "worktrees", "sibling", "config.worktree"),
          ].map((path) => ({ path, literal: true })),
        ),
      );
      await copyFile(join(sibling, ".git"), join(linked, ".git"));
      await expect(
        buildBashSandboxProfile(
          subdir,
          scratch,
          structuredClone(DEFAULT_BASH_SANDBOX_CONFIG),
          undefined,
          { home: directory },
        ),
      ).rejects.toThrow("backlink mismatch");
    } finally {
      await cleanupTestDirectory(root);
    }
  });

  test("blocks a bare repository rather than treating it as non-Git", async () => {
    const directory = await setupTestDirectory("pi-sandbox-bare");
    try {
      git(directory, "init", "--bare", "--template=");
      await expect(
        buildBashSandboxProfile(
          directory,
          directory,
          structuredClone(DEFAULT_BASH_SANDBOX_CONFIG),
        ),
      ).rejects.toThrow("not in a registered Git worktree");
    } finally {
      await cleanupTestDirectory(directory);
    }
  });
});

describe("Bash effect sandbox lifecycle", () => {
  test("publishes operations, wraps after attachment, and cleans up", async () => {
    const runtime = setup();
    expect(runtime.getProvider()).toBeDefined();
    expect(runtime.getProviderEvents()).toBe(1);
    await runtime.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    expect(runtime.getProviderEvents()).toBe(2);
    const command = "printf ok | cat > result.txt";
    const call = {
      type: "tool_call" as const,
      toolName: "bash",
      toolCallId: "sandbox-call",
      input: { command },
    };
    expect(await runtime.pi.emitToolCall(call)).toBeUndefined();
    expect(call.input.command).toBe(`sandbox(${command})`);
    expect(runtime.fakeManager.wrapped).toEqual([command]);
    expect(runtime.pi.confirmDialogs).toHaveLength(0);
    expect(runtime.pi.tools.map((tool) => tool.name)).toContain(
      "bash_escalated",
    );
    const escalated = runtime.pi.tools.find(
      (tool) => tool.name === "bash_escalated",
    );
    for (const text of [
      escalated?.description,
      escalated?.promptGuidelines?.join("\n"),
    ]) {
      expect(text).toContain(
        "only after normal bash fails due to sandbox restrictions",
      );
      expect(text).toContain(
        "Never preemptively escalate bundled verification",
      );
    }

    await runtime.pi.emitSessionShutdown();
    expect(runtime.fakeManager.resets).toBe(1);
    expect(runtime.removed).toEqual(["/private/scratch"]);
  });

  test("keeps Git storage writable and protects worktree pointers through grant and revocation", async () => {
    const root = await setupTestDirectory("pi-sandbox-register", [
      "primary",
      "scratch",
    ]);
    try {
      const directory = await realpath(root);
      const primary = join(directory, "primary");
      const linked = join(directory, "linked[1]");
      const alias = join(directory, "alias");
      const scratch = join(directory, "scratch");
      const commonDir = join(primary, ".git");
      initCheckout(primary);
      const sandboxProfile = await buildBashSandboxProfile(
        primary,
        scratch,
        structuredClone(DEFAULT_BASH_SANDBOX_CONFIG),
        undefined,
        { home: directory },
      );
      const initial = sandboxProfile.runtimeConfig.filesystem;
      expect(initial.allowWrite).toEqual([
        primary,
        commonDir,
        scratch,
        ...sandboxProfile.configuredWriteRoots,
      ]);
      expect(initial.denyWrite).not.toContainEqual({
        path: commonDir,
        literal: true,
      });
      const runtime = setup({ sandboxProfile });
      await runtime.pi.emitSessionStart({
        type: "session_start",
        reason: "startup",
      });

      git(primary, "worktree", "add", "--detach", linked);
      const admin = git(linked, "rev-parse", "--absolute-git-dir");
      await symlink(linked, alias);
      await runtime.controller.registerWritableWorktree(alias);
      await runtime.controller.registerWritableWorktree(linked);
      expect(runtime.fakeManager.updates).toHaveLength(1);
      const granted = runtime.fakeManager.updates[0]?.filesystem;
      expect(granted?.allowWrite).toEqual([
        ...initial.allowWrite,
        { path: linked, literal: true },
      ]);
      expect(granted?.denyWrite).not.toContainEqual({
        path: commonDir,
        literal: true,
      });
      expect(granted?.denyWrite).toEqual(
        expect.arrayContaining([
          { path: join(commonDir, "config"), literal: true },
          { path: join(linked, ".git"), literal: true },
          { path: join(admin, "config.worktree"), literal: true },
        ]),
      );

      await runtime.controller.revokeWritableWorktree(linked);
      expect(runtime.fakeManager.updates).toHaveLength(2);
      const revoked = runtime.fakeManager.updates[1]?.filesystem;
      expect(revoked?.allowWrite).toEqual(initial.allowWrite);
      expect(revoked?.denyWrite).toEqual(granted?.denyWrite);
    } finally {
      await cleanupTestDirectory(root);
    }
  });

  test("does not revoke a configured write root when removing a worktree", async () => {
    const configuredRoot = "/repo/configured";
    const baseProfile = profile();
    const sandboxProfile: BashSandboxProfile = {
      ...baseProfile,
      writableRoots: [...baseProfile.writableRoots, configuredRoot],
      configuredWriteRoots: [configuredRoot],
      runtimeConfig: {
        ...baseProfile.runtimeConfig,
        filesystem: {
          ...baseProfile.runtimeConfig.filesystem,
          allowWrite: [...baseProfile.writableRoots, configuredRoot],
        },
      },
    };
    const runtime = setup({
      sandboxProfile,
      validateWritableWorktree: async () => ({
        ok: true,
        canonicalCwd: configuredRoot,
      }),
    });
    await runtime.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });

    await runtime.controller.registerWritableWorktree(configuredRoot);
    expect(runtime.fakeManager.updates).toHaveLength(0);
    await runtime.controller.revokeWritableWorktree(configuredRoot);
    expect(runtime.fakeManager.updates).toHaveLength(0);
    expect(sandboxProfile.runtimeConfig.filesystem.allowWrite).toContain(
      configuredRoot,
    );
  });

  test("merges concurrent registrations in the same session", async () => {
    interface AllowedWorktree {
      ok: true;
      canonicalCwd: string;
    }
    const finishValidation = new Map<
      string,
      (value: AllowedWorktree) => void
    >();
    const runtime = setup({
      validateWritableWorktree: (path) =>
        new Promise<AllowedWorktree>((resolve) => {
          finishValidation.set(path, resolve);
        }),
    });
    await runtime.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });

    const first = runtime.controller.registerWritableWorktree("/repo/one");
    const second = runtime.controller.registerWritableWorktree("/repo/two");
    finishValidation.get("/repo/one")?.({
      ok: true,
      canonicalCwd: "/repo/one",
    });
    await first;
    finishValidation.get("/repo/two")?.({
      ok: true,
      canonicalCwd: "/repo/two",
    });
    await second;

    expect(runtime.fakeManager.updates).toHaveLength(2);
    expect(runtime.fakeManager.updates[1]?.filesystem.allowWrite).toEqual([
      "/repo",
      "/private/scratch",
      "/repo/one",
      "/repo/two",
    ]);
  });

  test("fails closed on invalid worktrees and session changes", async () => {
    const rejected = setup({
      validateWritableWorktree: async () => ({
        ok: false,
        reason: "different repository",
      }),
    });
    await rejected.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    await expect(
      rejected.controller.registerWritableWorktree("/outside"),
    ).rejects.toThrow("different repository");
    expect(rejected.fakeManager.updates).toEqual([]);

    let finishValidation:
      | ((value: { ok: true; canonicalCwd: string }) => void)
      | undefined;
    const changing = setup({
      validateWritableWorktree: () =>
        new Promise((resolve) => {
          finishValidation = resolve;
        }),
    });
    await changing.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    const registration =
      changing.controller.registerWritableWorktree("/repo/linked");
    await changing.pi.emitSessionShutdown();
    finishValidation?.({ ok: true, canonicalCwd: "/repo/linked" });
    await expect(registration).rejects.toThrow("session changed");
    expect(changing.fakeManager.updates).toEqual([]);
  });

  test("includes the trusted shell prefix inside the sandbox wrapper", async () => {
    const runtime = setup({ commandPrefix: "set -e" });
    await runtime.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    const call = {
      type: "tool_call" as const,
      toolName: "bash",
      toolCallId: "sandbox-prefix",
      input: { command: "printf ok" },
    };
    expect(await runtime.pi.emitToolCall(call)).toBeUndefined();
    expect(runtime.fakeManager.wrapped).toEqual(["set -e\nprintf ok"]);
    expect(call.input.command).toBe("sandbox(set -e\nprintf ok)");
  });

  test("blocks ordinary Bash when the owning backend did not attach", async () => {
    const runtime = setup({ attach: false });
    await runtime.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    expect(
      await runtime.pi.emitToolCall({
        type: "tool_call",
        toolName: "bash",
        toolCallId: "unattached",
        input: { command: "echo no" },
      }),
    ).toEqual({
      block: true,
      reason: expect.stringContaining("not attached"),
    });
  });

  test("fails closed on initialization and wrapper failures", async () => {
    const initialization = setup();
    initialization.fakeManager.initialize = async () => {
      throw new Error("initialization failed at /private/profile-secret");
    };
    await initialization.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    expect(
      await initialization.pi.emitToolCall({
        type: "tool_call",
        toolName: "bash",
        toolCallId: "initialization-failure",
        input: { command: "echo no" },
      }),
    ).toEqual({
      block: true,
      reason: expect.stringContaining("initialization failed"),
    });
    await initialization.pi.emitSessionShutdown();
    expect(initialization.removed).toEqual(["/private/scratch"]);

    const wrapping = setup();
    await wrapping.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    wrapping.fakeManager.wrapWithSandbox = async () => {
      throw new Error("wrapper failed for private.example");
    };
    expect(
      await wrapping.pi.emitToolCall({
        type: "tool_call",
        toolName: "bash",
        toolCallId: "wrapper-failure",
        input: { command: "echo no" },
      }),
    ).toEqual({
      block: true,
      reason: expect.stringContaining("wrapper failed"),
    });
  });

  test("routes user Bash operations through the same sandbox wrapper", async () => {
    let launchedCommand: string | undefined;
    const child = new EventEmitter() as EventEmitter & {
      pid?: number;
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill(signal?: NodeJS.Signals): boolean;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => true;
    const spawnFn: SpawnFunction = (_command, args) => {
      launchedCommand = args.at(3);
      queueMicrotask(() => child.emit("exit", 0));
      return child;
    };
    const runtime = setup({ spawnFn });
    await runtime.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });

    const result = await runtime
      .getProvider()
      ?.userOperations.exec("printf user", "/repo", { onData: () => {} });
    expect(result).toEqual({ exitCode: 0 });
    expect(runtime.fakeManager.wrapped).toEqual(["printf user"]);
    expect(launchedCommand).toBe("sandbox(printf user)");
  });

  test("yields attached user Bash to its owner in either load order", async () => {
    for (const userOwnerOrder of ["before", "after"] as const) {
      const child = new EventEmitter() as EventEmitter & {
        pid?: number;
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill(signal?: NodeJS.Signals): boolean;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      const spawnFn: SpawnFunction = () => {
        queueMicrotask(() => {
          child.stdout.emit("end");
          child.stderr.emit("end");
          child.emit("exit", 0);
        });
        return child;
      };
      const runtime = setup({ spawnFn, userOwnerOrder });
      await runtime.pi.emitSessionStart({
        type: "session_start",
        reason: "startup",
      });

      const routed = await runtime.pi.emitUserBash({
        type: "user_bash",
        command: "printf user",
        excludeFromContext: false,
        cwd: "/repo",
      });
      expect(routed?.operations).toBeDefined();
      await routed?.operations?.exec("printf user", "/repo", {
        onData: () => {},
      });
      expect(runtime.getUserOwnerExecutions()).toBe(1);
      expect(runtime.fakeManager.wrapped).toEqual(["printf user"]);
    }
  });

  test("binds escalated execution to the active session cwd", async () => {
    let launchedCwd: string | undefined;
    const child = new EventEmitter() as EventEmitter & {
      pid?: number;
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill(signal?: NodeJS.Signals): boolean;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => true;
    const spawnFn: SpawnFunction = (_command, _args, options) => {
      launchedCwd = options.cwd;
      queueMicrotask(() => child.emit("exit", 0));
      return child;
    };
    const runtime = setup({ spawnFn });
    runtime.pi.queueConfirm(true);
    await runtime.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    const escalated = runtime.pi.tools.find(
      (tool) => tool.name === "bash_escalated",
    );
    await escalated?.execute(
      "escalated-cwd",
      { command: "printf ok" } as never,
      undefined,
      undefined,
      runtime.pi.ctx,
    );
    expect(launchedCwd).toBe("/repo");
  });

  test("shows every command character unambiguously and rejects a non-boolean confirmation", async () => {
    const runtime = setup({
      spawnFn: () => {
        throw new Error("must not launch");
      },
    });
    let message: string | undefined;
    runtime.pi.ctx.ui.confirm = async (_title, text) => {
      message = text;
      return JSON.parse('"false"');
    };
    const tool = runtime.pi.tools.find(({ name }) => name === "bash_escalated");
    if (tool === undefined) throw new Error("missing Bash escalation tool");
    const command = "echo first\n\u001B[2J\u009B6n\u202Eecho second";
    await expect(
      Reflect.apply(tool.execute, undefined, [
        "escalation",
        { command },
        undefined,
        undefined,
        runtime.pi.ctx,
      ]),
    ).rejects.toThrow("not approved");
    expect(message).toContain(
      String.raw`Command: "echo first\n\u001b[2J\u009b6n\u202eecho second"`,
    );
  });

  test("approves only dedicated canonical write roots and forgets them on session change", async () => {
    const root = await setupTestDirectory("pi-write-request", [
      "output",
      "backup",
    ]);
    const runtime = setup();
    const { pi, fakeManager } = runtime;
    const tool = pi.tools.find(({ name }) => name === "sandbox_request_write");
    if (!tool) throw new Error("missing write request tool");
    const request = (paths: string[]) =>
      Reflect.apply(tool.execute, undefined, [
        "request",
        { paths },
        undefined,
        undefined,
        pi.ctx,
      ]);
    const start = () =>
      pi.emitSessionStart({ type: "session_start", reason: "startup" });
    try {
      await start();
      const output = join(root, "output");
      const alias = join(root, "alias");
      await symlink(output, alias);
      const backup = join(root, "backup");
      const paths = [alias, backup];
      for (const invalid of [
        "/",
        "~/",
        "/private/tmp/*",
        "relative",
        `${root}/*`,
      ]) {
        await expect(request([output, invalid])).rejects.toThrow();
      }
      pi.ctx.hasUI = false;
      await expect(request(paths)).rejects.toThrow("interactive");
      pi.ctx.hasUI = true;
      expect(pi.confirmDialogs).toHaveLength(0);
      pi.queueConfirm(false);
      await expect(request(paths)).rejects.toThrow("not approved");
      expect(fakeManager.updates).toHaveLength(0);
      pi.queueConfirm(true);
      await request(paths);
      const approved = [await realpath(output), await realpath(backup)];
      for (const path of approved)
        expect(pi.confirmDialogs[1]?.message).toContain(path);
      expect(fakeManager.updates[0]?.filesystem.allowWrite).toEqual([
        ...profile().writableRoots,
        ...approved,
      ]);
      await request(paths);
      expect(pi.confirmDialogs).toHaveLength(2);
      await pi.emitSessionShutdown();
      await start();
      pi.ctx.ui.confirm = async () => {
        await pi.emitSessionShutdown();
        return true;
      };
      await expect(request(paths)).rejects.toThrow("changed during approval");
      expect(fakeManager.updates).toHaveLength(1);
    } finally {
      await cleanupTestDirectory(root);
    }
  });

  test("memoizes interactive host decisions and denies without UI", async () => {
    const interactive = setup();
    interactive.pi.queueConfirm(true);
    await interactive.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    const [ask] = interactive.fakeManager.asks;
    expect(ask).toBeDefined();
    expect(await ask?.({ host: "api.example.com", port: 443 })).toBe(true);
    expect(await ask?.({ host: "api.example.com", port: 443 })).toBe(true);
    expect(interactive.pi.confirmDialogs).toHaveLength(1);

    const headless = setup({ hasUI: false });
    await headless.pi.emitSessionStart({
      type: "session_start",
      reason: "startup",
    });
    expect(
      await headless.fakeManager.asks[0]?.({
        host: "api.example.com",
        port: 443,
      }),
    ).toBe(false);
    expect(headless.pi.confirmDialogs).toHaveLength(0);
  });
});

describe("controlled Bash launcher", () => {
  test("removes injection and secret environment variables", () => {
    const env = buildControlledBashEnv(
      {
        HOME: "/home/test",
        PATH: "/usr/bin:/repo/bin:/bin",
        LANG: "C.UTF-8",
        JAVA_HOME: "/opt/java home",
        JAVA_TOOL_OPTIONS: "-Dunsafe=true",
        REX_BLOCK: "pane-id",
        REX_SERVER: "untrusted-server",
        BASH_ENV: "/tmp/startup.sh",
        DYLD_INSERT_LIBRARIES: "/tmp/inject.dylib",
        GIT_CONFIG_GLOBAL: "/tmp/gitconfig",
        GIT_OPTIONAL_LOCKS: "1",
        PI_HARNESS_PERMISSION_SIGNAL_TOKEN: "private-token",
        GH_TOKEN: "secret",
        OPENAI_API_KEY: "secret",
        HTTPS_PROXY: "http://user:pass@example.test",
        SSH_AUTH_SOCK: "/tmp/agent.sock",
      },
      "/repo",
      "/private/scratch",
    );
    expect(env).toMatchObject({
      HOME: "/home/test",
      LANG: "C.UTF-8",
      REX_BLOCK: "pane-id",
      JAVA_HOME: "/opt/java home",
      SHELL: CONTROLLED_BASH_PATH,
      GIT_OPTIONAL_LOCKS: "0",
      TMPDIR: "/private/scratch",
    });
    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(
      buildControlledBashEnv(
        { HOME: "/home/test", PATH: "/repo/bin:relative" },
        "/repo",
        "/private/scratch",
      ).PATH,
    ).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
    for (const key of [
      "BASH_ENV",
      "REX_SERVER",
      "JAVA_TOOL_OPTIONS",
      "DYLD_INSERT_LIBRARIES",
      "GIT_CONFIG_GLOBAL",
      "PI_HARNESS_PERMISSION_SIGNAL_TOKEN",
      "GH_TOKEN",
      "OPENAI_API_KEY",
      "HTTPS_PROXY",
      "SSH_AUTH_SOCK",
    ]) {
      expect(env).not.toHaveProperty(key);
    }
  });

  test("uses a fixed no-startup shell argv", async () => {
    let launch:
      | { command: string; args: string[]; env: Record<string, string> }
      | undefined;
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = new EventEmitter() as EventEmitter & {
      pid?: number;
      stdout: EventEmitter;
      stderr: EventEmitter;
      kill(signal?: NodeJS.Signals): boolean;
    };
    child.stdout = stdout;
    child.stderr = stderr;
    child.kill = () => true;
    const spawnFn: SpawnFunction = (command, args, options) => {
      launch = { command, args, env: options.env };
      queueMicrotask(() => {
        child.emit("exit", 0);
        stdout.emit("data", Buffer.from("tail-after-exit"));
        stdout.emit("end");
        stderr.emit("end");
      });
      return child;
    };
    const operations = createControlledBashOperations({
      getScratchDirectory: () => "/private/scratch",
      spawnFn,
      baseEnv: {
        HOME: "/home/test",
        PATH: "/usr/bin:/bin",
        BASH_ENV: "/tmp/should-not-run",
      },
    });
    let output = "";
    await operations.exec("echo ok", "/repo", {
      onData: (chunk) => {
        output += chunk.toString();
      },
    });
    expect(launch).toMatchObject({
      command: CONTROLLED_BASH_PATH,
      args: ["--noprofile", "--norc", "-c", "echo ok"],
    });
    expect(launch?.env).not.toHaveProperty("BASH_ENV");
    expect(output).toBe("tail-after-exit");
  });
});
