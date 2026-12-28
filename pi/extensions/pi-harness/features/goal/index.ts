import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  ExtensionAPI,
  ExtensionContext,
  TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import type { Usage } from "@earendil-works/pi-ai";
import { stripTerminalControls } from "../../lib/terminal-text";
import type { BackgroundInvocationManager } from "../child-runs/background";
import { UpdateGoalParameters } from "./parameters.generated";
import {
  exhausted,
  type Goal,
  MAX_CONTINUATIONS,
  parseGoal,
  progress,
  PROMPT,
  readGoals,
  STATE,
  USAGE,
} from "./state";
import { verifyCompletion } from "./verify";

const reminder = (runId: string) => ({
  customType: PROMPT,
  content: "Goal checkpoint",
  details: runId,
  display: false,
});

const continueGoal = (entries: TurnEndEvent["entries"], runId: string) => ({
  entries: [
    ...entries,
    { type: "custom_message" as const, ...reminder(runId) },
  ],
  continue: true,
});

const instruction = (goal: Goal) =>
  `Work toward this user objective, respecting all existing permission and safety boundaries:\n${goal.objective}\n\nCheck every requirement against current evidence. When done, call update_goal alone with status complete and your final report in the user's language, including verification results. For a temporary stop (such as a question the user can answer), call update_goal alone with status pause and explain when to resume. Use blocked for a hard blocker requiring manual restart. Do not repeat ineffective work. Return control to Pi while waiting for background agents.`;

// Tool calls can keep Pi's inner loop running without ever reaching the
// settlement hook. Compare work, not per-request call IDs or timestamps.
const workFingerprint = ({ message, toolResults }: TurnEndEvent) => {
  if (message.role !== "assistant" || !toolResults.length) return;
  if (toolResults.every((r) => r.isError)) return "failed";
  const calls = message.content
    .filter((b) => b.type === "toolCall")
    .map((b) => [b.name, b.arguments]);
  const outputs = toolResults.map((r) => [r.isError, r.content]);
  return createHash("sha256")
    .update(JSON.stringify([calls, outputs]))
    .digest("hex");
};

const describe = (g: Goal) =>
  stripTerminalControls(
    [progress(g), g.objective, g.note].filter(Boolean).join("\n"),
  );

