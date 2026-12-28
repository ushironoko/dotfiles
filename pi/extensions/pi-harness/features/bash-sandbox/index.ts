import { constants } from "node:fs";
import { access, chmod, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createBashTool,
  type BashOperations,
  type BashToolInput,
} from "@earendil-works/pi-coding-agent";
import type {
  SandboxAskCallback,
  SandboxRuntimeConfig,
} from "@anthropic-ai/sandbox-runtime";
import {
  DEFAULT_BASH_SANDBOX_CONFIG,
  type BashSandboxConfig,
  type HarnessConfig,
} from "../../config";
import type { CtxLike, PiLike, ToolDefLike } from "../../lib/pi-like";
import type { PermissionBlockResult } from "../../lib/tool-block";
import type { HarnessConfirmation } from "../asuku-notify";
import { SandboxRequestWriteParameters } from "./parameters.generated";
import {
  buildBashSandboxProfile,
  type BashSandboxProfile,
  resolveSessionWriteRoots,
  withBashSandboxWritableRoots,
  withSessionWriteRoots,
} from "./profile";
import { discoverSandboxGitProject } from "./project";
import {
  CONTROLLED_BASH_PATH,
  createControlledBashOperations,
  type SpawnFunction,
} from "./runtime";

interface SandboxManagerLike {
  initialize(
    config: SandboxRuntimeConfig,
    ask?: SandboxAskCallback,
    enableLogMonitor?: boolean,
  ): Promise<void>;
  wrapWithSandbox(
    command: string,
    binShell?: string,
    customConfig?: Partial<SandboxRuntimeConfig>,
    signal?: AbortSignal,
  ): Promise<string>;
  updateConfig(config: SandboxRuntimeConfig): void;
  reset(): Promise<void>;
}

interface SandboxRuntimeModule {
  SandboxManager: SandboxManagerLike;
}

export const BASH_SANDBOX_PROVIDER_EVENT = "pi-harness:bash-sandbox-provider";

export interface BashSandboxOperationsProvider {
  readonly sandboxedOperations: BashOperations;
  readonly userOperations: BashOperations;
  attach(options?: { readonly commandPrefix?: string }): void;
}

export interface BashSandboxController {
  registerWritableWorktree(path: string): Promise<void>;
  revokeWritableWorktree(path: string): Promise<void>;
  registerExecutionBoundary(options: {
    blockToolCall: (reason: string) => PermissionBlockResult;
    confirm: HarnessConfirmation;
  }): void;
}

interface BashSandboxState {
  readonly kind: "starting" | "ready" | "failed" | "stopped";
  readonly scratchDirectory?: string;
  readonly manager?: SandboxManagerLike;
  readonly profile?: BashSandboxProfile;
  readonly reason?: string;
}

type SandboxWorktreeValidation =
  | {
      readonly ok: true;
      readonly canonicalCwd: string;
      readonly protectedGitPaths: readonly string[];
    }
  | { readonly ok: false; readonly reason: string };

