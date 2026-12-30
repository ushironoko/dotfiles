import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage as answer,
  fauxProvider,
  fauxToolCall,
  getCurrentTools,
  InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import setupGoal from "../../pi/extensions/pi-harness/features/goal/index";
import {
  readGoals,
  STATE,
} from "../../pi/extensions/pi-harness/features/goal/state";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

const runtime = async (
  options: {
    pending?: () => boolean;
    extension?: (pi: ExtensionAPI) => void;
    manager?: SessionManager;
  } = {},
) => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-goal-"));
  cleanups.push(() => rm(cwd, { recursive: true, force: true }));
  const sessionManager = options.manager ?? SessionManager.inMemory(cwd);
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: false },
  });
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const faux = fauxProvider();
  modelRuntime.registerNativeProvider(faux.provider);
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
        setupGoal(pi, { hasPendingResults: options.pending ?? (() => false) });
        options.extension?.(pi);
      },
    ],
  });
  await resourceLoader.reload();
  let work = 0;
  const { session } = await createAgentSession({
    cwd,
    agentDir: cwd,
    modelRuntime,
    resourceLoader,
    settingsManager,
    sessionManager,
    model: faux.getModel(),
    noTools: "builtin",
    customTools: [
      {
        name: "check",
        label: "check",
        description: "check result",
        parameters: { type: "object", properties: {} },
        async execute() {
          return {
            content: [{ type: "text", text: `checked ${++work}` }],
            details: undefined,
          };
        },
      },
    ],
  });
  const errors: string[] = [];
  cleanups.push(async () => {
    session.dispose();
    expect(errors).toEqual([]);
  });
  await session.bindExtensions({ onError: (e) => errors.push(e.error) });
  const prompt = async (text: string) => {
    await session.prompt(text);
    await session.waitForIdle();
    expect(errors).toEqual([]);
  };
  return {
    faux,
    session,
    sessionManager,
    prompt,
    work: () => work,
    goal: () => readGoals(sessionManager.getBranch()).current,
  };
};

const report = (status = "complete", evidence = "checked successfully") =>
  answer(fauxToolCall("update_goal", { status, evidence }));
const work = () => answer(fauxToolCall("check", {}));

test("runs the actual Pi continuation boundary and terminates on a standalone report", async () => {
  const r = await runtime();
  const requests: string[] = [];
  r.faux.setResponses([
    (ctx) => {
      requests.push(JSON.stringify(ctx.messages));
      return answer("not yet");
    },
    (ctx) => {
      requests.push(JSON.stringify(ctx.messages));
      return work();
    },
    report(),
  ]);
  await r.prompt("/goal verify widgets");
  expect(r.goal()).toMatchObject({
    status: "complete",
    continuations: 1,
    note: "checked successfully",
  });
  expect(r.work()).toBe(1);
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request).toContain("verify widgets");
    expect(request).toContain("update_goal");
  }
  expect(r.faux.state.callCount).toBe(3);
  await r.prompt("/goal history");
  await r.prompt("/goal clear");
  expect(r.goal()).toBeUndefined();
  expect(readGoals(r.sessionManager.getBranch()).history).toHaveLength(1);
});

test("agent pause waits for a later turn; resume continues the same goal with fresh verification", async () => {
  const r = await runtime();
  let pausedDescription: string | undefined;
  let pausedContext = "";
  let resumedContext = "";
  let review = "";
  r.faux.setResponses([
    work(),
    answer("not yet"),
    report("pause", "Which target?"),
    (ctx) => {
      pausedDescription = getCurrentTools(ctx.messages).find(
        (tool) => tool.name === "update_goal",
      )?.description;
      pausedContext = JSON.stringify(ctx.messages);
      return answer("unrelated answer");
    },
    report("resume", "target supplied"),
    (ctx) => {
      resumedContext = JSON.stringify(ctx.messages);
      return work();
    },
    report(),
    (ctx) => {
      review = JSON.stringify(ctx.messages);
      return answer('{"met":true,"reason":"checked target"}');
    },
  ]);
  await r.prompt("/goal --verify --tokens 100000 --time 30m check widgets");
  const paused = r.goal();
  expect(paused).toMatchObject({
    status: "paused",
    continuations: 1,
    note: "Which target?",
  });
  expect(r.faux.state.callCount).toBe(3);
  await r.prompt("unrelated question");
  expect(pausedDescription).toContain("Only resume");
  expect(pausedContext).not.toContain("check widgets");
  expect(r.goal()).toEqual(paused);
  await r.prompt("use target B");
  expect(resumedContext).toContain("check widgets");
  expect(resumedContext).toContain("use target B");
  expect(review).toContain("checked 2");
  expect(review).not.toContain("checked 1");
  expect(r.goal()).toMatchObject({
    id: paused?.id,
    status: "complete",
    verify: true,
    tokenLimit: 100000,
    timeLimitMs: 1800000,
    continuations: 1,
  });
  expect(r.goal()?.tokens).toBeGreaterThan(paused?.tokens ?? 0);
  expect(r.faux.state.callCount).toBe(8);
});

