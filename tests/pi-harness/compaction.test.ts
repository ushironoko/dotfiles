import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage as answer,
  fauxProvider,
  fauxToolCall,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import setupCompaction from "../../pi/extensions/pi-harness/features/compaction";
import setupChildRuns, {
  type ChildRunsIntegration,
} from "../../pi/extensions/pi-harness/features/child-runs";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// The user message crosses the threshold, then a small tool result requires
// another response. Pi must keep the call/result pair and summarize the prefix.
const request = `split request ${"x".repeat(80_000)}`;
const work = () => answer(fauxToolCall("check", {}));
const runtime = async (timeoutMs?: number) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-compaction-"));
  cleanups.push(() => rm(cwd, { recursive: true, force: true }));
  const manager = SessionManager.inMemory(cwd);
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 1 },
    retry: { enabled: false },
  });
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const faux = fauxProvider({
    models: [{ id: "test", reasoning: true, contextWindow: 32768 }],
  });
  modelRuntime.registerNativeProvider(faux.provider);
  let children: ChildRunsIntegration | undefined;
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noContextFiles: true,
    noThemes: true,
    noPromptTemplates: true,
    extensionFactories: [
      (pi) => {
        children = setupChildRuns(pi);
        setupCompaction(pi, timeoutMs);
      },
    ],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd,
    agentDir: cwd,
    sessionManager: manager,
    settingsManager,
    modelRuntime,
    resourceLoader,
    model: faux.getModel(),
    noTools: "builtin",
    customTools: [
      {
        name: "check",
        label: "check",
        description: "check",
        parameters: { type: "object", properties: {} },
        async execute() {
          return {
            content: [{ type: "text", text: "retained result" }],
            details: undefined,
          };
        },
      },
    ],
  });
  const errors: string[] = [];
  const settled: boolean[] = [];
  session.subscribe((event) => {
    if (event.type === "agent_settled") settled.push(event.aborted);
  });
  cleanups.push(() => {
    session.dispose();
    expect(errors).toEqual([]);
  });
  await session.bindExtensions({
    onError: (error) => errors.push(error.error),
  });
  const attempts = () =>
    manager
      .getBranch()
      .flatMap((entry) =>
        entry.type === "custom" &&
        entry.customType === "pi-harness/auto-compaction/v1"
          ? [entry.data]
          : [],
      );
  return {
    session,
    manager,
    faux,
    settled,
    attempts,
    background: children?.background,
  };
};

test("replaces prior checkpoints in one bounded request without moving Pi's cut or replaying omitted content", async () => {
  const r = await runtime();
  r.manager.appendCompaction("old checkpoint", null, 24000, {
    readFiles: ["a.ts"],
    modifiedFiles: ["b.ts"],
  });
  const hidden = r.manager.appendMessage({
    role: "user",
    content: "omitted message",
    timestamp: Date.now(),
  });
  r.manager.appendContextEdit(hidden, null);
  r.manager.appendMessage({
    role: "user",
    content: "earlier goal",
    timestamp: Date.now(),
  });
  const prompts: string[] = [];
  const limits: (number | undefined)[] = [];
  const summary =
    (text: string): Parameters<typeof r.faux.setResponses>[0][number] =>
    (ctx, options) => {
      prompts.push(JSON.stringify(ctx.messages));
      limits.push(options?.maxTokens);
      return answer(text);
    };
  let next = "";
  r.faux.setResponses([
    work(),
    summary("fresh state"),
    (ctx) => {
      next = JSON.stringify(ctx.messages);
      return answer("done");
    },
    work(),
    summary("updated state"),
    answer("finished"),
  ]);
  await r.session.prompt(request);
  expect(prompts[0]).toContain("old checkpoint");
  expect(prompts[0]).toContain("earlier goal");
  expect(prompts[0]).toContain("split request");
  expect(prompts[0]).not.toContain("omitted message");
  expect(prompts[0]).not.toContain("retained result");
  expect(next).toContain("fresh state");
  expect(next).toContain("retained result");
  expect(next).not.toContain("split request");
  expect(next).not.toContain("old checkpoint");
  await r.session.prompt(request);
  expect(limits).toEqual([8192, 8192]);
  expect(prompts[1]).toContain("fresh state");
  expect(prompts[1]).not.toContain("old checkpoint");
  const saved = r.manager
    .getBranch()
    .reverse()
    .find((entry) => entry.type === "compaction");
  expect(saved).toMatchObject({
    fromHook: true,
    summary: "updated state",
    details: {
      readFiles: ["a.ts"],
      modifiedFiles: ["b.ts"],
      elapsedMs: expect.any(Number),
    },
  });
  expect(saved?.usage?.output).toBeGreaterThan(0);
  expect(r.attempts()).toHaveLength(2);
  expect(r.settled).toEqual([false, false]);
});

