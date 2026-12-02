import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { PiLike } from "./lib/pi-like";
import { loadConfig, type HarnessConfig } from "./config";
import setupBashSandboxFeature from "./features/bash-sandbox/index";
import {
  createPermissionBlocker,
  type PermissionBlockerOptions,
} from "./lib/tool-block";
import setupHookBridge from "./features/hook-bridge/index";
import setupGitHubCliReminder from "./features/github-cli-reminder/index";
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
import setupChildRuns from "./features/child-runs/index";
import setupUltracodeSettings from "./features/ultracode-settings/index";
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
): void => {
  const {
    setupBashSandbox: createBashSandbox = setupBashSandboxFeature,
    setupAsuku = setupAsukuNotify,
    setupTrustPrompt = setupTrustPromptFeature,
    ...blockerOptions
  } = options;
  const confirm = setupAsuku(pi, config);
  if (!config.isChild) setupTrustPrompt(pi, config);
  if (!config.isChild && config.features["hook-bridge"]) {
    setupUltracodeSettings(pi, config.paths.localConfigFile);
  }
  const blockToolCall = createPermissionBlocker(config.isChild, blockerOptions);
  const bashSandbox = createBashSandbox(pi, config);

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
    setupGitHubCliReminder(pi);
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
    pi.registerCommand("exit", {
      description: "Quit pi when idle",
      handler: async (_args, ctx) => {
        ctx.shutdown();
      },
    });
  }
};

const piHarness: ExtensionFactory = (pi): void => {
  setupHarness(pi, loadConfig());
};

export { setupHarness };
export default piHarness;
