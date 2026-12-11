/**
 * tskm source-of-truth for the workflow tool's parameter schema.
 *
 * Compiled ahead-of-time by scripts/gen-pi-schemas.ts into
 * pi/extensions/pi-harness/features/workflow/parameters.generated.ts. See
 * pi/schemas/subagent.ts for the passthrough / optional-outermost conventions.
 *
 * Limit constants come from the workflow plan validator (the single source
 * that also enforces them at runtime).
 */
import {
  array,
  boolean,
  description,
  literal,
  maxLength,
  object,
  optional,
  pipe,
  string,
  union,
} from "@tskm/core";
import {
  MAX_STAGE_TASKS,
  MAX_WORKFLOW_STAGES,
  MAX_WORKFLOW_TASKS,
} from "../extensions/pi-harness/features/workflow/plan";
import { TaskEffort } from "./effort";

const passthrough = { rest: "passthrough" } as const;

const WorkflowTaskParameters = object(
  {
    agentType: pipe(
      string(),
      description(
        "Agent to run (e.g. a subagent definition name, or codex-reviewer / codex-runner / codex-poc)",
      ),
    ),
    task: pipe(string(), description("Task delegated to the agent")),
    effort: TaskEffort,
    cwd: optional(
      pipe(
        string(),
        description("Working directory (not allowed with isolation)"),
      ),
    ),
    isolation: optional(
      pipe(
        literal("worktree"),
        description(
          "Provision an isolated linked worktree as the task cwd (required for codex-poc)",
        ),
      ),
    ),
    readOnly: optional(
      pipe(
        boolean(),
        description(
          "Restrict the child to the read tool; the task must carry a validated transport-safe snapshot path",
        ),
      ),
    ),
    writeScope: optional(
      pipe(
        array(string()),
        description(
          "Paths this task may write; required and pairwise disjoint for parallel codex-runner tasks",
        ),
      ),
    ),
  },
  passthrough,
);

const WorkflowStageParameters = object(
  {
    name: optional(pipe(string(), description("Stage label for the report"))),
    mode: union([literal("fanout"), literal("single")]),
    tasks: pipe(
      array(WorkflowTaskParameters),
      maxLength(MAX_STAGE_TASKS),
      description("Tasks in this stage"),
    ),
  },
  passthrough,
);

export const WorkflowParameters = object(
  {
    stages: pipe(
      array(WorkflowStageParameters),
      maxLength(MAX_WORKFLOW_STAGES),
      description(
        `Stages executed sequentially; at most ${MAX_WORKFLOW_TASKS} tasks in total`,
      ),
    ),
  },
  passthrough,
);