test.each([
  ["length", answer("partial", { stopReason: "length" })],
  ["empty", answer("  ")],
  ["error", answer("", { stopReason: "error", errorMessage: "private error" })],
  ["toolCall", answer(fauxToolCall("check", {}))],
  ["oversize", answer("大".repeat(12000))],
] as const)(
  "rejects %s without replacing history or falling back to an unlimited request",
  async (reason, response) => {
    const r = await runtime();
    r.faux.setResponses([work(), response, answer("must not run")]);
    await r.session.prompt(request);
    expect(r.faux.state.callCount).toBe(2);
    expect(r.manager.getBranch().some((e) => e.type === "compaction")).toBe(
      false,
    );
    expect(r.settled).toEqual([true]);
    expect(r.attempts()).toMatchObject([
      { phase: "start", reason: "threshold" },
      { phase: "failed", failure: reason },
    ]);
    expect(JSON.stringify(r.attempts())).not.toContain("private error");
  },
);

test("cancelling compaction does not restart a run for a child that finished during the summary", async () => {
  const r = await runtime();
  const { background } = r;
  if (!background) throw new Error("Missing background manager");
  let finish: () => void = () => {
    throw new Error("No child started");
  };
  r.session.subscribe((event) => {
    if (event.type !== "tool_execution_start") return;
    background.schedule({
      invocationId: "example",
      toolCallId: event.toolCallId,
      source: "workflow",
      run: () =>
        new Promise((resolve) => {
          finish = () => resolve({ text: "child outcome" });
        }),
    });
  });
  r.faux.setResponses([
    work(),
    async () => {
      finish();
      await background.drain("example");
      r.session.abortCompaction();
      return answer("too late");
    },
    answer("must not run"),
  ]);
  await r.session.prompt(request);
  await r.session.waitForIdle();
  expect(r.settled).toEqual([true]);
  expect(r.faux.state.callCount).toBe(2);
  expect(background.hasPendingResults()).toBe(false);
  const messages = r.manager
    .getBranch()
    .filter((e) => e.type === "custom_message");
  expect(messages).toHaveLength(1);
  expect(messages[0].content).toContain("child outcome");
});

test("overflow recovery retries once with the checkpoint, not the omitted attempt", async () => {
  const r = await runtime();
  let input = "";
  let retried = "";
  r.faux.setResponses([
    answer("discarded attempt", {
      stopReason: "error",
      errorMessage: "prompt is too long",
    }),
    (ctx) => {
      input = JSON.stringify(ctx.messages);
      return answer("replacement checkpoint");
    },
    (ctx) => {
      retried = JSON.stringify(ctx.messages);
      return answer("finished");
    },
  ]);
  await r.session.prompt(request);
  expect(r.attempts()).toMatchObject([{ reason: "overflow" }]);
  expect(input).toContain("split request");
  expect(input).not.toContain("discarded attempt");
  expect(retried).toContain("replacement checkpoint");
  expect(retried).not.toContain("discarded attempt");
  expect(r.faux.state.callCount).toBe(3);
});

test("a fresh prompt after abort can compact the still-full context before sending", async () => {
  const r = await runtime();
  let next = "";
  r.faux.setResponses([
    work(),
    () => {
      r.session.abortCompaction();
      return answer("cancelled summary");
    },
    answer("preflight checkpoint"),
    (ctx) => {
      next = JSON.stringify(ctx.messages);
      return answer("resumed");
    },
  ]);
  await r.session.prompt(request);
  expect(r.faux.state.callCount).toBe(2);
  await r.session.prompt("new request");
  expect(r.settled).toEqual([true, false]);
  expect(next).toContain("new request");
  expect(next).toContain("preflight checkpoint");
  expect(next).not.toContain("cancelled summary");
  expect(next).not.toContain("split request");
});

test("a failed automatic attempt leaves native /compact instructions available for recovery", async () => {
  const r = await runtime();
  let manual = "";
  r.faux.setResponses([
    work(),
    answer("partial", { stopReason: "length" }),
    (ctx) => {
      manual = JSON.stringify(ctx.messages);
      return answer("recovered");
    },
  ]);
  await r.session.prompt(request);
  await r.session.compact("only retain pending work");
  expect(manual).toContain("only retain pending work");
  expect(manual).toContain("split request");
  expect(r.manager.getLeafEntry()).toMatchObject({
    type: "compaction",
    fromHook: false,
  });
  expect(r.attempts()).toHaveLength(2);
});

test.each(["timeout", "cancelled"])(
  "%s stops the parent even if the summary provider ignores abort",
  async (reason) => {
    const r = await runtime(reason === "timeout" ? 40 : undefined);
    let signal: AbortSignal | undefined;
    let finish: (() => void) | undefined;
    r.faux.setResponses([
      work(),
      async (_ctx, options) => {
        signal = options?.signal;
        if (reason === "cancelled") r.session.abortCompaction();
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return answer("too late");
      },
      answer("must not run"),
    ]);
    await r.session.prompt(request);
    finish?.();
    await r.session.waitForIdle();
    expect(signal?.aborted).toBe(true);
    expect(r.settled).toEqual([true]);
    expect(r.faux.state.callCount).toBe(2);
    expect(r.attempts().at(-1)).toMatchObject({
      phase: "failed",
      failure: reason,
    });
    expect(r.manager.getBranch().some((e) => e.type === "compaction")).toBe(
      false,
    );
  },
);
