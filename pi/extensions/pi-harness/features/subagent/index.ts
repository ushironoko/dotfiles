import {
  CHILD_EFFORT_GUIDANCE,
  isChildEffort,
  type ChildEffort,
} from "../child-runs/effort";
import { createAbortController } from "../../lib/abort";
import type { CtxLike, PiLike } from "../../lib/pi-like";
import type { HarnessConfig } from "../../config";
import { replacePrevious } from "../../lib/placeholder";
import { MAX_NOTIFICATION_RESULT_BYTES } from "../child-runs/background";
import type { ChildRunsIntegration } from "../child-runs/index";
import {
  assertChildRunsConfiguration,
  DEFAULT_MAX_CONCURRENT_CHILDREN,
} from "../child-runs/limits";
import type { ChildObservation } from "../child-runs/model";
import { renderChildRunsResult } from "../child-runs/presentation";
import { findAgent, loadAgents, loadSessionAgents } from "./loader";
import { MAX_CHAIN_DEPTH, MAX_PARALLEL_TASKS } from "./limits";
import { SubagentParameters } from "./parameters.generated";
import {
  capText,
  requestHearthHost,
  spawnAgent,
  type SpawnFunction,
  type SpawnResult,
} from "./spawn";

interface TaskItem {
  agent: string;
  task: string;
  cwd?: string;
  effort?: ChildEffort;
}

interface SubagentParams {
  agent?: string;
  task?: string;
  tasks?: TaskItem[];
  chain?: TaskItem[];
  cwd?: string;
  effort?: ChildEffort;
}

interface SetupSubagentOptions {
  spawnFn?: SpawnFunction;
  termGraceMs?: number;
  childRuns?: ChildRunsIntegration;
  maxConcurrency?: number;
}

interface SubagentDetails {
  mode: "single" | "parallel" | "chain";
  results: SpawnResult[];
}

interface BackgroundAcceptanceDetails {
  mode: "single" | "parallel" | "chain";
  background: {
    status: "accepted";
    invocationId: string;
    source: "subagent";
  };
  childRuns?: unknown;
}

interface Semaphore {
  acquire(signal?: AbortSignal): Promise<() => void>;
}

const isAborted = (signal: AbortSignal | undefined): boolean =>
  signal !== undefined && "aborted" in signal && signal.aborted === true;

const getResultOutput = (result: SpawnResult): string =>
  result.output || result.stderr || "(no output)";

// Keep every parallel result identifiable within the retained background
// notification. A prefix-only cap would let large early outputs erase later
// agents while still claiming the whole invocation succeeded.
const PARALLEL_SUMMARY_OVERHEAD_BYTES = 1_024;
const PARALLEL_RESULT_HEADER_ALLOWANCE = 256;
const MIN_PARALLEL_RESULT_OUTPUT_BUDGET = 64;
const MAX_PARALLEL_NOTIFICATION_RESULT_BYTES = Math.floor(
  MAX_NOTIFICATION_RESULT_BYTES * 0.75,
);

const parallelResultOutputBudget = (resultCount: number): number => {
  const available =
    MAX_PARALLEL_NOTIFICATION_RESULT_BYTES -
    PARALLEL_SUMMARY_OVERHEAD_BYTES -
    resultCount * PARALLEL_RESULT_HEADER_ALLOWANCE;
  return Math.max(
    MIN_PARALLEL_RESULT_OUTPUT_BUDGET,
    Math.floor(available / Math.max(1, resultCount)),
  );
};

const renderParallelSummary = (results: SpawnResult[]): string => {
  const outputBudget = parallelResultOutputBudget(results.length);
  const summaries = results.map(
    (result) =>
      `### [${capText(result.agent, 128)}] completed\n\n${capText(getResultOutput(result), outputBudget)}`,
  );
  return capText(
    `Parallel: ${results.length}/${results.length} succeeded\n\n${summaries.join("\n\n---\n\n")}`,
    MAX_PARALLEL_NOTIFICATION_RESULT_BYTES,
  );
};

