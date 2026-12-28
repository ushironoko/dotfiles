import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadProjectContextFiles } from "@earendil-works/pi-coding-agent";
import config from "../../dotfiles.config";
import settings from "../../pi/settings.json";
import { loadAgents } from "../../pi/extensions/pi-harness/features/subagent/loader";
import { resolvePaths } from "../../pi/extensions/pi-harness/lib/paths";

describe("Pi native deployment", () => {
  test("loads personal instructions as context and keeps Pi's dynamic tools and rules", async () => {
    const mapping = config.mappings.find(
      ({ target }) => target === "~/.pi/agent/AGENTS.md",
    );
    if (!mapping) throw new Error("Missing Pi prompt");
    expect(mapping.source).toBe("./pi/instructions.md");
    expect(
      config.mappings.some(({ target }) => target === "~/.pi/agent/SYSTEM.md"),
    ).toBe(false);
    expect(settings.defaultTools).toEqual(["+grep", "+find", "+ls"]);
    const home = await mkdtemp(join(tmpdir(), "pi-prompt-"));
    try {
      const agentDir = join(home, ".pi/agent");
      await mkdir(agentDir, { recursive: true });
      await symlink(
        resolve(import.meta.dir, "../..", mapping.source),
        join(agentDir, "AGENTS.md"),
      );
      const [global] = loadProjectContextFiles({ cwd: home, agentDir });
      expect(global?.content).toContain("Japanese");
      expect(global?.content).toContain(
        "commit, push, create a PR or remove a worktree without explicit user approval",
      );
      expect(global?.content).toContain("Use `$TMPDIR` for temporary files");
      expect(global?.content).toContain("skip `hearth_graph`");
      expect(global?.content).toContain("zsh -c");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test("deploys native agents without replacing personal definitions", async () => {
    const mapping = config.mappings.find(
      ({ target }) => target === "~/.pi/agent/agents",
    );
    if (!mapping) throw new Error("Missing Pi agents");
    expect(mapping.type).toBe("selective");
    expect(mapping.include).toEqual([
      "codex-poc.md",
      "codex-reviewer.md",
      "codex-runner.md",
    ]);
    const home = await mkdtemp(join(tmpdir(), "pi-agents-"));
    try {
      const dir = resolvePaths(home).piAgentsDir;
      expect(dir).toBe(join(home, ".pi/agent/agents"));
      await mkdir(dir, { recursive: true });
      for (const file of mapping.include ?? []) {
        await symlink(
          resolve(import.meta.dir, "../..", mapping.source, file),
          join(dir, file),
        );
      }
      const agents = loadAgents(dir);
      expect(agents).toHaveLength(3);
      for (const agent of agents) {
        expect(agent.systemPrompt).not.toMatch(
          /codex-stage|bash_escalated|codex exec/,
        );
        expect(agent.model).toBeUndefined();
        expect(agent.tools).not.toContain("bash_escalated");
        expect(agent.tools?.includes("write")).toBe(
          agent.name !== "codex-reviewer",
        );
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
