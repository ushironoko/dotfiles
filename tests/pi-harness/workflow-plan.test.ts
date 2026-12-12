import { describe, expect, test } from "bun:test";
import {
  MAX_WORKFLOW_STAGES,
  MAX_WORKFLOW_TASKS,
  scopeRoot,
  scopesOverlap,
  validateWorkflowPlan,
} from "../../pi/extensions/pi-harness/features/workflow/plan";

const reviewerTask = (task = "review the diff") => ({
  agentType: "codex-reviewer",
  task,
});

const runnerTask = (writeScope?: string[], task = "write module") => ({
  agentType: "codex-runner",
  task,
  ...(writeScope === undefined ? {} : { writeScope }),
});

const fanout = (
  tasks: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) => ({ mode: "fanout", tasks, ...extra });

const plan = (stages: Record<string, unknown>[]) => ({ stages });

const expectErrors = (input: unknown, ...fragments: string[]): string[] => {
  const result = validateWorkflowPlan(input);
  if (result.ok) {
    throw new Error("Expected validation to fail but it passed");
  }
  for (const fragment of fragments) {
    expect(result.errors.join("\n")).toContain(fragment);
  }
  return result.errors;
};

const expectValid = (input: unknown) => {
  const result = validateWorkflowPlan(input);
  if (!result.ok) {
    throw new Error(`Expected valid plan, got: ${result.errors.join("; ")}`);
  }
  return result.stages;
};

describe("scopeRoot", () => {
  test.each([
    ["packages/a/**", "packages/a"],
    ["packages/a/*", "packages/a"],
    ["packages/a", "packages/a"],
    ["packages/a/", "packages/a"],
    ["src/**/*.ts", "src"],
    ["*.ts", ""],
    ["/abs/path/**", "/abs/path"],
    // Lexical normalization: "./" prefix and "//" collapse to the same root.
    ["./src/**", "src"],
    ["src//x/**", "src/x"],
    ["././src/**", "src"],
    ["/abs//path/**", "/abs/path"],
  ])("scopeRoot(%j) === %j", (entry, expected) => {
    expect(scopeRoot(entry)).toBe(expected);
  });
});

describe("scopesOverlap", () => {
  test.each([
    ["packages/a/**", "packages/a/**", true],
    ["packages/a/**", "packages/a/sub/**", true],
    ["packages/a/**", "packages/b/**", false],
    // Segment boundary: "packages/a" must not swallow "packages/ab".
    ["packages/a/**", "packages/ab/**", false],
    // A root-wide glob overlaps everything.
    ["*.ts", "packages/a/**", true],
    ["/repo/a/**", "/repo/a/x.ts", true],
    ["/repo/a/**", "/repo/b/**", false],
    // Path aliasing must not defeat the disjointness check.
    ["src/**", "./src/**", true],
    ["src//x/**", "src/x/**", true],
    ["./packages/a/**", "packages/a/sub/**", true],
    // Case-folded: on a case-insensitive volume these are the same directory,
    // so they must be treated as overlapping (conservative over-detection).
    ["src/A/**", "src/a/**", true],
    ["packages/A/**", "packages/a/sub/**", true],
    // Case folding must not make genuinely-distinct siblings collide.
    ["packages/a/**", "packages/B/**", false],
  ])("scopesOverlap(%j, %j) === %j", (a, b, expected) => {
    expect(scopesOverlap(a, b)).toBe(expected);
  });
});

describe("validateWorkflowPlan structure", () => {
  test("accepts a minimal fan-out stage of codex reviewers", () => {
    const stages = expectValid(
      plan([fanout([reviewerTask(), reviewerTask("second lens")])]),
    );
    expect(stages).toHaveLength(1);
    expect(stages[0]?.tasks).toHaveLength(2);
  });

  test.each([
    [undefined],
    [null],
    ["stages"],
    [{}],
    [{ stages: [] }],
    [{ stages: "not-an-array" }],
  ])("rejects a plan without stages: %j", (input) => {
    expectErrors(input, "stages");
  });

  test("rejects more than the stage cap", () => {
    const stages = Array.from({ length: MAX_WORKFLOW_STAGES + 1 }, () =>
      fanout([reviewerTask()]),
    );
    expectErrors(plan(stages), `${MAX_WORKFLOW_STAGES}`);
  });

  test("accepts more than 30 tasks in one fan-out stage", () => {
    const tasks = Array.from({ length: 33 }, (_, index) =>
      reviewerTask(`lens ${index}`),
    );
    const stages = expectValid(plan([fanout(tasks)]));
    expect(stages[0]?.tasks).toHaveLength(33);
  });

  test("rejects more tasks than the per-stage cap", () => {
    const tasks = Array.from({ length: 65 }, () => reviewerTask());
    expect(expectErrors(plan([fanout(tasks)]))).toContain(
      "stages[0].tasks: must contain at most 64 tasks (got 65)",
    );
  });

  test("rejects more tasks than the whole-workflow persistence cap", () => {
    const first = Array.from({ length: 33 }, (_, index) =>
      reviewerTask(`first ${index}`),
    );
    const second = Array.from(
      { length: MAX_WORKFLOW_TASKS - first.length + 1 },
      (_, index) => reviewerTask(`second ${index}`),
    );
    expectErrors(
      plan([fanout(first), fanout(second)]),
      `${MAX_WORKFLOW_TASKS} tasks in total`,
    );
  });

  test("rejects an unknown stage mode", () => {
    expectErrors(
      plan([{ mode: "sequential", tasks: [reviewerTask()] }]),
      "stages[0].mode",
    );
  });

  test("rejects a single stage holding more than one task", () => {
    expectErrors(
      plan([{ mode: "single", tasks: [reviewerTask(), reviewerTask()] }]),
      "stages[0]",
      "exactly 1 task",
    );
  });

  test("rejects a stage without tasks", () => {
    expectErrors(plan([fanout([])]), "stages[0].tasks");
  });

  test("rejects an empty task text", () => {
    expectErrors(plan([fanout([reviewerTask("")])]), "stages[0].tasks[0]");
  });

  test("rejects a non-worktree isolation value", () => {
    expectErrors(
      plan([fanout([{ ...reviewerTask(), isolation: "container" }])]),
      "stages[0].tasks[0]",
      "worktree",
    );
  });

  test("collects every violation instead of stopping at the first", () => {
    const errors = expectErrors(
      plan([
        { mode: "single", tasks: [reviewerTask(), reviewerTask()] },
        fanout([{ agentType: "codex-poc", task: "poc" }]),
      ]),
      "stages[0]",
      "stages[1]",
    );
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });
});