const validateWorktree = async (
  path: string,
  profile: BashSandboxProfile,
): Promise<SandboxWorktreeValidation> => {
  if (profile.gitCommonDir === undefined)
    return { ok: false, reason: "sandbox is not in a Git worktree" };
  try {
    const canonicalCwd = await realpath(path);
    const project = await discoverSandboxGitProject(canonicalCwd);
    if (
      project?.activeWorktree !== canonicalCwd ||
      project.commonDir !== profile.gitCommonDir
    ) {
      return {
        ok: false,
        reason: "not a registered worktree of the active Git repository",
      };
    }
    return {
      ok: true,
      canonicalCwd,
      protectedGitPaths: project.protectedGitPaths,
    };
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
};

interface SetupBashSandboxOptions {
  readonly loadRuntime?: () => Promise<SandboxRuntimeModule>;
  readonly buildProfile?: typeof buildBashSandboxProfile;
  readonly makeTempDirectory?: (prefix: string) => Promise<string>;
  readonly chmodPath?: (path: string, mode: number) => Promise<void>;
  readonly removePath?: (
    path: string,
    options: { recursive: boolean; force: boolean },
  ) => Promise<void>;
  readonly accessPath?: (path: string, mode?: number) => Promise<void>;
  readonly pinScratchDirectory?: (path: string) => Promise<string>;
  readonly validateWritableWorktree?: typeof validateWorktree;
  readonly spawnFn?: SpawnFunction;
  readonly baseEnv?: NodeJS.ProcessEnv;
}

const loadSandboxRuntime = async (): Promise<SandboxRuntimeModule> =>
  import("@anthropic-ai/sandbox-runtime");

const cloneDefaultConfig = (): BashSandboxConfig => ({
  network: {
    allowedDomains: [...DEFAULT_BASH_SANDBOX_CONFIG.network.allowedDomains],
    deniedDomains: [...DEFAULT_BASH_SANDBOX_CONFIG.network.deniedDomains],
  },
  filesystem: {
    denyRead: [...DEFAULT_BASH_SANDBOX_CONFIG.filesystem.denyRead],
    allowWrite: [...DEFAULT_BASH_SANDBOX_CONFIG.filesystem.allowWrite],
    denyWrite: [...DEFAULT_BASH_SANDBOX_CONFIG.filesystem.denyWrite],
  },
});

const failureReason = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const escalationRule =
  "Use bash_escalated only after normal bash fails due to sandbox restrictions. Never preemptively escalate bundled verification commands (e.g. set -eo pipefail or bun run ...).";

const approvalText = (value: string): string =>
  JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) =>
    char.replace(
      /./gs,
      (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
    ),
  );

const pinScratchDirectory = async (path: string): Promise<string> => {
  const canonicalPath = await realpath(path);
  const stat = await lstat(canonicalPath);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error("bash sandbox scratch is not a safe directory");
  }
  return canonicalPath;
};

