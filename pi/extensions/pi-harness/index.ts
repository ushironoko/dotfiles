import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { PiLike } from "./lib/pi-like";
import { loadConfig, type HarnessConfig } from "./config";
import setupBashSandboxFeature from "./features/bash-sandbox/index";
import {
  createPermissionBlocker,
  type PermissionBlockerOptions,
} from "./lib/tool-block";
import setupHookBridge from "./features/hook-bridge/index";
import setupProgressReminder from "./features/progress-reminder/index";
import setupSubagent from "./features/subagent/index";
import setupWorkflow from "./features/workflow/index";
import setupBitTask from "./features/bit-task/index";
import setupAgentMemory from "./features/agent-memory/index";
import { AgentMemoryRegistry } from "./features/agent-memory/registry";
import setupStatusline from "./features/statusline/index";
import setupProviderLog from "./features/provider-log/index";
import setupAsukuNotify from "./features/asuku-notify/index";
import setupAskUserQuestion from "./features/ask-user-question/index";
import setupBtw from "./features/btw/index";
import setupFastMode from "./features/fast-mode/index";
import setupGoal from "./features/goal/index";
import setupChildRuns from "./features/child-runs/index";
import setupTrustPromptFeature from "./features/trust-prompt/index";

interface SetupHarnessOptions extends PermissionBlockerOptions {
  readonly setupBashSandbox?: typeof setupBashSandboxFeature;
  readonly setupTrustPrompt?: typeof setupTrustPromptFeature;
  readonly setupAsuku?: typeof setupAsukuNotify;
}

const setupHarness = (
  pi: PiLike,
  config: HarnessConfig,
  options: SetupHarnessOptions = {},
) => {
  const {
    setupBashSandbox: createBashSandbox = setupBashSandboxFeature,
    setupAsuku = setupAsukuNotify,
    setupTrustPrompt = setupTrustPromptFeature,
    ...blockerOptions
  } = options;
  const confirm = setupAsuku(pi, config);
  if (!config.isChild) setupTrustPrompt(pi, config);
  const blockToolCall = createPermissionBlocker(config.isChild, blockerOptions);
  const bashSandbox = createBashSandbox(pi, config);

  if (config.isChild && process.env.PI_HARNESS_SHARED_HEARTH === "1") {
    // Pi can continue loading after an extension import error. Never silently
    // run local builtins when the parent waived its external-writer lease.
    let connected = false;
    const unsubscribe = pi.events.on(
      "pi-hearth-tools:child-connected:v1",
      (ready) => {
        connected = ready === true;
      },
    );
    pi.on("tool_call", () => {
      if (!connected) return blockToolCall("Shared Hearth engine unavailable");
    });
    pi.on("session_shutdown", () => unsubscribe());
  }

  const agentMemory =
    config.features["agent-memory"] && !config.isChild
      ? new AgentMemoryRegistry({ trust: config.trust })
      : undefined;
  const childRuns =
    config.features.subagent ||
    config.features.workflow ||
    config.features["bit-task"] ||
    agentMemory !== undefined
      ? setupChildRuns(pi, {
          bitIssues: config.features["bit-task"],
          agentMemory,
          childExecution: config.features.subagent || config.features.workflow,
          maxConcurrentChildren: config.childRuns?.maxConcurrent,
        })
      : undefined;

  // Parent turns receive hidden user-facing guidance. Child processes omit it
  // because their progress is reported through the parent orchestrator.
  if (!config.isChild) {
    setupProgressReminder(pi);
  }

  if (config.features["hook-bridge"]) {
    setupHookBridge(pi, config, { blockToolCall });
  }
  bashSandbox.registerExecutionBoundary({ blockToolCall, confirm });
  if (config.features.subagent) {
    setupSubagent(pi, config, { childRuns });
  }
  if (config.features.workflow) {
    setupWorkflow(pi, config, {
      childRuns,
      onWorktreeCreated: (path) => bashSandbox.registerWritableWorktree(path),
    });
  }
  if (config.features["bit-task"]) {
    setupBitTask(pi, config, {
      onWorktreeCreated: (path) => bashSandbox.registerWritableWorktree(path),
      onWorktreeRemoved: (path) => bashSandbox.revokeWritableWorktree(path),
    });
  }
  if (config.features["agent-memory"])
    setupAgentMemory(
      pi,
      config,
      agentMemory === undefined ? {} : { registry: agentMemory },
    );
  if (config.features.statusline) setupStatusline(pi, config);
  if (config.features["provider-log"]) setupProviderLog(pi, config);
  if (config.features["ask-user-question"]) setupAskUserQuestion(pi);
  if (!config.isChild) {
    setupBtw(pi);
    setupFastMode(pi);
    pi.registerCommand("exit", {
      description: "Quit pi when idle",
      handler: async (_args, ctx) => {
        ctx.shutdown();
      },
    });
  }
  return childRuns?.background;
};

const piHarness: ExtensionFactory = (pi): void => {
  const config = loadConfig();
  const background = setupHarness(pi, config);
  // Goal continuation uses Pi's native actionable boundary, not the notification-only adapter.
  if (!config.isChild) setupGoal(pi, background);
};

export { setupHarness };
export default piHarness;