describe("agentType", () => {
  test("requires agentType on fan-out tasks", () => {
    expectErrors(plan([fanout([{ task: "review this" }])]), "agentType");
  });

  test("requires agentType on single tasks", () => {
    expectErrors(
      plan([{ mode: "single", tasks: [{ task: "judge" }] }]),
      "agentType",
    );
  });

  test("accepts non-codex agents without any opt-out", () => {
    expectValid(
      plan([
        fanout([
          { agentType: "claude", task: "review" },
          { agentType: "custom-reviewer", task: "review" },
        ]),
      ]),
    );
  });
});

describe("codex-poc isolation", () => {
  test("rejects codex-poc without isolation worktree", () => {
    expectErrors(
      plan([fanout([{ agentType: "codex-poc", task: "build poc" }])]),
      "codex-poc",
      "worktree",
    );
  });

  test("accepts codex-poc paired with isolation worktree", () => {
    expectValid(
      plan([
        fanout([
          { agentType: "codex-poc", task: "build poc", isolation: "worktree" },
        ]),
      ]),
    );
  });

  test("rejects cwd combined with isolation worktree", () => {
    expectErrors(
      plan([
        fanout([
          {
            agentType: "codex-poc",
            task: "build poc",
            isolation: "worktree",
            cwd: "/somewhere",
          },
        ]),
      ]),
      "cwd",
    );
  });
});

describe("codex-runner writeScope", () => {
  test("a single runner needs no writeScope", () => {
    expectValid(plan([fanout([runnerTask(), reviewerTask()])]));
  });

  test("parallel runners must each declare a writeScope", () => {
    expectErrors(
      plan([fanout([runnerTask(["packages/a/**"]), runnerTask()])]),
      "writeScope",
    );
  });

  test("parallel runners with an empty writeScope array are rejected", () => {
    expectErrors(
      plan([fanout([runnerTask(["packages/a/**"]), runnerTask([])])]),
      "writeScope",
    );
  });

  test("rejects overlapping writeScopes across parallel runners", () => {
    expectErrors(
      plan([
        fanout([
          runnerTask(["packages/a/**"]),
          runnerTask(["packages/a/sub/**"]),
        ]),
      ]),
      "overlap",
    );
  });

  test("rejects identical writeScopes across parallel runners", () => {
    expectErrors(
      plan([
        fanout([runnerTask(["packages/a/**"]), runnerTask(["packages/a/**"])]),
      ]),
      "overlap",
    );
  });

  test("accepts disjoint writeScopes across parallel runners", () => {
    expectValid(
      plan([
        fanout([runnerTask(["packages/a/**"]), runnerTask(["packages/b/**"])]),
      ]),
    );
  });

  test("absolute scopes and worktree assignments stay comparable before cwd resolution", () => {
    expectErrors(
      plan([
        fanout([
          { ...runnerTask(["/**"]), cwd: "/repo/a" },
          { ...runnerTask(["/repo/src/a.ts"]), cwd: "/repo/b" },
        ]),
        fanout([
          { ...runnerTask(["src/**"]), isolation: "worktree" },
          { ...runnerTask(["src/a.ts"]), cwd: "/repo/b" },
        ]),
      ]),
      "stages[0]: codex-runner writeScope overlap",
      "stages[1]: codex-runner writeScope overlap",
    );
  });

  test("rejects a mix of absolute and relative writeScopes", () => {
    expectErrors(
      plan([
        fanout([
          runnerTask(["/repo/packages/a/**"]),
          runnerTask(["packages/b/**"]),
        ]),
      ]),
      "absolute",
    );
  });

  test("detects overlap between aliased writeScope spellings", () => {
    // "./packages/a/**" and "packages/a/**" are the same directory: parallel
    // runners writing there would corrupt the tree, so this must be rejected.
    expectErrors(
      plan([
        fanout([
          runnerTask(["./packages/a/**"]),
          runnerTask(["packages/a/**"]),
        ]),
      ]),
      "overlap",
    );
  });

  test('rejects writeScope entries containing ".." segments', () => {
    expectErrors(
      plan([
        fanout([
          runnerTask(["packages/a/../b/**"]),
          runnerTask(["packages/c/**"]),
        ]),
      ]),
      '".." segments',
    );
  });

  test("runners in different stages never conflict", () => {
    expectValid(
      plan([
        fanout([runnerTask(["packages/a/**"]), reviewerTask()]),
        fanout([runnerTask(["packages/a/**"]), reviewerTask()]),
      ]),
    );
  });
});