const assertSuccessful = (result: SpawnResult): void => {
  if (!result.failed) return;

  const reasons: string[] = [];
  if (result.permissionBlocked === true) reasons.push("permission blocked");
  if (result.exitCode === null) {
    reasons.push(
      result.signal === undefined
        ? "terminated by a signal"
        : `terminated by signal ${result.signal}`,
    );
  } else if (result.exitCode !== 0) {
    reasons.push(`exit code ${result.exitCode}`);
  }
  if (result.stopReason !== undefined) {
    reasons.push(`stopReason ${result.stopReason}`);
  }
  if (result.errorMessage !== undefined) {
    reasons.push(`errorMessage ${result.errorMessage}`);
  }
  throw new Error(
    capText(
      `Agent ${result.agent} failed (${reasons.join("; ")}): ${getResultOutput(result)}`,
    ),
  );
};

const createSemaphore = (limit: number): Semaphore => {
  let available = limit;
  const waiters: ((release: () => void) => void)[] = [];

  const createRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const waiter = waiters.shift();
      if (waiter === undefined) {
        available += 1;
      } else {
        waiter(createRelease());
      }
    };
  };

  return {
    acquire(signal?: AbortSignal) {
      if (isAborted(signal)) {
        return Promise.reject(new Error("Subagent was aborted"));
      }
      if (available > 0) {
        available -= 1;
        return Promise.resolve(createRelease());
      }
      // Queued waiters must be removable on abort: a cancelled invocation
      // parked behind unrelated children rejects immediately instead of
      // waiting for a slot (re-review finding). Listener wiring uses the same
      // structural guards as the rest of this file.
      return new Promise((resolve, reject) => {
        const removeListener = () => {
          if (
            signal !== undefined &&
            "removeEventListener" in signal &&
            typeof signal.removeEventListener === "function"
          ) {
            signal.removeEventListener("abort", onAbort);
          }
        };
        const waiter = (release: () => void) => {
          removeListener();
          resolve(release);
        };
        const onAbort = () => {
          const index = waiters.indexOf(waiter);
          if (index !== -1) waiters.splice(index, 1);
          reject(new Error("Subagent was aborted"));
        };
        if (
          signal !== undefined &&
          "addEventListener" in signal &&
          typeof signal.addEventListener === "function"
        ) {
          signal.addEventListener("abort", onAbort, { once: true });
        }
        waiters.push(waiter);
      });
    },
  };
};

const mapWithConcurrencyLimit = async <Input, Output>(
  items: Input[],
  concurrency: number,
  run: (item: Input, index: number) => Promise<Output>,
  onFirstFailure: () => void,
): Promise<Output[]> => {
  if (items.length === 0) return [];
  const results: Output[] = [];
  let nextIndex = 0;
  let stopped = false;
  let failureRecorded = false;
  let firstFailure: unknown;

  const worker = async () => {
    while (!stopped) {
      if (nextIndex >= items.length) return;
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await run(items[index], index);
      } catch (error) {
        if (!stopped) {
          stopped = true;
          failureRecorded = true;
          firstFailure = error;
          onFirstFailure();
        }
        return;
      }
    }
  };

  await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  if (failureRecorded) throw firstFailure;
  return results;
};

