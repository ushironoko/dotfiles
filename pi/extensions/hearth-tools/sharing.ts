import type { ChildProcess } from "node:child_process";
import type { TSchema } from "typebox";
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type BashOperations,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { connectEngine, serveEngine } from "@hearthdev/napi/shared.mjs";
import { HearthEngineGate, type HearthEngineRuntime } from "./engine";
import {
  graphTool,
  HearthGraphObserver,
  type HearthGraphRuntime,
} from "./graph";

const HOST_REQUEST = "pi-hearth-tools:child-host:v1";
const BEGIN_BASH = "beginLocalBash";
const END_BASH = "endLocalBash";
type Client = ReturnType<typeof connectEngine>;
type Handler = (params: unknown, signal: AbortSignal) => Promise<unknown>;
type Execute = ToolDefinition["execute"];
type Exclusive = HearthEngineGate["exclusive"];

// Bash stays in the child, with its own sandbox, env and process group. Only
// the barrier crosses IPC. Disconnect must also release a queued/active lease.
const bashBarrier = (child: ChildProcess, exclusive: Exclusive) => {
  let release: (() => void) | undefined;
  let completion: Promise<void> | undefined;
  child.once("disconnect", () => release?.());
  return {
    async [BEGIN_BASH]() {
      if (release) throw new Error("Child Bash already active");
      const finished = new Promise<void>((resolve) => {
        release = resolve;
      });
      await new Promise<void>((ready, reject) => {
        completion = exclusive(async () => {
          ready();
          await finished;
        });
        void completion.catch(reject);
      });
    },
    async [END_BASH]() {
      release?.();
      await completion;
      release = undefined;
    },
  };
};

export const registerChildHost = (
  pi: ExtensionAPI,
  runtime: HearthEngineRuntime,
  observer: HearthGraphRuntime,
  definitions: (
    cwd: string,
    graph: HearthGraphRuntime,
  ) => readonly Pick<ToolDefinition, "name" | "execute">[],
) => {
  const { engine, gate } = runtime;
  const exclusive: Exclusive = (operation) =>
    gate.exclusive(async () => {
      try {
        return await operation();
      } finally {
        engine.clearCaches();
      }
    });
  const host = {
    exclusive,
    attach(child: ChildProcess, cwd: string, profile: readonly string[]) {
      // Resolve paths from the spawn cwd, never a cwd supplied in an IPC call.
      const graph =
        cwd === runtime.options.cwd
          ? observer
          : new HearthGraphObserver(cwd, engine, gate);
      if (graph !== observer) child.once("disconnect", () => graph.dispose());
      const tools: Record<string, Handler> = {};
      for (const tool of definitions(cwd, graph)) {
        if (tool.name === "bash" || !profile.includes(tool.name)) continue;
        // Delegate the whole Pi operation. In particular, edit's read, diff
        // and commit must use the SAME Pi file mutation queue as the parent.
        tools[tool.name] = async (request, signal) => {
          const { params, model } = request as {
            params: Parameters<Execute>[1];
            model?: unknown;
          };
          return tool.execute("child", params, signal, undefined, {
            cwd,
            model,
          } as Parameters<Execute>[4]);
        };
      }
      if (profile.includes("bash"))
        Object.assign(tools, bashBarrier(child, exclusive));
      serveEngine(child, engine, { tools });
    },
  };
  return pi.events.on(HOST_REQUEST, (request) => {
    if (
      request &&
      typeof request === "object" &&
      "accept" in request &&
      typeof request.accept === "function"
    ) {
      request.accept(host);
    }
  });
};

export const registerSharedChild = (
  pi: ExtensionAPI,
  cwd: string,
  profile: readonly string[],
  bash?: {
    operations: BashOperations;
    userOperations?: BashOperations;
    commandPrefix?: string;
    shellPath?: string;
  },
) => {
  const client = connectEngine();
  const gate = new HearthEngineGate();
  const forward =
    (name: string): Execute =>
    (_id, params, signal, _update, ctx) => {
      // Image handling depends on the child's model. Never send the context,
      // provider config, credentials, or tool callbacks to the parent.
      const model =
        name === "read" && ctx?.model
          ? {
              id: ctx.model.id,
              input: ctx.model.input,
              inputLimits: ctx.model.inputLimits,
            }
          : undefined;
      return gate.shared(() =>
        client.runTool(name, { params, model }, signal),
      ) as ReturnType<Execute>;
    };
  const register = <T extends TSchema, D, S>(tool: ToolDefinition<T, D, S>) => {
    if (profile.includes(tool.name))
      pi.registerTool({
        ...tool,
        execute: forward(tool.name) as typeof tool.execute,
      });
  };
  register(createReadToolDefinition(cwd));
  register(createWriteToolDefinition(cwd));
  register(createEditToolDefinition(cwd));
  register(createGrepToolDefinition(cwd));
  register(createFindToolDefinition(cwd));
  if (profile.includes("hearth_graph"))
    pi.registerTool(
      graphTool(
        forward("hearth_graph") as ReturnType<typeof graphTool>["execute"],
      ),
    );
  if (bash) {
    const { operations, userOperations, ...settings } = bash;
    pi.registerTool(
      createBashToolDefinition(cwd, {
        ...settings,
        operations: guardChildBash(client, gate, operations),
      }),
    );
    pi.on("user_bash", () => ({
      operations: guardChildBash(client, gate, userOperations ?? operations),
    }));
  }
  pi.on("session_shutdown", () => client.close());
};

const guardChildBash = (
  client: Client,
  gate: HearthEngineGate,
  operations: BashOperations,
): BashOperations => ({
  exec(command, cwd, options) {
    return gate.exclusive(async () => {
      if (options.signal?.aborted) throw new Error("aborted");
      await client.runTool(BEGIN_BASH, {});
      try {
        if (options.signal?.aborted) throw new Error("aborted");
        return await operations.exec(command, cwd, options);
      } finally {
        await client.runTool(END_BASH, {});
      }
    });
  },
});
