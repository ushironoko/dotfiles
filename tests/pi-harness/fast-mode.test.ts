import { expect, test } from "bun:test";
import setupFastMode from "../../pi/extensions/pi-harness/features/fast-mode/index";
import { createSdkExtensionRunner } from "./sdk-extension-runner";

const setup = async () => {
  const { runner, runtime, errors } = await createSdkExtensionRunner(
    [setupFastMode],
    process.cwd(),
  );
  const codex = runner.getModelRegistry().find("openai-codex", "gpt-6.3-astra");
  const fast = runner.getCommand("fast");
  if (!codex || !fast) throw new Error("Missing Codex model or /fast");
  let model = codex;
  runner.bindCore(runtime, {
    getModel: () => model,
    getScopedModels: () => [],
    isIdle: () => true,
    isProjectTrusted: () => false,
    getSignal: () => undefined,
    abort: () => {},
    hasPendingMessages: () => false,
    shutdown: () => {},
    getContextUsage: () => undefined,
    compact: () => {},
    getSystemPrompt: () => "",
  });
  const notices: string[] = [];
  const statuses = new Map<string, string | undefined>();
  runner.setUIContext({
    ...runner.getUIContext(),
    notify: (message) => notices.push(message),
    setStatus: (key, value) => statuses.set(key, value),
  });
  return {
    errors,
    notices,
    statuses,
    command: (args = "") => fast.handler(args, runner.createCommandContext()),
    request: (payload: unknown) => runner.emitBeforeProviderRequest(payload),
    async select(provider: string) {
      const previousModel = model;
      model = { ...codex, provider };
      await runner.emit({
        type: "model_select",
        model,
        previousModel,
        source: "set",
      });
    },
  };
};

const payload = Object.freeze({
  model: "gpt-6.3-astra",
  input: [],
  reasoning: { effort: "high" },
  service_tier: "default",
});

test("/fast toggles only the outgoing tier and respects explicit on/off", async () => {
  const { command, request, statuses, notices, errors } = await setup();
  expect(await request(payload)).toBe(payload);
  await command();
  expect(statuses.get("codex-fast")).toBe("Codex fast");
  expect(await request(payload)).toEqual({
    ...payload,
    service_tier: "priority",
  });
  await command("on");
  await command("oops");
  expect(notices.at(-1)).toContain("Usage:");
  expect(await request({ model: payload.model })).toEqual({
    model: payload.model,
    service_tier: "priority",
  });
  await command();
  expect(await request(payload)).toBe(payload);
  await command("on");
  expect(await request(payload)).toMatchObject({ service_tier: "priority" });
  await command("off");
  expect(statuses.get("codex-fast")).toBeUndefined();
  expect(await request(payload)).toBe(payload);
  expect(errors).toEqual([]);
});

test("/fast skips mismatched requests and resets when leaving Codex", async () => {
  const { command, request, select, statuses, notices, errors } = await setup();
  await command("on");
  const other = { model: "another-model" };
  expect(await request(other)).toBe(other);
  expect(await request(null)).toBeNull();
  await select("other-provider");
  expect(statuses.get("codex-fast")).toBeUndefined();
  expect(await request(payload)).toBe(payload);
  await command("on");
  expect(notices.at(-1)).toContain("openai-codex");
  await select("openai-codex");
  expect(await request(payload)).toBe(payload);
  expect(errors).toEqual([]);
});