const setupSubagent = (
  pi: PiLike,
  config: HarnessConfig,
  options: SetupSubagentOptions = {},
): void => {
  const maxConcurrency =
    options.maxConcurrency ??
    config.childRuns?.maxConcurrent ??
    DEFAULT_MAX_CONCURRENT_CHILDREN;
  const semaphore = createSemaphore(maxConcurrency);

  const names = loadAgents(config.paths.piAgentsDir)
    .filter((agent) => agent.name !== "codex-poc")
    .map((agent) => agent.name);
  const tool = {
    name: "subagent",
    label: "Subagent",
    description: `Run Pi agents in single, parallel or chain mode. Available: ${names.join(", ") || "none"}. Supply diffs for read-only review. Use workflow for parallel writers and isolated prototypes. Completion is automatic.`,
    promptGuidelines: [CHILD_EFFORT_GUIDANCE],
    parameters: SubagentParameters,
    async execute(
      toolCallId: string,
      params: SubagentParams,
      signal: AbortSignal | undefined,
      onUpdate: unknown,
      ctx: CtxLike,
    ) {
      assertChildRunsConfiguration(config.childRuns?.configurationError);
      const agents = loadSessionAgents(config.paths.piAgentsDir, pi, ctx);
      const hasChain = (params.chain?.length ?? 0) > 0;
      const hasTasks = (params.tasks?.length ?? 0) > 0;
      const hasSingle = params.agent !== undefined && params.task !== undefined;
      const modeCount = Number(hasChain) + Number(hasTasks) + Number(hasSingle);
      if (modeCount !== 1) {
        throw new Error(
          "Invalid parameters: provide exactly one of agent + task, tasks, or chain.",
        );
      }

      if (params.chain !== undefined && params.chain.length > MAX_CHAIN_DEPTH) {
        throw new Error(
          `Too many chain steps (${params.chain.length}). Max is ${MAX_CHAIN_DEPTH}.`,
        );
      }
      if (
        params.tasks !== undefined &&
        params.tasks.length > MAX_PARALLEL_TASKS
      ) {
        throw new Error(
          `Too many parallel tasks (${params.tasks.length}). Max is ${MAX_PARALLEL_TASKS}.`,
        );
      }
      if (isAborted(signal)) throw new Error("Subagent was aborted");

      const defaultCwd = ctx.cwd ?? process.cwd();
      let declaredItems: TaskItem[] = [];
      if (params.chain && params.chain.length > 0) {
        declaredItems = params.chain;
      } else if (params.tasks && params.tasks.length > 0) {
        declaredItems = params.tasks;
      } else if (params.agent !== undefined && params.task !== undefined) {
        declaredItems = [
          { agent: params.agent, task: params.task, cwd: params.cwd },
        ];
      }
      // Resolve every agent before registering or scheduling any background
      // work. Single/chain used to defer this lookup until execution, which
      // would turn an input error into a late completion failure.
      if (params.effort !== undefined && !isChildEffort(params.effort)) {
        throw new Error("Invalid subagent effort");
      }
      for (const item of declaredItems) {
        if (item.effort !== undefined && !isChildEffort(item.effort)) {
          throw new Error(`Invalid effort for agent ${item.agent}`);
        }
        if (item.agent === "codex-poc")
          throw new Error(
            'Use workflow with isolation "worktree" for codex-poc',
          );
        findAgent(agents, item.agent);
      }
      if (
        hasTasks &&
        declaredItems.filter((item) => item.agent === "codex-runner").length > 1
      ) {
        throw new Error(
          "Use workflow with disjoint writeScope entries for parallel codex-runner tasks",
        );
      }

      let mode: "chain" | "parallel" | "single" = "single";
      if (hasChain) mode = "chain";
      else if (hasTasks) mode = "parallel";
      const { childRuns } = options;
      const background = childRuns?.background;
      if (
        background !== undefined &&
        (ctx.mode === "print" || ctx.mode === "json")
      ) {
        throw new Error(
          "Background subagent requires persistent TUI or RPC mode.",
        );
      }
      background?.assertCanAccept();
      if (isAborted(signal)) throw new Error("Subagent was aborted");

      const hearth = requestHearthHost(
        pi,
        declaredItems.map((item) => findAgent(agents, item.agent).tools),
      );
      const started = childRuns?.registry.beginInvocation({
        toolCallId,
        source: "subagent",
        mode,
        label: `subagent ${mode}`,
        runs: declaredItems.map((item, taskIndex) => ({
          agent: item.agent,
          task: item.task,
          taskIndex,
        })),
      });
      const invocationId = started?.invocationId;
      const runIds = started?.runIds ?? [];
      if (started !== undefined) childRuns?.ensureVisible(ctx);

      let lastUpdateText = `Subagent ${mode} started`;
      const emitUpdate =
        background === undefined && typeof onUpdate === "function"
          ? (text: string) => {
              lastUpdateText = text;
              const details =
                invocationId === undefined
                  ? undefined
                  : childRuns?.registry.getUpdateDetails(invocationId);
              onUpdate({
                content: [{ type: "text", text: capText(text) }],
                ...(details === undefined ? {} : { details }),
              });
            }
          : undefined;
      emitUpdate?.(lastUpdateText);

      const observeFor =
        (runId: string | undefined) => (observation: ChildObservation) => {
          if (runId === undefined || childRuns === undefined) return;
          childRuns.registry.observe(runId, observation);
          if (observation.type !== "assistant_draft") {
            emitUpdate?.(lastUpdateText);
          }
        };

      const finishSpawnResult = (
        runId: string | undefined,
        result: SpawnResult,
      ): void => {
        if (runId === undefined || childRuns === undefined) return;
        let reason:
          | "permission-blocked"
          | "length"
          | "model-error"
          | "model-aborted"
          | "spawn-error"
          | "completed" = "completed";
        if (result.permissionBlocked === true) reason = "permission-blocked";
        else if (result.stopReason === "length") reason = "length";
        else if (result.stopReason === "aborted") reason = "model-aborted";
        else if (result.stopReason === "error") reason = "model-error";
        else if (result.failed) reason = "spawn-error";
        let status: "aborted" | "failed" | "succeeded" = "succeeded";
        if (result.stopReason === "aborted") status = "aborted";
        else if (result.failed) status = "failed";
        childRuns.registry.finishRun(runId, {
          status,
          reason,
          exitCode: result.exitCode,
          signal: result.signal,
          stopReason: result.stopReason,
          model: result.model,
        });
      };

      const runTask = async (
        item: TaskItem,
        runId: string | undefined,
        taskSignal: AbortSignal | undefined,
        invocationSignal: AbortSignal | undefined,
      ): Promise<SpawnResult> => {
        let release: (() => void) | undefined;
        try {
          release =
            background === undefined
              ? await semaphore.acquire(taskSignal)
              : await background.acquireChildSlot(taskSignal);
          if (isAborted(taskSignal)) {
            throw new Error("Subagent was aborted");
          }
          const result = await spawnAgent(
            findAgent(agents, item.agent),
            item.task,
            {
              cwd: item.cwd ?? defaultCwd,
              hearth,
              effort: item.effort ?? params.effort,
              signal: taskSignal,
              spawnFn: options.spawnFn,
              onUpdate: emitUpdate,
              observe: observeFor(runId),
              termGraceMs: options.termGraceMs,
            },
          );
          finishSpawnResult(runId, result);
          return result;
        } catch (error) {
          if (runId !== undefined && childRuns !== undefined) {
            const status = childRuns.registry.getRunStatus(runId);
            const parentAborted = isAborted(invocationSignal);
            const taskAborted = isAborted(taskSignal);
            let terminalStatus: "skipped" | "aborted" | "failed" = "failed";
            if (taskAborted) {
              terminalStatus =
                status === "queued" && !parentAborted ? "skipped" : "aborted";
            }
            let reason:
              | "parent-abort"
              | "fail-fast"
              | "spawn-error"
              | "setup-error" =
              status === "running" ? "spawn-error" : "setup-error";
            if (parentAborted) reason = "parent-abort";
            else if (taskAborted) reason = "fail-fast";
            childRuns.registry.finishRun(runId, {
              status: terminalStatus,
              reason,
            });
          }
          throw error;
        } finally {
          release?.();
        }
      };

      const runInvocation = async (
        executionSignal: AbortSignal | undefined,
      ) => {
        let incompleteReason: "dependency-failed" | "fail-fast" =
          "dependency-failed";
        try {
          if (params.chain !== undefined && params.chain.length > 0) {
            const results: SpawnResult[] = [];
            let previous = "";
            for (const [index, step] of params.chain.entries()) {
              const result = await runTask(
                { ...step, task: replacePrevious(step.task, previous) },
                runIds[index],
                executionSignal,
                executionSignal,
              );
              assertSuccessful(result);
              results.push(result);
              previous = result.output;
            }
            return {
              content: [
                {
                  type: "text" as const,
                  text: capText(previous || "(no output)"),
                },
              ],
              details: { mode: "chain", results } satisfies SubagentDetails,
            };
          }

          if (params.tasks !== undefined && params.tasks.length > 0) {
            const controller = createAbortController();
            const forwardAbort = () => controller.abort();
            if (isAborted(executionSignal)) controller.abort();
            else if (
              executionSignal !== undefined &&
              "addEventListener" in executionSignal &&
              typeof executionSignal.addEventListener === "function"
            ) {
              executionSignal.addEventListener("abort", forwardAbort, {
                once: true,
              });
            }

            let results: SpawnResult[];
            try {
              results = await mapWithConcurrencyLimit(
                params.tasks,
                maxConcurrency,
                async (task, index) => {
                  const result = await runTask(
                    task,
                    runIds[index],
                    controller.signal,
                    executionSignal,
                  );
                  assertSuccessful(result);
                  return result;
                },
                () => {
                  incompleteReason = "fail-fast";
                  controller.abort();
                },
              );
            } finally {
              if (
                executionSignal !== undefined &&
                "removeEventListener" in executionSignal &&
                typeof executionSignal.removeEventListener === "function"
              ) {
                executionSignal.removeEventListener("abort", forwardAbort);
              }
            }

            return {
              content: [
                {
                  type: "text" as const,
                  text: renderParallelSummary(results),
                },
              ],
              details: {
                mode: "parallel",
                results,
              } satisfies SubagentDetails,
            };
          }

          if (params.agent !== undefined && params.task !== undefined) {
            const result = await runTask(
              { agent: params.agent, task: params.task, cwd: params.cwd },
              runIds[0],
              executionSignal,
              executionSignal,
            );
            assertSuccessful(result);
            return {
              content: [
                {
                  type: "text" as const,
                  text: capText(result.output || "(no output)"),
                },
              ],
              details: {
                mode: "single",
                results: [result],
              } satisfies SubagentDetails,
            };
          }

          throw new Error("Invalid subagent parameters.");
        } finally {
          if (invocationId !== undefined && childRuns !== undefined) {
            const parentAborted = isAborted(executionSignal);
            childRuns.registry.terminalizeInvocation(
              invocationId,
              {
                status: parentAborted ? "aborted" : "skipped",
                reason: parentAborted ? "parent-abort" : incompleteReason,
              },
              {
                status: "aborted",
                reason: parentAborted ? "parent-abort" : "fail-fast",
              },
            );
            emitUpdate?.(lastUpdateText);
          }
        }
      };

      if (
        background !== undefined &&
        childRuns !== undefined &&
        invocationId !== undefined
      ) {
        try {
          background.schedule({
            invocationId,
            toolCallId,
            source: "subagent",
            sharedHearth: hearth !== undefined,
            async run(backgroundSignal) {
              const result = await runInvocation(backgroundSignal);
              return {
                text: capText(
                  result.content
                    .map((item) => item.text)
                    .filter((text): text is string => typeof text === "string")
                    .join("\n") || "(no output)",
                ),
              };
            },
          });
        } catch (error) {
          childRuns.registry.terminalizeInvocation(
            invocationId,
            { status: "failed", reason: "setup-error" },
            { status: "failed", reason: "setup-error" },
          );
          throw error;
        }
        const summary = childRuns.registry.getUpdateDetails(invocationId);
        return {
          content: [
            {
              type: "text" as const,
              text: capText(
                `Background subagent ${mode} accepted.\nInvocation ID: ${invocationId}\nUse subagent_status with this invocation ID for a one-off progress inspection; do not poll. /subagents opens the user-facing browser. Completion will be delivered to the parent automatically.`,
              ),
            },
          ],
          details: {
            mode,
            background: {
              status: "accepted",
              invocationId,
              source: "subagent",
            },
            ...(summary === undefined ? {} : { childRuns: summary.childRuns }),
          } satisfies BackgroundAcceptanceDetails,
        };
      }

      return runInvocation(signal);
    },
    renderResult: renderChildRunsResult,
  };
  pi.registerTool(tool);
};

export default setupSubagent;
