import { isAbsolute, resolve } from "node:path";
import { isChildEffort, type ChildEffort } from "../child-runs/effort";
import { MAX_CHILD_RUNS_PER_INVOCATION } from "../child-runs/limits";

export const MAX_WORKFLOW_STAGES = 8;
export const MAX_STAGE_TASKS = MAX_CHILD_RUNS_PER_INVOCATION;
export const MAX_WORKFLOW_TASKS = MAX_CHILD_RUNS_PER_INVOCATION;

export interface WorkflowTaskPlan {
  agentType: string;
  task: string;
  cwd?: string;
  effort?: ChildEffort;
  isolation?: "worktree";
  readOnly?: boolean;
  writeScope?: string[];
}

export interface WorkflowStagePlan {
  name?: string;
  mode: "fanout" | "single";
  tasks: WorkflowTaskPlan[];
}

export type WorkflowPlanValidation =
  | { ok: true; stages: WorkflowStagePlan[] }
  | { ok: false; errors: string[] };

const GLOB_CHARS = /[*?[{]/;

/**
 * Lexically normalize a literal path prefix so that different spellings of the
 * same directory compare equal: drop empty segments (from "//") and "."
 * segments, preserving a leading "/" for absolute paths. ".." is intentionally
 * NOT resolved here — validateTask rejects it up front, since lexical ".."
 * resolution is unsound under symlinks.
 */
const normalizeLiteralPrefix = (prefix: string): string => {
  const absolute = prefix.startsWith("/");
  const segments = prefix
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
  const joined = segments.join("/");
  return absolute ? `/${joined}` : joined;
};

/**
 * Longest literal directory prefix of a glob-ish scope entry. "" means the
 * entry can match anywhere under its cwd (e.g. "*.ts").
 */
export const scopeRoot = (entry: string, cwd?: string): string => {
  const match = GLOB_CHARS.exec(entry);
  const literal = match === null ? entry : entry.slice(0, match.index);
  const cut =
    match === null ? literal : literal.slice(0, literal.lastIndexOf("/") + 1);
  // Parse only the declaration as a glob: a canonical cwd may contain '[' etc.
  const root = normalizeLiteralPrefix(cut);
  return cwd === undefined ? root : resolve(cwd, root);
};

const hasDotDotSegment = (entry: string): boolean =>
  entry.split("/").includes("..");

export const scopesOverlap = (
  a: string,
  b: string,
  cwdA?: string,
  cwdB?: string,
): boolean => {
  // Compare case-folded: on a case-insensitive volume `src/A` and `src/a` are
  // the same directory, so parallel runners scoped to them WOULD collide. Folding
  // over-detects on a case-sensitive volume, but over-rejection is the safe
  // direction for a write-disjointness guard (a corrupt tree is worse).
  const rootA = scopeRoot(a, cwdA).toLowerCase();
  const rootB = scopeRoot(b, cwdB).toLowerCase();
  if (rootA === "" || rootB === "" || rootA === "/" || rootB === "/") {
    return true;
  }
  return (
    rootA === rootB ||
    rootA.startsWith(`${rootB}/`) ||
    rootB.startsWith(`${rootA}/`)
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isNonEmptyStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.every((entry) => typeof entry === "string" && entry.trim() !== "");

interface TaskValidation {
  task?: WorkflowTaskPlan;
  errors: string[];
}

const validateTask = (value: unknown, label: string): TaskValidation => {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return { errors: [`${label}: must be an object`] };
  }

  let taskText: string | undefined;
  if (typeof value.task !== "string" || value.task.trim() === "") {
    errors.push(`${label}.task: must be a non-empty string`);
  } else {
    taskText = value.task;
  }

  let agentType: string | undefined;
  if (typeof value.agentType !== "string" || value.agentType.trim() === "") {
    errors.push(`${label}.agentType: must be a non-empty string`);
  } else {
    ({ agentType } = value);
  }

  let effort: ChildEffort | undefined;
  if (value.effort !== undefined) {
    if (isChildEffort(value.effort)) ({ effort } = value);
    else errors.push(`${label}.effort: invalid reasoning effort`);
  }

  let cwd: string | undefined;
  if (value.cwd !== undefined) {
    if (typeof value.cwd !== "string" || value.cwd === "") {
      errors.push(`${label}.cwd: must be a non-empty string`);
    } else {
      ({ cwd } = value);
    }
  }

  let isolation: "worktree" | undefined;
  if (value.isolation !== undefined) {
    if (value.isolation !== "worktree") {
      errors.push(`${label}.isolation: must be "worktree" when present`);
    } else {
      isolation = "worktree";
    }
  }

  let readOnly: boolean | undefined;
  if (value.readOnly !== undefined) {
    if (typeof value.readOnly !== "boolean") {
      errors.push(`${label}.readOnly: must be a boolean when present`);
    } else {
      ({ readOnly } = value);
    }
  }

  let writeScope: string[] | undefined;
  if (value.writeScope !== undefined) {
    if (!isNonEmptyStringArray(value.writeScope)) {
      errors.push(`${label}.writeScope: must be an array of non-empty strings`);
    } else if (value.writeScope.some(hasDotDotSegment)) {
      // Reject rather than lexically resolve: "packages/a/../b" can escape its
      // apparent root under a symlink, so overlap checks on a resolved path
      // would be unsound (review finding).
      errors.push(
        `${label}.writeScope: entries must not contain ".." segments`,
      );
    } else {
      ({ writeScope } = value);
    }
  }

  if (agentType === "codex-poc" && isolation !== "worktree") {
    errors.push(`${label}: codex-poc requires isolation "worktree"`);
  }
  if (isolation === "worktree" && cwd !== undefined) {
    errors.push(
      `${label}: cwd cannot be combined with isolation "worktree" (the engine assigns the created worktree as cwd)`,
    );
  }

  if (errors.length > 0 || agentType === undefined || taskText === undefined) {
    return { errors };
  }
  return {
    task: {
      agentType,
      task: taskText,
      ...(effort === undefined ? {} : { effort }),
      ...(cwd === undefined ? {} : { cwd }),
      ...(isolation === undefined ? {} : { isolation }),
      ...(readOnly === undefined ? {} : { readOnly }),
      ...(writeScope === undefined ? {} : { writeScope }),
    },
    errors,
  };
};

export const validateRunnerScopes = (
  tasks: WorkflowTaskPlan[],
  label: string,
  errors: string[],
  canonicalCwds?: readonly (string | undefined)[],
): void => {
  const runners = tasks
    .map((task, index) => ({ task, index }))
    .filter(({ task }) => task.agentType === "codex-runner");
  if (runners.length < 2) return;

  for (const { task, index } of runners) {
    if (task.writeScope === undefined || task.writeScope.length === 0) {
      errors.push(
        `${label}.tasks[${index}]: parallel codex-runner tasks require a non-empty writeScope`,
      );
    }
  }

  const scoped = runners.filter(
    ({ task }) => task.writeScope !== undefined && task.writeScope.length > 0,
  );
  const styles = new Set(
    scoped.flatMap(({ task }) =>
      (task.writeScope ?? []).map((entry) =>
        isAbsolute(entry) ? "absolute" : "relative",
      ),
    ),
  );
  if (styles.size > 1) {
    errors.push(
      `${label}: codex-runner writeScope entries mix absolute and relative paths; use one style so overlap can be checked`,
    );
    return;
  }

  for (let i = 0; i < scoped.length; i += 1) {
    for (let j = i + 1; j < scoped.length; j += 1) {
      const left = scoped[i];
      const right = scoped[j];
      const cwdA = canonicalCwds?.[left.index];
      const cwdB = canonicalCwds?.[right.index];
      if (canonicalCwds === undefined) {
        // Only runtime can compare relative scopes across different bases.
        // Keep the conservative plan check for engine-assigned worktrees.
        if (
          styles.has("relative") &&
          left.task.cwd !== right.task.cwd &&
          left.task.isolation === undefined &&
          right.task.isolation === undefined
        ) {
          continue;
        }
      } else if (cwdA === undefined || cwdB === undefined) {
        // Worktree paths become available only after stage provisioning.
        continue;
      }
      for (const a of left.task.writeScope ?? []) {
        for (const b of right.task.writeScope ?? []) {
          if (scopesOverlap(a, b, cwdA, cwdB)) {
            errors.push(
              `${label}: codex-runner writeScope overlap between tasks[${left.index}] "${a}" and tasks[${right.index}] "${b}"`,
            );
          }
        }
      }
    }
  }
};

export const validateWorkflowPlan = (
  input: unknown,
): WorkflowPlanValidation => {
  const errors: string[] = [];
  if (!isRecord(input) || !Array.isArray(input.stages)) {
    return { ok: false, errors: ["stages: must be an array of stages"] };
  }
  if (input.stages.length === 0) {
    return { ok: false, errors: ["stages: must contain at least 1 stage"] };
  }
  if (input.stages.length > MAX_WORKFLOW_STAGES) {
    return {
      ok: false,
      errors: [
        `stages: must contain at most ${MAX_WORKFLOW_STAGES} stages (got ${input.stages.length})`,
      ],
    };
  }

  const totalTaskCount = input.stages.reduce(
    (total, stage) =>
      total +
      (isRecord(stage) && Array.isArray(stage.tasks) ? stage.tasks.length : 0),
    0,
  );
  if (totalTaskCount > MAX_WORKFLOW_TASKS) {
    errors.push(
      `stages: must contain at most ${MAX_WORKFLOW_TASKS} tasks in total (got ${totalTaskCount})`,
    );
  }

  const stages: WorkflowStagePlan[] = [];
  input.stages.forEach((stageValue, stageIndex) => {
    const label = `stages[${stageIndex}]`;
    if (!isRecord(stageValue)) {
      errors.push(`${label}: must be an object`);
      return;
    }

    const { mode } = stageValue;
    if (mode !== "fanout" && mode !== "single") {
      errors.push(`${label}.mode: must be "fanout" or "single"`);
      return;
    }

    let name: string | undefined;
    if (stageValue.name !== undefined) {
      if (typeof stageValue.name !== "string") {
        errors.push(`${label}.name: must be a string`);
      } else {
        ({ name } = stageValue);
      }
    }

    const rawTasks = stageValue.tasks;
    if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
      errors.push(`${label}.tasks: must contain at least 1 task`);
      return;
    }
    if (mode === "single" && rawTasks.length !== 1) {
      errors.push(
        `${label}: single stage must contain exactly 1 task (got ${rawTasks.length})`,
      );
      return;
    }
    if (rawTasks.length > MAX_STAGE_TASKS) {
      errors.push(
        `${label}.tasks: must contain at most ${MAX_STAGE_TASKS} tasks (got ${rawTasks.length})`,
      );
      return;
    }

    const tasks: WorkflowTaskPlan[] = [];
    let taskErrors = false;
    rawTasks.forEach((taskValue, taskIndex) => {
      const validated = validateTask(taskValue, `${label}.tasks[${taskIndex}]`);
      errors.push(...validated.errors);
      if (validated.task === undefined) taskErrors = true;
      else tasks.push(validated.task);
    });
    if (taskErrors) return;

    validateRunnerScopes(tasks, label, errors);

    stages.push({
      ...(name === undefined ? {} : { name }),
      mode,
      tasks,
    });
  });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, stages };
};
