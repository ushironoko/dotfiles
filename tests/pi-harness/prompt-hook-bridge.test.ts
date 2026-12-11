import { afterEach, describe, expect, test } from "bun:test";
import { promises as fs } from "node:fs";
import { createSdkExtensionRunner } from "./sdk-extension-runner";
import { join } from "node:path";
import type { HarnessConfig } from "../../pi/extensions/pi-harness/config";
import setupHookBridge from "../../pi/extensions/pi-harness/features/hook-bridge/index";
import type { BridgeHookSpec } from "../../pi/extensions/pi-harness/features/hook-bridge/registry";
import { resolvePaths } from "../../pi/extensions/pi-harness/lib/paths";
import { setupTestDirectory } from "../test-helpers";
import { createFakePi } from "./fake-pi";

const tempDirectories: string[] = [];

const makeConfig = (home: string, isChild = false): HarnessConfig => ({
  isChild,
  features: {
    "hook-bridge": false,
    subagent: false,
    workflow: false,
    "bit-task": false,
    statusline: false,
    "provider-log": false,
    "asuku-notify": false,
    "ask-user-question": false,
  },
  trust: { trustedRoots: [] },
  paths: resolvePaths(home),
});

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

describe("Pi prompt hook bridge", () => {
  test("runs prompt hooks only on user turns", async () => {
    const directory = await setupTestDirectory("pi-prompt-hook-bridge");
    tempDirectories.push(directory);
    const script = join(directory, "prompt-hook.sh");
    await fs.writeFile(
      script,
      [
        "#!/usr/bin/env bash",
        'cat > "$0.stdin"',
        `printf '%s' '{"hookSpecificOutput":{"additionalContext":"hook context"}}'`,
      ].join("\n"),
      { mode: 0o755 },
    );

    const registry: BridgeHookSpec[] = [
      {
        id: "prompt-context",
        stage: "before_agent_start",
        script,
        timeoutMs: 10_000,
        maxOutputBytes: 65_536,
      },
    ];
    const sdk = await createSdkExtensionRunner(
      [
        (api) =>
          setupHookBridge(api, makeConfig(directory), {
            cwd: directory,
            registry,
          }),
      ],
      directory,
    );
    const fake = createFakePi({ cwd: directory });
    setupHookBridge(fake, makeConfig(directory), { cwd: directory, registry });
    const { messages } = await sdk.runner.emitBeforeAgentStart(
      { messageType: "user", prompt: "inspect an issue" },
      { cwd: directory, forceSystemPrompt: "base" },
    );
    const hookInput = await fs.readFile(`${script}.stdin`, "utf8");
    expect(JSON.parse(hookInput)).toMatchObject({
      hook_event_name: "UserPromptSubmit",
      prompt: "inspect an issue",
    });
    const aggregate = await fake.emitBeforeAgentStartAggregate({
      type: "before_agent_start",
      prompt: "inspect an issue",
      systemPrompt: "base",
    });
    expect(messages).toEqual(aggregate.messages);
    expect(sdk.sessionManager.getEntries()).toEqual([]);
    expect(sdk.errors).toEqual([]);

    expect(messages.map(({ customType }) => customType)).toEqual([
      "pi-harness-hook-bridge",
    ]);
    expect(messages[0]?.content).toBe("hook context");
    expect(sdk.sessionManager.getEntries()).toEqual([]);
    expect(messages.every(({ display }) => display === false)).toBe(true);

    const custom = await sdk.runner.emitBeforeAgentStart(
      {
        messageType: "custom",
        message: {
          role: "custom",
          customType: "background-completion",
          content: "A background agent finished.",
          display: false,
          timestamp: 1,
        },
      },
      { cwd: directory, forceSystemPrompt: "base" },
    );
    expect(custom.messages).toEqual([]);
    expect(await fs.readFile(`${script}.stdin`, "utf8")).toBe(hookInput);
    expect(sdk.errors).toEqual([]);
  });
});
