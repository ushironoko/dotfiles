import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, promises as fs } from "node:fs";
import { join, resolve } from "node:path";
import type { HarnessConfig } from "../../../pi/extensions/pi-harness/config";
import setupHookBridge from "../../../pi/extensions/pi-harness/features/hook-bridge/index";
import type { ToolResultEvent } from "../../../pi/extensions/pi-harness/lib/pi-like";
import type { BridgeHookSpec } from "../../../pi/extensions/pi-harness/features/hook-bridge/registry";
import { resolvePaths } from "../../../pi/extensions/pi-harness/lib/paths";
import { createFakePi } from "../../pi-harness/fake-pi";
import { cleanupTestDirectory, setupTestDirectory } from "../../test-helpers";

const ROOT = resolve(import.meta.dir, "../../..");
const HOOKS = join(ROOT, "claude/.claude/hooks");

const tempDirectories: string[] = [];

const makeConfig = (
  home: string,
  trustedRoots: string[] = [],
  isChild = false,
): HarnessConfig => ({
  isChild,
  features: {
    "hook-bridge": true,
    subagent: true,
    workflow: true,
    "bit-task": true,
    statusline: true,
    "provider-log": true,
    "asuku-notify": true,
    "ask-user-question": true,
  },
  trust: { trustedRoots },
  paths: resolvePaths(home),
});

const makeTempDirectory = async (
  prefix: string,
  subdirs?: string[],
): Promise<string> => {
  const directory = await setupTestDirectory(prefix, subdirs);
  tempDirectories.push(directory);
  return directory;
};

const makeSpec = (
  id: string,
  stage: BridgeHookSpec["stage"],
  script: string,
  options: Pick<BridgeHookSpec, "matcher" | "requiresTrust"> = {},
): BridgeHookSpec => ({
  id,
  stage,
  script,
  timeoutMs: 10_000,
  maxOutputBytes: 65_536,
  ...options,
});

const makeFeedbackHook = async (directory: string): Promise<BridgeHookSpec> => {
  const script = join(directory, "feedback.sh");
  await fs.writeFile(
    script,
    [
      "#!/usr/bin/env bash",
      "cat >/dev/null",
      "touch result-hook-ran",
      `printf '%s' '{"decision":"block","reason":"Review this edit","systemMessage":"Edit review requested"}'`,
    ].join("\n"),
    { mode: 0o755 },
  );
  return makeSpec("feedback", "tool_result", script, {
    matcher: /^Write$/,
    requiresTrust: true,
  });
};

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map(cleanupTestDirectory));
});

