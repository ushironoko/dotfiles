import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import config from "../../dotfiles.config";
import settings from "../../pi/settings.json";
import { createSymlinkManager } from "../../src/core/symlink-manager";
import { createLogger } from "../../src/utils/logger";

const ROOT = resolve(import.meta.dir, "../..");
const RETIRED_PI_SKILLS = [
  "dig",
  "plan-review",
  "permission-audit-analysis",
  "start-work",
  "smart-compact",
] as const;

describe("Pi skill installation", () => {
  test("installs only the maintained dedicated skills", () => {
    const mapping = config.mappings.find(
      ({ target }) => target === "~/.pi/agent/skills",
    );
    expect(mapping).toEqual({
      source: "./pi/skills",
      target: "~/.pi/agent/skills",
      type: "selective",
      include: ["restoring-session", "write-session", "project-memory"],
    });
    for (const skill of mapping?.include ?? []) {
      expect(existsSync(resolve(ROOT, "pi/skills", skill, "SKILL.md"))).toBe(
        true,
      );
    }
  });

  test("removes retired Pi sources and their documentation references", async () => {
    const readme = await readFile(resolve(ROOT, "pi/README.md"), "utf8");
    for (const skill of RETIRED_PI_SKILLS) {
      expect(existsSync(resolve(ROOT, "pi/skills", skill))).toBe(false);
      expect(readme).not.toMatch(new RegExp(`\\b${skill}\\b`));
    }
  });

  test.each(["rex", "rex-coordination"])(
    "Pi discovers the shared %s skill through its child link",
    async (skill) => {
      const home = await mkdtemp(join(tmpdir(), "pi-rex-skill-"));
      try {
        const dir = join(home, ".pi/agent/skills");
        const target = join(dir, skill);
        const manager = createSymlinkManager(createLogger(false, false));
        for (const mapping of config.mappings.filter(
          ({ target }) => target === `~/.pi/agent/skills/${skill}`,
        )) {
          await manager.createFromMapping({
            ...mapping,
            source: resolve(ROOT, mapping.source),
            target,
          });
        }
        const { skills, diagnostics } = loadSkillsFromDir({
          dir,
          source: "user",
        });
        expect(diagnostics).toEqual([]);
        expect(skills.map(({ name }) => name)).toEqual([skill]);
        expect(await realpath(join(target, "SKILL.md"))).toBe(
          await realpath(
            resolve(ROOT, "claude/.claude/skills", skill, "SKILL.md"),
          ),
        );
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  test("keeps Pi's handoff skills separate from the Claude/Codex versions", () => {
    const mapping = config.mappings.find(
      ({ target }) => target === "~/.agents/skills",
    );
    for (const skill of ["restoring-session", "write-session"]) {
      expect(mapping?.include).toContain(skill);
      expect(
        existsSync(resolve(ROOT, "claude/.claude/skills", skill, "SKILL.md")),
      ).toBe(true);
    }
    expect(settings.skills).toContain("!/Users/ushironoko/.agents/skills/**");
  });
});