test("a manual pause revokes agent resume even for a previously self-paused goal", async () => {
  const r = await runtime();
  let visible = true;
  r.faux.setResponses([
    report("pause", "waiting for input"),
    (ctx) => {
      visible = getCurrentTools(ctx.messages).some(
        (tool) => tool.name === "update_goal",
      );
      return report("resume", "stale resume");
    },
    answer("still paused"),
    report(),
  ]);
  await r.prompt("/goal wait");
  await r.prompt("/goal pause");
  await r.prompt("new question");
  expect(visible).toBe(false);
  expect(r.goal()).toMatchObject({ status: "paused", note: "Paused by user." });
  await r.prompt("/goal resume");
  expect(r.goal()?.status).toBe("complete");
});

test("manual pause wins over an in-flight agent resume", async () => {
  const r = await runtime({
    extension(pi) {
      pi.on("tool_result", async (event) => {
        if (event.toolName === "update_goal" && event.input.status === "resume")
          await r.session.prompt("/goal pause");
      });
    },
  });
  r.faux.setResponses([
    report("pause", "need a target"),
    report("resume", "target supplied"),
    work(),
    report(),
  ]);
  await r.prompt("/goal check");
  await r.prompt("use target B");
  expect(r.goal()).toMatchObject({ status: "paused", note: "Paused by user." });
  expect(r.work()).toBe(0);
});

test("ordinary tool turns update live usage without appending duplicate goal snapshots", async () => {
  const r = await runtime();
  const snapshots = () =>
    r.sessionManager
      .getBranch()
      .flatMap((entry) =>
        entry.type === "custom" && entry.customType === STATE
          ? [entry.data]
          : [],
      );
  r.faux.setResponses([
    work(),
    work(),
    work(),
    answer("continue"),
    work(),
    report(),
  ]);
  await r.prompt("/goal run checks");
  expect(r.work()).toBe(4);
  expect(snapshots()).toEqual([
    expect.objectContaining({ status: "active", continuations: 0, tokens: 0 }),
    expect.objectContaining({ status: "active", continuations: 1 }),
    expect.objectContaining({ status: "complete", continuations: 1 }),
  ]);
  expect(r.goal()?.tokens).toBeGreaterThan(0);
  await r.prompt("/goal clear");
  await r.prompt("/goal clear");
  expect(snapshots()).toHaveLength(4);
  expect(snapshots().at(-1)).toBeNull();
});

test("isolates verification, charges nested usage, and retries with feedback only on rejection", async () => {
  const r = await runtime();
  const reviews: string[] = [];
  let afterRejection = "";
  r.faux.setResponses([
    answer("older unrelated discussion"),
    work(),
    report(),
    (ctx) => {
      reviews.push(JSON.stringify(ctx.messages));
      return answer('{"met":false,"reason":"check twice"}');
    },
    (ctx) => {
      afterRejection = JSON.stringify(ctx.messages);
      return work();
    },
    report(),
    (ctx) => {
      reviews.push(JSON.stringify(ctx.messages));
      return answer('{"met":true,"reason":"observed both checks"}');
    },
  ]);
  await r.prompt("earlier secret");
  await r.prompt("/goal --verify run checks");
  expect(r.goal()?.status).toBe("complete");
  expect(afterRejection).toContain("check twice");
  expect(reviews).toHaveLength(2);
  for (const review of reviews) {
    expect(review).toContain("checked 1");
    expect(review).not.toContain("earlier secret");
    expect(review).not.toContain("toolsAdded");
  }
  const messages = r.sessionManager
    .getBranch()
    .flatMap((e) => (e.type === "message" ? [e.message] : []));
  const usage = messages
    .flatMap((m) =>
      (m.role === "assistant" || m.role === "toolResult") && m.usage
        ? [m.usage]
        : [],
    )
    .slice(1);
  expect(usage).toHaveLength(6);
  expect(r.goal()?.tokens).toBe(
    usage.reduce((total, u) => total + u.input + u.output + u.cacheWrite, 0),
  );
});