describe("pi-harness hook bridge", () => {
  test("handles ask outcomes interactively and fails closed without UI", async () => {
    const directory = await makeTempDirectory("pi-hook-ask");
    const script = join(directory, "ask.sh");
    await fs.writeFile(
      script,
      [
        "#!/usr/bin/env bash",
        "cat > /dev/null",
        `printf '%s' '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"confirm hook action"}}'`,
      ].join("\n"),
      { mode: 0o755 },
    );
    const registry = [
      makeSpec("ask", "tool_call", script, { matcher: /^Bash$/ }),
    ];
    const event = {
      type: "tool_call" as const,
      toolName: "bash",
      toolCallId: "ask-1",
      input: { command: "pwd" },
    };

    const acceptedPi = createFakePi({ cwd: directory });
    acceptedPi.queueConfirm(true);
    setupHookBridge(acceptedPi, makeConfig(directory), {
      cwd: directory,
      registry,
    });
    expect(await acceptedPi.emitToolCall(event)).toBeUndefined();

    const rejectedPi = createFakePi({ cwd: directory });
    rejectedPi.queueConfirm(false);
    setupHookBridge(rejectedPi, makeConfig(directory), {
      cwd: directory,
      registry,
    });
    const rejected = await rejectedPi.emitToolCall(event);
    expect(rejected?.reason).toBe("confirm hook action");

    const nonInteractivePi = createFakePi({ cwd: directory, hasUI: false });
    setupHookBridge(nonInteractivePi, makeConfig(directory), {
      cwd: directory,
      registry,
    });
    const nonInteractive = await nonInteractivePi.emitToolCall(event);
    expect(nonInteractive?.reason).toBe("confirm hook action");
  });

  test("injects ultracode context only for matching prompts", async () => {
    const directory = await makeTempDirectory("pi-hook-ultracode", [
      "bin",
      "tmp",
    ]);
    const stubBin = join(directory, "bin");
    await fs.writeFile(
      join(stubBin, "codex"),
      "#!/usr/bin/env bash\nexit 0\n",
      {
        mode: 0o755,
      },
    );

    const pi = createFakePi({ cwd: directory });
    setupHookBridge(pi, makeConfig(directory), {
      cwd: directory,
      env: {
        HOME: directory,
        PATH: `${stubBin}:${process.env.PATH ?? ""}`,
        TMPDIR: join(directory, "tmp"),
      },
      registry: [
        makeSpec(
          "ultracode-codex-context",
          "before_agent_start",
          join(HOOKS, "user_prompt_submit/ultracode_codex_context.sh"),
        ),
      ],
    });

    const injection = await pi.emitBeforeAgentStart({
      type: "before_agent_start",
      prompt: "please run ultracode on this",
    });
    expect(injection?.message?.customType).toBe("pi-harness-hook-bridge");
    expect(injection?.message?.content.length).toBeGreaterThan(0);
    expect(injection?.message?.display).toBe(false);

    const ignored = await pi.emitBeforeAgentStart({
      type: "before_agent_start",
      prompt: "please review this normally",
    });
    expect(ignored).toBeUndefined();
  });

  test("resolves the hook cwd from the event ctx, not the setup-time cwd", async () => {
    const initDir = await makeTempDirectory("pi-hook-cwd-init");
    const eventDir = await makeTempDirectory("pi-hook-cwd-event");
    const outFile = join(eventDir, "received.json");
    const script = join(initDir, "capture.sh");
    await fs.writeFile(
      script,
      [
        "#!/usr/bin/env bash",
        `cat > ${JSON.stringify(outFile)}`,
        "printf '%s' '{}'",
      ].join("\n"),
      { mode: 0o755 },
    );

    const pi = createFakePi({ cwd: initDir });
    setupHookBridge(pi, makeConfig(initDir), {
      cwd: initDir,
      registry: [makeSpec("capture", "before_agent_start", script)],
    });

    // A resumed session fires the event from a different repository than the
    // one process.cwd() pointed at during setup.
    pi.ctx.cwd = eventDir;
    await pi.emitBeforeAgentStart({
      type: "before_agent_start",
      prompt: "hello",
    });

    const payload = JSON.parse(await fs.readFile(outFile, "utf8")) as {
      cwd: string;
    };
    expect(payload.cwd).toBe(eventDir);
  });

  test("evaluates requiresTrust against the event ctx.cwd", async () => {
    const untrustedDir = await makeTempDirectory("pi-hook-trust-untrusted");
    const trustedDir = await makeTempDirectory("pi-hook-trust-trusted");
    const marker = join(trustedDir, "ran.txt");
    const script = join(untrustedDir, "trust.sh");
    await fs.writeFile(
      script,
      [
        "#!/usr/bin/env bash",
        "cat > /dev/null",
        `touch ${JSON.stringify(marker)}`,
        "printf '%s' '{}'",
      ].join("\n"),
      { mode: 0o755 },
    );
    const event = {
      type: "tool_result" as const,
      toolName: "bash",
      toolCallId: "trust-1",
      input: { command: "echo hi" },
      content: [{ type: "text" as const, text: "hi" }],
      isError: false,
    };
    const registry = [
      makeSpec("trust", "tool_result", script, { requiresTrust: true }),
    ];

    // ctx.cwd is the TRUSTED dir → the requiresTrust hook runs, even though the
    // setup-time cwd was the untrusted dir.
    const trustedPi = createFakePi({ cwd: trustedDir });
    setupHookBridge(trustedPi, makeConfig(untrustedDir, [trustedDir]), {
      cwd: untrustedDir,
      registry,
    });
    await trustedPi.emitToolResult(event);
    expect(existsSync(marker)).toBe(true);

    await fs.rm(marker, { force: true });

    // ctx.cwd is the UNTRUSTED dir → the hook is skipped, even though the
    // setup-time cwd was the trusted dir (proves ctx.cwd wins over options.cwd).
    const untrustedPi = createFakePi({ cwd: untrustedDir });
    setupHookBridge(untrustedPi, makeConfig(untrustedDir, [trustedDir]), {
      cwd: trustedDir,
      registry,
    });
    await untrustedPi.emitToolResult(event);
    expect(existsSync(marker)).toBe(false);
  });

  test("default bridge edits skip formatting and lexical feedback in a trusted project", async () => {
    const directory = await makeTempDirectory("pi-hook-edit-project", [".git"]);
    const home = await makeTempDirectory("pi-hook-edit-home", [
      ".claude/hooks/post_tool_use",
    ]);
    const config = makeConfig(home, [directory]);
    const filePath = join(directory, "file.ts");
    const oldText = 'const message = "before"';
    const newText = 'const message = "as any"';
    await fs.writeFile(filePath, newText);
    await fs.writeFile(
      join(directory, "package.json"),
      JSON.stringify({ scripts: { format: "touch format-ran.txt" } }),
    );
    await fs.writeFile(
      join(config.paths.claudeHooksDir, "post_tool_use/coding_cycle.sh"),
      [
        "#!/usr/bin/env bash",
        "cat >/dev/null",
        "bun run format >/dev/null",
      ].join("\n"),
      { mode: 0o755 },
    );
    await fs.writeFile(
      join(config.paths.claudeHooksDir, "post_tool_use/type_safety_check.sh"),
      [
        "#!/usr/bin/env bash",
        'if grep -F "as any" >/dev/null; then',
        `  printf '%s' '{"decision":"block","reason":"Found as any","systemMessage":"Lexical type check"}'`,
        "fi",
      ].join("\n"),
      { mode: 0o755 },
    );

    const pi = createFakePi({ cwd: directory });
    setupHookBridge(pi, config);

    const result = await pi.emitToolResult({
      type: "tool_result",
      toolName: "edit",
      toolCallId: "default-edit",
      input: { path: filePath, edits: [{ oldText, newText }] },
      content: [{ type: "text", text: "edited" }],
      isError: false,
    });

    expect({
      formatRan: existsSync(join(directory, "format-ran.txt")),
      result,
      notifications: pi.notifications,
    }).toEqual({ formatRan: false, result: undefined, notifications: [] });
    expect(await fs.readFile(filePath, "utf8")).toBe(newText);
  });

  test("appends hook feedback to the original result", async () => {
    const directory = await makeTempDirectory("pi-hook-result-feedback");
    const filePath = join(directory, "file.ts");
    const source = "const x = 1\n";
    await fs.writeFile(filePath, source);
    const originalContent = [
      { type: "text", text: "written" },
      { type: "image", source: "preserved" },
    ];

    const pi = createFakePi({ cwd: directory });
    setupHookBridge(pi, makeConfig(directory, [directory]), {
      registry: [await makeFeedbackHook(directory)],
    });

    const patch = await pi.emitToolResult({
      type: "tool_result",
      toolName: "write",
      toolCallId: "t1",
      input: { path: filePath, content: source },
      content: originalContent,
      isError: false,
    });

    expect(patch?.content).toEqual([
      ...originalContent,
      { type: "text", text: "Review this edit" },
    ]);
    expect(pi.notifications).toEqual([
      { message: "Edit review requested", level: "info" },
    ]);
  });

  test("skips trusted-only hooks when the target file lives outside trusted roots", async () => {
    const trustedCwd = await makeTempDirectory("pi-hook-trusted-cwd");
    const untrustedTarget = await makeTempDirectory("pi-hook-untrusted-target");
    const trustedFile = join(trustedCwd, "file.ts");
    const untrustedFile = join(untrustedTarget, "file.ts");
    const source = "const x = 1\n";
    await Promise.all([
      fs.writeFile(trustedFile, source),
      fs.writeFile(untrustedFile, source),
    ]);

    const pi = createFakePi({ cwd: trustedCwd });
    setupHookBridge(pi, makeConfig(trustedCwd, [trustedCwd]), {
      registry: [await makeFeedbackHook(trustedCwd)],
    });

    const event: ToolResultEvent = {
      type: "tool_result",
      toolName: "write",
      toolCallId: "untrusted-target",
      input: { path: untrustedFile, content: source },
      content: [{ type: "text", text: "written" }],
      isError: false,
    };
    const marker = join(trustedCwd, "result-hook-ran");
    expect(await pi.emitToolResult(event)).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
    expect(pi.notifications).toEqual([]);

    const patch = await pi.emitToolResult({
      ...event,
      toolCallId: "trusted-target",
      input: { path: trustedFile, content: source },
    });
    expect(existsSync(marker)).toBe(true);
    expect(patch?.content).toContainEqual({
      type: "text",
      text: "Review this edit",
    });
  });

  test("child profile keeps tool_call hooks but drops tool_result hooks", async () => {
    const directory = await makeTempDirectory("pi-hook-child");
    const filePath = join(directory, "file.ts");
    const source = "const x = 1\n";
    await fs.writeFile(filePath, source);
    await fs.writeFile(
      join(directory, "package.json"),
      JSON.stringify({ scripts: { format: "prettier --write ." } }),
    );

    const pi = createFakePi({ cwd: directory, hasUI: false });
    setupHookBridge(pi, makeConfig(directory, [directory], true), {
      cwd: directory,
      registry: [
        makeSpec(
          "npm-script-preference",
          "tool_call",
          join(HOOKS, "pre_tool_use/npm_script_preference.sh"),
          { matcher: /^Bash$/ },
        ),
        await makeFeedbackHook(directory),
      ],
    });

    const blocked = await pi.emitToolCall({
      type: "tool_call",
      toolName: "bash",
      toolCallId: "t1",
      input: { command: "npx prettier --write ." },
    });
    expect(blocked?.block).toBe(true);
    const preflightNotifications = [...pi.notifications];

    const patch = await pi.emitToolResult({
      type: "tool_result",
      toolName: "write",
      toolCallId: "t2",
      input: { path: filePath, content: source },
      content: [{ type: "text", text: "written" }],
      isError: false,
    });
    expect(patch).toBeUndefined();
    expect(existsSync(join(directory, "result-hook-ran"))).toBe(false);
    expect(pi.notifications).toEqual(preflightNotifications);
  });
});
