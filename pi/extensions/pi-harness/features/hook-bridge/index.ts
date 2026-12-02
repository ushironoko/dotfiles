import type { HarnessConfig } from "../../config";
import {
  interpretPostToolUse,
  interpretPreToolUse,
  interpretUserPromptSubmit,
  makePostToolUseStdin,
  makePreToolUseStdin,
  makeUserPromptSubmitStdin,
} from "../../lib/claude-hook-io";
import type { CtxLike, PiLike } from "../../lib/pi-like";
import { runHook } from "../../lib/run-hook";
import { mapToolCall } from "../../lib/tool-map";
import { isTrustedRoot } from "../../lib/trust";
import {
  appendToolResultText,
  joinToolResultText,
  readTargetFilePath,
  readToolResultInput,
  selectMatchingSpecs,
} from "./mapping";
import type { PermissionBlockResult } from "../../lib/tool-block";
import { buildRegistry, type BridgeHookSpec } from "./registry";

export default function setupHookBridge(
  pi: PiLike,
  config: HarnessConfig,
  options?: {
    registry?: BridgeHookSpec[];
    cwd?: string;
    env?: Record<string, string | undefined>;
    blockToolCall?: (reason: string) => PermissionBlockResult;
  },
): void {
  const fullRegistry = options?.registry ?? buildRegistry(config.paths);
  // Child pi processes keep only the deny-side (tool_call) bridge hooks;
  // post-tool and prompt hooks would duplicate the parent's behavior.
  const registry = config.isChild
    ? fullRegistry.filter((spec) => spec.stage === "tool_call")
    : fullRegistry;
  // Resolve the working directory per event, not once at setup: on a resumed
  // session the init-time process.cwd() can point at a different repository
  // than the one the event fired in, which would run trust checks, path
  // resolution, and formatter/typecheck hooks against the wrong tree
  // (review finding).
  const resolveCwd = (ctx: CtxLike): string =>
    ctx.cwd ?? options?.cwd ?? process.cwd();

  pi.on("tool_call", async (event, ctx) => {
    const block = (reason: string): PermissionBlockResult =>
      options?.blockToolCall?.(reason) ?? { block: true, reason };

    try {
      const cwd = resolveCwd(ctx);
      const invocation = mapToolCall(event.toolName, event.input);
      const specs = selectMatchingSpecs(
        registry,
        "tool_call",
        invocation.toolName,
      );

      for (const spec of specs) {
        const raw = await runHook(
          spec.script,
          JSON.stringify(makePreToolUseStdin(invocation, cwd)),
          {
            cwd,
            env: options?.env,
            timeoutMs: spec.timeoutMs,
            maxOutputBytes: spec.maxOutputBytes,
          },
        );
        const outcome = interpretPreToolUse(raw);
        if (outcome.notify !== undefined) {
          ctx.ui.notify(outcome.notify.message, outcome.notify.level);
        }
        if (outcome.kind === "block") {
          const reason =
            outcome.reason ?? "A PreToolUse hook blocked this tool call.";
          return block(reason);
        }
        if (outcome.kind === "ask") {
          const reason =
            outcome.reason ?? "A PreToolUse hook requires confirmation.";
          const confirmed = ctx.hasUI
            ? await ctx.ui.confirm("Hook permission request", reason, {
                signal: ctx.signal,
              })
            : false;
          if (!confirmed || ctx.signal?.aborted === true) return block(reason);
        }
      }

      return undefined;
    } catch (error) {
      return block(`PreToolUse hook failed: ${String(error)}`);
    }
  });

  pi.on("tool_result", async (event, ctx) => {
    if (event.isError) return undefined;

    const cwd = resolveCwd(ctx);
    const invocation = mapToolCall(event.toolName, readToolResultInput(event));
    const specs = selectMatchingSpecs(
      registry,
      "tool_result",
      invocation.toolName,
    );
    const response = {
      content: joinToolResultText(event.content),
      isError: false,
    };
    const additions: string[] = [];

    const targetPath = readTargetFilePath(invocation.toolInput, cwd);
    const trusted =
      isTrustedRoot(cwd, config.trust) &&
      (targetPath === undefined || isTrustedRoot(targetPath, config.trust));

    for (const spec of specs) {
      if (spec.requiresTrust && !trusted) continue;
      const raw = await runHook(
        spec.script,
        JSON.stringify(makePostToolUseStdin(invocation, cwd, response)),
        {
          cwd,
          env: options?.env,
          timeoutMs: spec.timeoutMs,
          maxOutputBytes: spec.maxOutputBytes,
        },
      );
      const outcome = interpretPostToolUse(raw);
      if (outcome.notify !== undefined) {
        ctx.ui.notify(outcome.notify.message, outcome.notify.level);
      }
      if (outcome.additionalText !== undefined) {
        additions.push(outcome.additionalText);
      }
    }

    return appendToolResultText(event.content, additions);
  });

  pi.on("before_agent_start", async (event, ctx) => {
    if (event.messageType === "custom") return undefined;
    const cwd = resolveCwd(ctx);
    const specs = selectMatchingSpecs(registry, "before_agent_start");
    for (const spec of specs) {
      const raw = await runHook(
        spec.script,
        JSON.stringify(makeUserPromptSubmitStdin(event.prompt, cwd)),
        {
          cwd,
          env: {
            ...options?.env,
            PI_HARNESS_LOCAL_CONFIG_FILE: config.paths.localConfigFile,
          },
          timeoutMs: spec.timeoutMs,
          maxOutputBytes: spec.maxOutputBytes,
        },
      );
      const outcome = interpretUserPromptSubmit(raw);
      if (outcome.additionalContext !== undefined) {
        return {
          message: {
            customType: "pi-harness-hook-bridge",
            content: outcome.additionalContext,
            display: false,
          },
        };
      }
    }

    return undefined;
  });
}