test("malformed verification fails closed; blocked does not invoke a verifier", async () => {
  const r = await runtime();
  r.faux.setResponses([
    report(),
    answer("yes"),
    report("resume", "retry"),
    answer("still paused"),
    report("blocked", "needs user input"),
  ]);
  await r.prompt("/goal --verify do it");
  await r.prompt("new request");
  expect(r.goal()?.status).toBe("paused");
  expect(r.goal()?.note).toContain("Verification failed");
  await r.prompt("/goal resume");
  expect(r.goal()).toMatchObject({
    status: "blocked",
    note: "needs user input",
  });
  expect(r.faux.state.callCount).toBe(5);
});

test("stops after three idle attempts; invalid replacement does not erase the goal", async () => {
  const r = await runtime();
  r.faux.setResponses([answer("a"), answer("b"), answer("c")]);
  await r.prompt("/goal --time 30m stop looping");
  expect(r.goal()).toMatchObject({ status: "blocked", timeLimitMs: 1800000 });
  await r.prompt("/goal --tokens 0 invalid");
  await r.prompt("/goal --time 1x invalid");
  expect(r.goal()?.objective).toBe("stop looping");
  expect(r.faux.state.callCount).toBe(3);
});

test("exhausted budgets cannot restart without an explicit higher total", async () => {
  const r = await runtime();
  r.faux.setResponses([answer("spent"), report()]);
  await r.prompt("/goal --tokens 1 keep the meter");
  expect(r.goal()?.status).toBe("budget_limited");
  const used = r.goal()?.tokens ?? 0;
  expect(used).toBeGreaterThan(1);
  await r.prompt("/goal resume");
  expect(r.faux.state.callCount).toBe(1);
  await r.prompt("/goal resume --tokens 100000");
  expect(r.goal()?.status).toBe("complete");
  expect(r.goal()?.tokens).toBeGreaterThan(used);
});

test("abort after a continuation proposal leaves no live instruction in the next request", async () => {
  let abort = true;
  const r = await runtime({
    extension(pi) {
      pi.on("agent_before_settle", (event, ctx) => {
        if (abort && event.continue) ctx.abort();
      });
    },
  });
  let context = "";
  r.faux.setResponses([
    answer("pending"),
    (ctx) => {
      context = JSON.stringify(ctx.messages);
      return answer("new");
    },
    report(),
  ]);
  await r.prompt("/goal original work");
  expect(r.goal()?.status).toBe("paused");
  abort = false;
  await r.prompt("unrelated");
  expect(context).not.toContain("original work");
  expect(context).not.toContain("Goal checkpoint");
  expect(context).not.toContain("update_goal");
  await r.prompt("/goal resume");
  expect(r.goal()?.status).toBe("complete");
});

test("waits for background delivery and restores an active branch paused", async () => {
  let pending = false;
  const r = await runtime({ pending: () => pending });
  r.faux.setResponses([
    () => {
      pending = true;
      return answer("waiting");
    },
    answer("still waiting"),
    report(),
  ]);
  await r.prompt("/goal wait for work");
  expect(r.goal()).toMatchObject({ status: "active", continuations: 0 });
  expect(r.goal()?.tokens).toBeGreaterThan(0);
  const header = r.sessionManager.getHeader();
  if (!header) throw new Error("Missing session header");
  const restored = await runtime({
    manager: SessionManager.inMemory(r.sessionManager.getCwd(), undefined, [
      header,
      ...r.sessionManager.getBranch(),
    ]),
  });
  let context = "";
  restored.faux.setResponses([
    (ctx) => {
      context = JSON.stringify(ctx.messages);
      return answer("new");
    },
    report(),
  ]);
  await restored.prompt("new task");
  expect(context).not.toContain("wait for work");
  await restored.prompt("/goal resume");
  expect(restored.goal()?.status).toBe("complete");

  await r.prompt("any progress?");
  expect(r.goal()).toMatchObject({ status: "active", continuations: 0 });
  pending = false;
  await r.session.sendCustomMessage(
    {
      customType: "pi-harness/child-run-completion",
      content: "child result",
      display: true,
    },
    { triggerTurn: true },
  );
  expect(r.goal()?.status).toBe("complete");
});

test("a budget crossing before tool execution prevents the requested effect", async () => {
  const r = await runtime();
  r.faux.setResponses([work(), answer("after budget")]);
  await r.prompt("/goal --tokens 1 do work");
  expect(r.goal()?.status).toBe("budget_limited");
  expect(r.work()).toBe(0);
});