const setupGoal = (
  pi: ExtensionAPI,
  children?: Pick<BackgroundInvocationManager, "hasPendingResults">,
) => {
  let goal: Goal | undefined;
  let saved: Goal | undefined;
  let runId = "";
  let lastTick = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let madeProgress = false;
  let stalls = 0;
  let lastWork: string | undefined;
  let repeats = 0;
  // The right to resume is local to this live branch, never inferred from a saved note.
  let agentPaused = false;
  let decision:
    | {
        callId: string;
        status: "complete" | "blocked" | "paused" | "agent_paused" | "resume";
        note: string;
      }
    | undefined;

  const tick = () => {
    if (goal?.status !== "active") return;
    const now = Date.now();
    goal.elapsedMs += Math.max(0, now - lastTick);
    lastTick = now;
  };

  const render = (ctx: ExtensionContext) => {
    if (ctx.hasUI)
      ctx.ui.setStatus("pi-harness-goal", goal ? progress(goal) : undefined);
  };

  const save = (ctx: ExtensionContext) => {
    if (!isDeepStrictEqual(goal, saved)) {
      const snapshot = goal && { ...goal };
      pi.appendEntry(STATE, snapshot ?? null);
      saved = snapshot;
    }
    render(ctx);
  };

  const resetRun = () => {
    clearTimeout(timer);
    timer = undefined;
    agentPaused = false;
    decision = undefined;
    madeProgress = false;
    stalls = 0;
    lastWork = undefined;
    repeats = 0;
  };

  const stop = (
    ctx: ExtensionContext,
    status: Exclude<Goal["status"], "active"> | "agent_paused",
    note: string,
  ) => {
    if (goal?.status !== "active") return;
    tick();
    resetRun();
    agentPaused = status === "agent_paused";
    goal.status = status === "agent_paused" ? "paused" : status;
    goal.note = note;
    save(ctx);
    if (ctx.hasUI)
      ctx.ui.notify(
        stripTerminalControls(
          `Goal ${agentPaused ? "paused by agent" : status}: ${note}`,
        ),
        status === "complete" ? "info" : "warning",
      );
  };

  const checkLimit = (ctx: ExtensionContext) => {
    tick();
    if (goal?.status !== "active") return;
    const reason = exhausted(goal);
    if (reason) {
      stop(
        ctx,
        "budget_limited",
        `${reason}. Raise the total with /goal resume --tokens N or --time 30m.`,
      );
      if (!ctx.isIdle()) ctx.abort();
      return true;
    }
  };

  const restore = (ctx: ExtensionContext) => {
    resetRun();
    const { current } = readGoals(ctx.sessionManager.getBranch());
    saved = current;
    goal = current && { ...current };
    // Never start work merely by reopening, reloading, forking or navigating.
    if (goal?.status === "active") {
      goal.status = "paused";
      goal.note = "Restored. Use /goal resume to continue.";
    }
    render(ctx);
  };
  pi.on("session_start", (_, ctx) => restore(ctx));
  pi.on("session_tree", (_, ctx) => restore(ctx));
  pi.on("session_shutdown", (_, ctx) => {
    if (goal?.status === "active") {
      tick();
      save(ctx);
    }
    resetRun();
    goal = undefined;
    saved = undefined;
  });

  const activate = (ctx: ExtensionContext, next: Goal) => {
    resetRun();
    goal = next;
    runId = randomUUID();
    lastTick = Date.now();
    save(ctx);
    if (next.timeLimitMs) {
      timer = setTimeout(() => {
        if (goal === next) checkLimit(ctx);
      }, next.timeLimitMs - next.elapsedMs);
      timer.unref();
    }
    if (ctx.hasUI)
      ctx.ui.notify(stripTerminalControls(`Goal: ${next.objective}`), "info");
  };

  pi.registerCommand("goal", {
    description: USAGE,
    getArgumentCompletions: (prefix) =>
      ["pause", "resume", "clear", "history", "--tokens", "--time", "--verify"]
        .filter((v) => v.startsWith(prefix))
        .map((value) => ({ value, label: value })),
    async handler(args, ctx) {
      const text = args.trim();
      const warn = (message: string) => ctx.ui.notify(message, "warning");
      tick();
      if (!text) return ctx.ui.notify(goal ? describe(goal) : USAGE, "info");
      if (text === "history") {
        const { history } = readGoals(ctx.sessionManager.getBranch());
        return ctx.ui.notify(
          history
            .slice(-10)
            .reverse()
            .map((g) => describe(g.id === goal?.id ? goal : g).slice(0, 500))
            .join("\n\n") || "No goal history.",
          "info",
        );
      }
      if (text === "clear" || text === "pause") {
        const active = goal?.status === "active";
        if (text === "clear") {
          resetRun();
          goal = undefined;
          save(ctx);
          ctx.ui.notify("Goal cleared.", "info");
        } else if (active) stop(ctx, "paused", "Paused by user.");
        else if (agentPaused && goal) {
          resetRun();
          goal.note = "Paused by user.";
          save(ctx);
          ctx.ui.notify("Only /goal resume can restart this goal.", "info");
        } else return warn("No active goal.");
        if (active && !ctx.isIdle()) ctx.abort();
        return;
      }
      if (
        !ctx.isIdle() ||
        ctx.hasPendingMessages() ||
        children?.hasPendingResults()
      )
        return warn(
          "Wait for pending work or interrupt before starting a goal.",
        );
      if (!ctx.model || !pi.getActiveTools().includes("update_goal"))
        return warn("A model and the update_goal tool are required.");
      let request;
      try {
        request = parseGoal(text);
      } catch (error) {
        return warn(error instanceof Error ? error.message : USAGE);
      }
      if (
        request.resume &&
        (!goal || goal.status === "active" || goal.status === "complete")
      )
        return warn("No resumable goal.");
      const next: Goal = {
        ...(request.resume && goal
          ? goal
          : {
              id: randomUUID(),
              objective: request.objective,
              verify: request.verify,
              tokens: 0,
              elapsedMs: 0,
            }),
        ...request.limits,
        status: "active",
        continuations: 0,
        note: "",
      };
      if (exhausted(next))
        return warn(
          "Budget exhausted. Raise the total with /goal resume --tokens N or --time 30m.",
        );
      activate(ctx, next);
      pi.sendMessage(reminder(runId), { triggerTurn: true });
      if (!ctx.hasUI) {
        await ctx.waitForIdle();
        // Print mode normally prints only the last assistant message. A
        // terminating tool result has no assistant message after it.
        if (ctx.mode === "print" && goal === next && next.note)
          process.stdout.write(`${describe(next)}\n`);
      }
    },
  });

  pi.on("input", (event, ctx) => {
    if (event.source !== "extension")
      stop(ctx, "paused", "User input received. Use /goal resume to continue.");
  });

  // Persist only inert markers. A draft can be committed even if Escape cancels
  // its continuation. Project the actual instruction only while this run is live.
  pi.on("context", ({ messages }) => {
    const active = goal?.status === "active" ? goal : undefined;
    let found = false;
    const filtered = messages.flatMap((m) => {
      if (m.role !== "custom" || m.customType !== PROMPT) return [m];
      if (!active || m.details !== runId) return [];
      const content = found
        ? "Continue the active goal using the latest evidence."
        : instruction(active);
      found = true;
      return [{ ...m, content }];
    });
    if (active && !found) {
      // Compaction may have removed every marker in the active projection.
      filtered.push({
        ...reminder(runId),
        role: "custom",
        content: instruction(active),
        timestamp: Date.now(),
      });
    }
    if (active || filtered.length !== messages.length)
      return { messages: filtered };
  });

  const charge = (ctx: ExtensionContext, usage: Usage) => {
    if (goal?.status !== "active") return;
    const tokens = usage.input + usage.cacheWrite + usage.output;
    if (Number.isSafeInteger(tokens) && tokens >= 0) goal.tokens += tokens;
    checkLimit(ctx);
  };
  pi.on("message_end", ({ message }, ctx) => {
    if (message.role === "assistant" || message.role === "toolResult") {
      if (message.usage) charge(ctx, message.usage);
    }
  });
  pi.on("session_compact", ({ compactionEntry }, ctx) => {
    if (compactionEntry.usage) charge(ctx, compactionEntry.usage);
  });

  pi.registerTool({
    name: "update_goal",
    label: "Update goal",
    exposure: "model-only",
    executionMode: "sequential",
    description:
      "Active /goal. Call alone to complete with evidence, pause temporarily with a reason and resume condition, or report a hard blocker with blocked. Ends this attempt.",
    parameters: UpdateGoalParameters,
    prepareLoadout: () => {
      if (goal?.status === "active") return;
      if (agentPaused)
        return {
          descriptions: {
            update_goal:
              "You paused a /goal. Only resume is available. Call alone with status resume and evidence when the pause condition is resolved or the user asks to continue. Do not resume for unrelated input.",
          },
        };
      return { hiddenDeclarations: ["update_goal"] };
    },
    async execute(callId, params, signal, _update, ctx) {
      const current = goal;
      const { status, evidence } = params;
      if (typeof evidence !== "string" || !evidence.trim())
        throw new Error("Evidence is required.");
      if (status === "resume") {
        if (!agentPaused || current?.status !== "paused" || exhausted(current))
          throw new Error("No agent-paused goal to resume.");
      } else if (
        current?.status !== "active" ||
        (status !== "complete" && status !== "blocked" && status !== "pause")
      )
        throw new Error("Only complete, blocked or pause on an active goal.");
      const message = ctx.sessionManager
        .getBranch()
        .reverse()
        .find((e) => e.type === "message" && e.message.role === "assistant");
      if (
        message?.type !== "message" ||
        message.message.role !== "assistant" ||
        message.message.content.filter((b) => b.type === "toolCall").length !==
          1
      )
        throw new Error("Call update_goal alone.");
      const result = (text: string, usage?: Usage) => ({
        content: [{ type: "text" as const, text }],
        details: undefined,
        terminate: true,
        usage,
      });
      if (children?.hasPendingResults())
        return result("Wait for background results before reporting.");
      let usage: Usage | undefined;
      if (current.verify && status === "complete") {
        let review;
        try {
          review = await verifyCompletion(
            ctx,
            current,
            runId,
            evidence,
            signal,
          );
        } catch {
          /* Failure pauses rather than approving or retrying indefinitely. */
        }
        usage = review?.usage;
        if (
          goal !== current ||
          current.status !== "active" ||
          signal?.aborted ||
          ctx.hasPendingMessages()
        )
          return result("Goal review superseded.", usage);
        if (!review?.verdict) {
          decision = {
            callId,
            status: "paused",
            note: "Verification failed; use /goal resume to retry.",
          };
          return result(decision.note, usage);
        }
        if (!review.verdict.met) {
          current.note = `Missing evidence: ${review.verdict.reason}`;
          return result(current.note, usage);
        }
      }
      decision = {
        callId,
        status: status === "pause" ? "agent_paused" : status,
        note: evidence.trim(),
      };
      return result(`${status}: ${decision.note}`, usage);
    },
  });

  pi.on("turn_end", (event, ctx) => {
    if (!goal || checkLimit(ctx)) return;
    const outcome = decision;
    decision = undefined;
    if (
      outcome &&
      event.outcome === "completed" &&
      !ctx.signal?.aborted &&
      !ctx.hasPendingMessages() &&
      event.toolResults.some(
        (r) => r.toolCallId === outcome.callId && !r.isError,
      )
    ) {
      if (outcome.status === "resume") {
        if (!agentPaused || children?.hasPendingResults()) return;
        // Start a fresh verification window without resetting the user's limits.
        activate(ctx, { ...goal, status: "active", note: "" });
        return continueGoal(event.entries, runId);
      }
      return stop(ctx, outcome.status, outcome.note);
    }
    if (goal.status !== "active") return;
    const work = workFingerprint(event);
    if (work) {
      repeats = lastWork === work ? repeats + 1 : 1;
      lastWork = work;
      if (repeats >= 3) {
        stop(
          ctx,
          "blocked",
          work === "failed"
            ? "Three failed tool batches."
            : "Repeated identical tool calls and results.",
        );
        ctx.abort();
        return;
      }
      if (
        event.toolResults.some(
          (r) => !r.isError && r.toolName !== "update_goal",
        )
      )
        madeProgress = true;
    }
    // A tool turn normally only advances the live meters. Checkpoint those
    // with the next transition, idle wait or shutdown, not every model call.
    if (goal.note !== saved?.note) save(ctx);
    else render(ctx);
  });

  pi.on("agent_before_settle", (event, ctx) => {
    if (goal?.status !== "active") return;
    if (event.outcome !== "completed")
      return stop(ctx, "paused", "Run did not complete.");
    if (checkLimit(ctx)) return;
    if (
      event.continue ||
      event.context.pendingMessages.length ||
      ctx.hasPendingMessages() ||
      children?.hasPendingResults()
    )
      return save(ctx);
    stalls = madeProgress ? 0 : stalls + 1;
    madeProgress = false;
    if (stalls >= 3)
      return stop(
        ctx,
        "blocked",
        goal.note || "Three attempts without successful tool work.",
      );
    if (goal.continuations >= MAX_CONTINUATIONS)
      return stop(ctx, "paused", "Automatic continuation limit reached.");
    goal.continuations++;
    save(ctx);
    return continueGoal(event.entries, runId);
  });
  pi.on("agent_settled", (event, ctx) => {
    if (event.aborted) stop(ctx, "paused", "Interrupted.");
  });
};

export default setupGoal;
