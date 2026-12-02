import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HarnessConfig } from "../../pi/extensions/pi-harness/config";
import setupHookBridge from "../../pi/extensions/pi-harness/features/hook-bridge";
import { resolvePaths } from "../../pi/extensions/pi-harness/lib/paths";
import { createFakePi } from "./fake-pi";

const temporaryDirectories: string[] = [];

const makeDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "pi-custom-start-"));
  temporaryDirectories.push(directory);
  return directory;
};

const makeConfig = (directory: string): HarnessConfig => ({
  isChild: false,
  features: {
    "hook-bridge": true,
    subagent: false,
    workflow: false,
    "bit-task": false,
    statusline: false,
    "provider-log": false,
    "asuku-notify": false,
    "ask-user-question": false,
  },
  trust: { trustedRoots: [] },
  paths: resolvePaths(directory),
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("custom-message agent starts", () => {
  test("keeps legacy user hooks but skips custom-message prompt hooks", async () => {
    const directory = await makeDirectory();
    const script = join(directory, "prompt-hook.sh");
    await writeFile(
      script,
      '#!/bin/sh\nprintf invoked >> "$0.calls"\nprintf \'%s\' \'{"hookSpecificOutput":{"additionalContext":"user hook context"}}\'\n',
      { mode: 0o755 },
    );
    const pi = createFakePi({ cwd: directory });
    setupHookBridge(pi, makeConfig(directory), {
      registry: [
        {
          id: "custom-start-test",
          stage: "before_agent_start",
          script,
          timeoutMs: 5_000,
          maxOutputBytes: 4_096,
        },
      ],
    });

    const user = await pi.emitBeforeAgentStart({
      type: "before_agent_start",
      prompt: "a legacy user prompt",
    });
    expect(user?.message?.content).toBe("user hook context");
    const custom = await pi.emitBeforeAgentStart({
      type: "before_agent_start",
      messageType: "custom",
      message: { customType: "internal", content: "continue", display: false },
    });
    expect(custom).toBeUndefined();
    expect(await readFile(`${script}.calls`, "utf8")).toBe("invoked");
  });
});