test("steering takes priority over a pending report and keeps automatic continuation active", async () => {
  const r = await runtime();
  let next = "";
  r.faux.setResponses([
    async () => {
      await r.session.steer("also check B");
      return report("complete", "checked A only");
    },
    (ctx) => {
      next = JSON.stringify(ctx.messages);
      return answer("checking B");
    },
    report("complete", "checked A and B"),
  ]);
  await r.prompt("/goal check A");
  expect(next).toContain("check A");
  expect(next).toContain("also check B");
  expect(r.goal()).toMatchObject({
    status: "complete",
    note: "checked A and B",
    continuations: 1,
  });
});

test("a follow-up during review supersedes the verdict without pausing the goal", async () => {
  const r = await runtime();
  let next = "";
  r.faux.setResponses([
    report(),
    async () => {
      await r.session.prompt("manual question", {
        source: "rpc",
        streamingBehavior: "followUp",
      });
      return answer('{"met":true,"reason":"all done"}');
    },
    (ctx) => {
      next = JSON.stringify(ctx.messages);
      return report("complete", "updated report");
    },
    answer('{"met":true,"reason":"verified updated report"}'),
  ]);
  await r.prompt("/goal --verify original goal");
  expect(next).toContain("manual question");
  expect(next).toContain("original goal");
  expect(r.goal()).toMatchObject({
    status: "complete",
    note: "updated report",
    continuations: 0,
  });
  expect(r.faux.state.callCount).toBe(4);
});

test("successful tool activity cannot bypass the automatic continuation cap", async () => {
  const r = await runtime();
  r.faux.setResponses(
    Array.from({ length: 21 }, () => [work(), answer("next")]).flat(),
  );
  await r.prompt("/goal never finished");
  expect(r.goal()).toMatchObject({ status: "paused", continuations: 20 });
  expect(r.work()).toBe(21);
});

test("a failing inner tool loop is stopped even when Pi never settles", async () => {
  const r = await runtime();
  const invalid = () =>
    answer(fauxToolCall("update_goal", { status: "complete", evidence: " " }));
  r.faux.setResponses([invalid(), invalid(), invalid(), work(), report()]);
  await r.prompt("/goal stop repeated errors");
  expect(r.goal()).toMatchObject({ status: "blocked", continuations: 0 });
  expect(r.work()).toBe(0);
});

test("a time limit stops an outstanding request and survives resume", async () => {
  const r = await runtime();
  r.faux.setResponses([
    async (_ctx, options) => {
      await new Promise<void>((resolve) =>
        options?.signal?.addEventListener("abort", () => resolve(), {
          once: true,
        }),
      );
      return answer("too late");
    },
  ]);
  await r.prompt("/goal --time 1s timed");
  expect(r.goal()?.status).toBe("budget_limited");
  expect(r.goal()?.elapsedMs).toBeGreaterThanOrEqual(1000);
  await r.prompt("/goal resume");
  expect(r.faux.state.callCount).toBe(1);
});

test("compaction does not lose the active objective or prevent fresh verification", async () => {
  let compact = true;
  const r = await runtime({
    extension(pi) {
      pi.on("turn_end", (event) => {
        if (!compact) return;
        compact = false;
        return {
          entries: [
            ...event.entries,
            {
              type: "compaction",
              firstKeptEntryId: null,
              summary: "initial work",
            },
          ],
        };
      });
    },
  });
  const contexts: string[] = [];
  r.faux.setResponses([
    work(),
    (ctx) => {
      contexts.push(JSON.stringify(ctx.messages));
      return work();
    },
    report(),
    (ctx) => {
      contexts.push(JSON.stringify(ctx.messages));
      return answer('{"met":true,"reason":"ok"}');
    },
  ]);
  await r.prompt("/goal --verify check widget");
  expect(r.goal()?.status).toBe("complete");
  expect(contexts[0]).toContain("check widget");
  expect(contexts[1]).toContain("checked 2");
  expect(contexts[1]).not.toContain("checked 1");
});

test("pause and clear while running cannot be undone by a late completion", async () => {
  const r = await runtime();
  r.faux.setResponses([
    async () => {
      await r.session.prompt("/goal pause");
      return report();
    },
    async () => {
      await r.session.prompt("/goal clear");
      return report();
    },
  ]);
  await r.prompt("/goal interrupted");
  expect(r.goal()?.status).toBe("paused");
  await r.prompt("/goal resume");
  expect(r.goal()).toBeUndefined();
});
