// Run in Node: Pi uses Node's child_process advanced serialization, not Bun IPC.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const entry = fileURLToPath(
  new URL("../../../pi/extensions/hearth-tools/index.ts", import.meta.url),
);
const { setupHearthTools, HEARTH_OVERRIDE_TOOL_NAMES } =
  await jiti.import(entry);
const { requestHearthHost, spawnAgent } = await jiti.import(
  "../../../pi/extensions/pi-harness/features/subagent/spawn.ts",
);
const handlers = new Map();
const tools = new Map();
const pi = {
  events: createEventBus(),
  on(event, handler) {
    if (!handlers.has(event)) handlers.set(event, []);
    handlers.get(event).push(handler);
  },
  registerCommand() {},
  registerTool(tool) {
    tools.set(tool.name, tool);
  },
  getAllTools() {
    return [...new Set([...HEARTH_OVERRIDE_TOOL_NAMES, ...tools.keys()])].map(
      (name) => ({
        name,
        sourceInfo: tools.has(name)
          ? { path: entry, source: "extension" }
          : { source: "builtin" },
      }),
    );
  },
  getActiveTools: () => [],
  setActiveTools() {},
};
const scenario = process.argv.at(2);
if (scenario === "drop" || scenario === "denied") {
  const { connectEngine } = await import("@hearthdev/napi/shared.mjs");
  const client = connectEngine();
  if (scenario === "drop") {
    await client.runTool("beginLocalBash", {});
    await writeFile("shared.txt", "dropped");
    process.exit(0); // no endLocalBash message
  }
  for (const method of ["write", "edit", "beginLocalBash", "hearth_graph"]) {
    await assert.rejects(client.runTool(method, {}), { code: "permission" });
  }
  client.close();
  process.exit(0);
}
const cwd = scenario ? process.cwd() : await mkdtemp(join(tmpdir(), "pi-ipc-"));
const ctx = {
  cwd,
  isProjectTrusted: () => false,
  sessionManager: {
    getSessionId: () => "test",
    getSessionFile: () => undefined,
  },
};
const emit = async (event) => {
  for (const handler of handlers.get(event) ?? []) await handler({}, ctx);
};
const run = (name, params) =>
  tools.get(name).execute("test", params, undefined, undefined, ctx);
const edit = (path, oldText) =>
  run("edit", { path, edits: [{ oldText, newText: oldText.toUpperCase() }] });
let engine;
await setupHearthTools(pi, {
  getAgentDir: () => cwd,
  createSettings: () => ({
    getShellPath() {},
    getShellCommandPrefix() {},
    getImageAutoResize: () => false,
  }),
  async loadModule() {
    assert.equal(
      scenario,
      undefined,
      "shared children must not load the addon",
    );
    const { HearthEngine } = await import("@hearthdev/napi");
    return {
      HearthEngine: class extends HearthEngine {
        constructor(options) {
          super({ ...options, enableOptimizer: false });
          engine = this;
        }
      },
    };
  },
});
if (scenario === "bash") {
  const operations = {
    async exec() {
      await writeFile("shared.txt", "from local bash");
      return { exitCode: 0 };
    },
  };
  pi.events.emit("pi-harness:bash-sandbox-provider", {
    sandboxedOperations: operations,
    userOperations: operations,
    attach() {},
  });
}
await emit("session_start");
try {
  if (scenario) {
    assert.equal(engine, undefined, "child must not construct a file engine");
    if (scenario === "bash") {
      await run("bash", { command: "sandbox probe" });
    } else if (scenario === "other-root") {
      await run("write", { path: "shared.txt", content: "separate" });
    } else if (scenario === "read") {
      assert.deepEqual([...tools.keys()], ["read"]);
      const result = await run("read", { path: "shared.txt" });
      assert.equal(result.content[0].text.trim(), "alpha beta");
    } else {
      const files = await run("find", { pattern: "*.txt" });
      assert.ok(files.content[0].text.includes("shared.txt"));
      const matches = await run("grep", { pattern: "alpha", glob: "*.txt" });
      assert.ok(matches.content[0].text.includes("alpha"));
      await run("hearth_graph", { operation: "status" });
      await edit("alias.txt", "alpha");
    }
  } else {
    const path = join(cwd, "shared.txt");
    await writeFile(path, "alpha beta");
    await symlink("shared.txt", join(cwd, "alias.txt"));
    assert.equal(requestHearthHost(pi, [["read"], ["unknown"]]), undefined);
    const launch = async (name, profile, childCwd = cwd) => {
      const hearth = requestHearthHost(pi, [profile]);
      assert.ok(hearth);
      const result = await spawnAgent(
        { name, tools: profile, systemPrompt: "" },
        "test",
        {
          cwd: childCwd,
          hearth,
          spawnFn(_command, _args, options) {
            const child = spawn(process.execPath, [process.argv[1], name], {
              ...options,
              timeout: 10000,
            });
            if (name === "edit") {
              // Queue a parent edit as soon as the child submits its transaction.
              child.on("message", (message) => {
                if (message.name === "edit")
                  parentEdit = edit("shared.txt", "beta");
              });
            }
            return child;
          },
        },
      );
      assert.equal(result.failed, false, result.stderr);
    };
    assert.equal(engine.read({ path }).cacheHit, false);
    await writeFile(path, "outside"); // trusted warm hit must still see alpha beta
    await launch("read", ["read"]);
    await launch("denied", ["read"]);
    await writeFile(path, "alpha beta");
    let parentEdit;
    await launch("edit", ["read", "edit", "find", "grep", "hearth_graph"]);
    assert.ok(parentEdit);
    await parentEdit;
    assert.equal(await readFile(path, "utf8"), "ALPHA BETA");
    assert.equal(engine.read({ path }).content, "ALPHA BETA");
    const other = await mkdtemp(join(cwd, "other-"));
    await launch("other-root", ["write"], other);
    assert.equal(await readFile(join(other, "shared.txt"), "utf8"), "separate");
    assert.equal(await readFile(path, "utf8"), "ALPHA BETA");
    await launch("bash", ["bash"]);
    assert.equal(engine.read({ path }).content, "from local bash");
    await launch("drop", ["bash"]);
    const afterDisconnect = await run("read", { path });
    assert.equal(afterDisconnect.content[0].text.trim(), "dropped");
  }
} finally {
  await emit("session_shutdown");
  if (!scenario) await rm(cwd, { recursive: true, force: true });
}
