import { describe, expect, test } from "bun:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import config from "../../dotfiles.config";
import { createSymlinkManager } from "../../src/core/symlink-manager";
import { createLogger } from "../../src/utils/logger";

const ROOT = resolve(import.meta.dir, "../..");

describe("portable engineering skill deployment", () => {
  test("keeps engineering in Claude only and preserves runtime state", async () => {
    const home = await mkdtemp(join(tmpdir(), "engineering-deploy-"));
    const manager = createSymlinkManager(createLogger(false, false));
    const targets = [
      "~/.claude",
      "~/.agents/skills",
      "~/.pi/agent/skills",
      "~/.pi/agent/skills/engineering",
    ];
    const mappingTargets = new Set(targets);
    const source = resolve(ROOT, "claude/.claude/skills/engineering");
    try {
      for (const parent of [".claude", ".agents", ".pi/agent"]) {
        const unrelated =
          parent === ".claude" ? "unrelated" : "skills/unrelated";
        await mkdir(join(home, parent, unrelated), { recursive: true });
        await writeFile(join(home, parent, "settings.json"), "local state");
        await writeFile(
          join(home, parent, unrelated, "SKILL.md"),
          "unrelated skill",
        );
      }
      for (const mapping of config.mappings.filter(({ target }) =>
        mappingTargets.has(target),
      )) {
        await manager.createFromMapping({
          ...mapping,
          source: resolve(ROOT, mapping.source),
          target: join(home, mapping.target.slice(2)),
          ...(mapping.target === "~/.claude" ? { include: ["skills"] } : {}),
        });
      }
      for (const parent of [".claude", ".agents", ".pi/agent"]) {
        const parentStat = await lstat(join(home, parent));
        expect(parentStat.isSymbolicLink()).toBe(false);
        expect(
          await readFile(join(home, parent, "settings.json"), "utf8"),
        ).toBe("local state");
        const unrelated =
          parent === ".claude" ? "unrelated" : "skills/unrelated";
        expect(
          await readFile(join(home, parent, unrelated, "SKILL.md"), "utf8"),
        ).toBe("unrelated skill");
      }
      await expect(
        lstat(join(home, ".agents/skills/engineering")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        lstat(join(home, ".pi/agent/skills/engineering")),
      ).rejects.toMatchObject({ code: "ENOENT" });
      const skill = join(home, ".claude", "skills/engineering");
      expect(await realpath(skill)).toBe(source);
      expect(await readFile(join(skill, "SKILL.md"), "utf8")).toBe(
        await readFile(join(source, "SKILL.md"), "utf8"),
      );
      for (const name of [
        "investigation",
        "build",
        "measurement",
        "verification",
        "sources",
      ]) {
        const reference = await readFile(
          join(skill, `references/${name}.md`),
          "utf8",
        );
        expect(reference.length).toBeGreaterThan(0);
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