export const setupBashSandbox = (
  pi: PiLike,
  config: HarnessConfig,
  options: SetupBashSandboxOptions = {},
): BashSandboxController => {
  const loadRuntime = options.loadRuntime ?? loadSandboxRuntime;
  const createProfile = options.buildProfile ?? buildBashSandboxProfile;
  const createTemp = options.makeTempDirectory ?? mkdtemp;
  const setMode = options.chmodPath ?? chmod;
  const remove = options.removePath ?? rm;
  const checkAccess = options.accessPath ?? access;
  const pinScratch = options.pinScratchDirectory ?? pinScratchDirectory;
  const validateWritableWorktree =
    options.validateWritableWorktree ?? validateWorktree;
  let state: BashSandboxState = { kind: "stopped" };
  let sessionGeneration = 0;
  const dynamicallyAddedWritableRoots = new Set<string>();
  const approvedHosts = new Set<string>();
  const deniedHosts = new Set<string>();
  let backendAttached = false;
  let backendCommandPrefix: string | undefined;

  const networkMode = (): "unavailable" | "allowlisted" | "denied" => {
    const { profile } = state;
    if (profile === undefined) return "unavailable";
    return profile.networkMode === "allowlisted" || approvedHosts.size > 0
      ? "allowlisted"
      : "denied";
  };
  const scratchDirectory = (): string | undefined => state.scratchDirectory;
  const controlledOptions = {
    getScratchDirectory: scratchDirectory,
    ...(options.spawnFn === undefined ? {} : { spawnFn: options.spawnFn }),
    ...(options.baseEnv === undefined ? {} : { baseEnv: options.baseEnv }),
  };
  const sandboxedOperations = createControlledBashOperations(controlledOptions);
  const escalatedOperations = createControlledBashOperations(controlledOptions);
  const userOperations = createControlledBashOperations({
    ...controlledOptions,
    wrapCommand: async (command, signal) => {
      if (
        state.kind !== "ready" ||
        state.manager === undefined ||
        state.profile === undefined
      ) {
        throw new Error(state.reason ?? "bash sandbox is not ready");
      }
      return state.manager.wrapWithSandbox(
        command,
        CONTROLLED_BASH_PATH,
        undefined,
        signal,
      );
    },
  });

  const provider: BashSandboxOperationsProvider = {
    sandboxedOperations,
    userOperations,
    attach(attachOptions = {}) {
      backendAttached = true;
      backendCommandPrefix = attachOptions.commandPrefix;
    },
  };
  // Cover both extension load orders. A Hearth extension already loaded sees
  // this publication immediately; one loaded later sees the session_start
  // replay after all extensions have registered their listeners.
  pi.events.emit(BASH_SANDBOX_PROVIDER_EVENT, provider);

  const cwd = process.cwd();
  let sessionCwd = cwd;
  const escalatedBash = createBashTool(cwd, {
    operations: escalatedOperations as BashOperations,
    spawnHook: (context) => ({ ...context, cwd: sessionCwd }),
  });
  pi.on("session_start", async (_event, ctx) => {
    sessionGeneration += 1;
    sessionCwd = ctx.cwd ?? cwd;
    dynamicallyAddedWritableRoots.clear();
    approvedHosts.clear();
    deniedHosts.clear();
    state = { kind: "starting" };
    let scratch: string | undefined;
    try {
      scratch = await createTemp(join(tmpdir(), "pi-bash-sandbox-"));
      await setMode(scratch, 0o700);
      scratch = await pinScratch(scratch);
      state = {
        kind: "starting",
        scratchDirectory: scratch,
      };
      await checkAccess(CONTROLLED_BASH_PATH, constants.X_OK);
      const runtime = await loadRuntime();
      const profile = await createProfile(
        ctx.cwd ?? cwd,
        scratch,
        config.bashSandbox ?? cloneDefaultConfig(),
        ctx.signal,
      );
      const askNetwork: SandboxAskCallback = async ({ host, port }) => {
        const key = `${host}:${port ?? "default"}`;
        if (approvedHosts.has(key)) return true;
        if (deniedHosts.has(key) || !ctx.hasUI) return false;
        const allowed =
          (await ctx.ui.confirm(
            "Sandbox network request",
            `Allow ordinary sandboxed Bash to connect to ${approvalText(key)} for this pi session?`,
            ctx.signal === undefined ? undefined : { signal: ctx.signal },
          )) === true && ctx.signal?.aborted !== true;
        (allowed ? approvedHosts : deniedHosts).add(key);
        if (allowed && state.profile !== undefined) {
          ctx.ui.setStatus?.(
            "bash-sandbox",
            `sandbox: ${networkMode()}, ${state.profile.writableRoots.length} write roots`,
          );
        }
        return allowed;
      };
      await runtime.SandboxManager.initialize(
        profile.runtimeConfig,
        askNetwork,
        process.platform === "darwin",
      );
      state = {
        kind: "ready",
        scratchDirectory: scratch,
        manager: runtime.SandboxManager,
        profile,
      };
      ctx.ui.setStatus?.(
        "bash-sandbox",
        `sandbox: ${profile.networkMode}, ${profile.writableRoots.length} write roots`,
      );
    } catch (error) {
      const reason = failureReason(error);
      state = {
        kind: "failed",
        ...(scratch === undefined ? {} : { scratchDirectory: scratch }),
        reason,
      };
      ctx.ui.setStatus?.("bash-sandbox", "sandbox unavailable");
      ctx.ui.notify(
        `Bash sandbox unavailable; ordinary Bash is blocked: ${reason}`,
        "error",
      );
    }
    pi.events.emit(BASH_SANDBOX_PROVIDER_EVENT, provider);
  });

  pi.on("user_bash", () =>
    // Pi accepts the first user_bash result. Once Hearth has attached, yield
    // ownership so its handler can apply the exclusive gate/cache invalidation
    // even when pi-harness was loaded first.
    backendAttached ? undefined : { operations: userOperations },
  );

  pi.on("session_shutdown", async (_event, ctx) => {
    const previous = state;
    sessionGeneration += 1;
    state = { kind: "stopped" };
    dynamicallyAddedWritableRoots.clear();
    backendAttached = false;
    backendCommandPrefix = undefined;
    sessionCwd = cwd;
    ctx.ui.setStatus?.("bash-sandbox", undefined);
    try {
      await previous.manager?.reset();
    } finally {
      if (previous.scratchDirectory !== undefined) {
        await remove(previous.scratchDirectory, {
          recursive: true,
          force: true,
        });
      }
    }
  });

  pi.registerCommand("sandbox", {
    description: "Show the active Bash effect-sandbox boundary",
    handler: async (_args, ctx) => {
      if (state.kind !== "ready" || state.profile === undefined) {
        ctx.ui.notify(
          `Bash sandbox: ${state.kind}${state.reason === undefined ? "" : ` (${state.reason})`}`,
          state.kind === "failed" ? "error" : "info",
        );
        return;
      }
      ctx.ui.notify(
        [
          "Bash effect sandbox: ready",
          `Network: ${networkMode()} (unknown hosts ask once per session)`,
          `Writable roots: ${state.profile.writableRoots.length}`,
          `Profile: ${state.profile.fingerprint.slice(0, 12)}`,
          "Opaque code may freely affect every configured writable root and approved host.",
        ].join("\n"),
        "info",
      );
    },
  });

  return {
    async registerWritableWorktree(path) {
      const initial = state;
      if (initial.kind !== "ready" || initial.profile === undefined) {
        throw new Error("bash sandbox is not ready for worktree registration");
      }
      const generation = sessionGeneration;
      const boundary = await validateWritableWorktree(path, initial.profile);
      if (!boundary.ok) {
        throw new Error(
          `bash sandbox rejected writable worktree: ${boundary.reason}`,
        );
      }
      if (sessionGeneration !== generation) {
        throw new Error(
          "bash sandbox session changed during worktree registration",
        );
      }

      const current = state;
      if (
        current.kind !== "ready" ||
        current.manager === undefined ||
        current.profile === undefined
      ) {
        throw new Error("bash sandbox is not ready for worktree registration");
      }
      const canonicalPath = boundary.canonicalCwd;
      const profile = withBashSandboxWritableRoots(
        current.profile,
        [...current.profile.writableRoots, canonicalPath],
        boundary.protectedGitPaths,
      );
      if (profile === current.profile) return;
      current.manager.updateConfig(profile.runtimeConfig);
      if (!current.profile.writableRoots.includes(canonicalPath)) {
        dynamicallyAddedWritableRoots.add(canonicalPath);
      }
      state = { ...current, profile };
    },
    async revokeWritableWorktree(path) {
      if (!dynamicallyAddedWritableRoots.has(path)) return;
      const current = state;
      if (
        current.kind !== "ready" ||
        current.manager === undefined ||
        current.profile === undefined
      ) {
        throw new Error("bash sandbox is not ready for worktree revocation");
      }
      const profile = withBashSandboxWritableRoots(
        current.profile,
        current.profile.writableRoots.filter((root) => root !== path),
      );
      current.manager.updateConfig(profile.runtimeConfig);
      dynamicallyAddedWritableRoots.delete(path);
      state = { ...current, profile };
    },
    registerExecutionBoundary({ blockToolCall, confirm }) {
      pi.registerTool({
        ...escalatedBash,
        name: "bash_escalated",
        label: "Bash (outside effect sandbox)",
        description: `Execute a shell command outside the OS effect sandbox. ${escalationRule} Every call requires approval.`,
        promptSnippet:
          "Execute a permission-gated command outside the OS effect sandbox",
        promptGuidelines: [escalationRule],
        async execute(
          toolCallId: string,
          { command, timeout }: BashToolInput,
          signal: AbortSignal | undefined,
          onUpdate: Parameters<typeof escalatedBash.execute>[3],
          ctx: CtxLike,
        ) {
          const block = (reason: string): never => {
            throw new Error(blockToolCall(reason).reason);
          };
          if (typeof command !== "string")
            return block("Bash received malformed command input");
          const generation = sessionGeneration;
          const activeSignal = signal ?? ctx.signal;
          const aborted = () => activeSignal?.aborted === true;
          if (aborted()) return block("Bash escalation was cancelled");
          let approved: unknown;
          try {
            approved = await confirm(
              ctx,
              "Run Bash outside the OS sandbox?",
              `Working directory: ${approvalText(sessionCwd)}\n\nCommand: ${approvalText(command)}`,
              { signal: activeSignal, timeout: 300_000 },
            );
          } catch {
            return block("Bash escalation could not be confirmed");
          }
          if (aborted() || generation !== sessionGeneration)
            return block("Bash escalation was cancelled");
          if (approved !== true)
            return block("Bash escalation was not approved");
          return escalatedBash.execute(
            toolCallId,
            { command, timeout },
            activeSignal,
            onUpdate,
          );
        },
      } as unknown as ToolDefLike);
      if (!config.isChild) {
        pi.registerTool({
          name: "sandbox_request_write",
          label: "Request sandbox write access",
          description:
            "Request approval for recurring Bash writes to dedicated output, backup or temporary directories for this session. Does not run a command.",
          promptSnippet:
            "Request session-only write access for sandboxed Bash to dedicated directories or named macOS temporary trees",
          executionMode: "sequential",
          parameters: SandboxRequestWriteParameters,
          async execute(
            _id,
            { paths }: { paths: string[] },
            signal,
            _update,
            ctx,
          ) {
            if (
              !ctx.hasUI ||
              state.kind !== "ready" ||
              !state.profile ||
              !state.manager ||
              signal?.aborted
            ) {
              throw new Error(
                "An active interactive sandbox session is required",
              );
            }
            const current = state.profile;
            const generation = sessionGeneration;
            const additions = () =>
              resolveSessionWriteRoots(paths).filter(
                (root) => !current.writableRoots.includes(root),
              );
            const roots = additions();
            if (roots.length > 0) {
              const profile = withSessionWriteRoots(current, roots);
              const approved = await confirm(
                ctx,
                "Allow Bash writes for this session?",
                [
                  "Every sandboxed command can create, change and delete files under these paths. ** includes future matching trees.",
                  ...roots.map(approvalText),
                ].join("\n"),
                { signal, timeout: 300_000 },
              );
              if (approved !== true || signal?.aborted || ctx.signal?.aborted) {
                throw new Error("Sandbox write access was not approved");
              }
              const verified = additions();
              if (
                generation !== sessionGeneration ||
                state.profile !== current ||
                roots.length !== verified.length ||
                roots.some((root, i) => root !== verified[i])
              ) {
                throw new Error(
                  "Sandbox session or write paths changed during approval",
                );
              }
              state.manager.updateConfig(profile.runtimeConfig);
              state = { ...state, profile };
              ctx.ui.setStatus?.(
                "bash-sandbox",
                `sandbox: ${networkMode()}, ${profile.writableRoots.length} write roots`,
              );
            }
            return {
              content: [
                {
                  type: "text",
                  text: "Sandbox write paths available for this session; existing denials still apply.",
                },
              ],
              details: undefined,
            };
          },
        });
      }
      pi.on("tool_call", async (event, ctx) => {
        if (event.toolName !== "bash") return undefined;
        const { command } = event.input;
        if (typeof command !== "string") {
          return blockToolCall("Bash received malformed command input");
        }
        if (
          !backendAttached ||
          state.kind !== "ready" ||
          state.manager === undefined ||
          state.profile === undefined
        ) {
          return blockToolCall(
            `bash sandbox backend is not ready: ${state.reason ?? (backendAttached ? state.kind : "not attached")}`,
          );
        }
        try {
          const commandWithPrefix = backendCommandPrefix
            ? `${backendCommandPrefix}\n${command}`
            : command;
          event.input.command = await state.manager.wrapWithSandbox(
            commandWithPrefix,
            CONTROLLED_BASH_PATH,
            undefined,
            ctx.signal,
          );
          return undefined;
        } catch (error) {
          return blockToolCall(
            `bash sandbox wrapping failed: ${failureReason(error)}`,
          );
        }
      });
    },
  };
};

export default setupBashSandbox;
export type {
  SetupBashSandboxOptions,
  SandboxManagerLike,
  SandboxRuntimeModule,
};
