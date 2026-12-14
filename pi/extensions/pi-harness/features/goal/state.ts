import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export const STATE = "pi-harness/goal/v1";
export const PROMPT = "pi-harness/goal-prompt";
export const MAX_CONTINUATIONS = 20;
export const USAGE =
  "/goal [--tokens N] [--time 30m] [--verify] <objective> | pause | resume | clear | history";

export interface Goal {
  id: string;
  objective: string;
  status: "active" | "paused" | "blocked" | "budget_limited" | "complete";
  verify: boolean;
  tokens: number;
  tokenLimit?: number;
  elapsedMs: number;
  timeLimitMs?: number;
  continuations: number;
  note: string;
}

const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

const isGoal = (data: unknown): data is Goal => {
  if (!data || typeof data !== "object") return false;
  const g: Partial<Goal> = data;
  return (
    typeof g.id === "string" &&
    typeof g.objective === "string" &&
    g.objective.length > 0 &&
    g.objective.length <= 4000 &&
    typeof g.verify === "boolean" &&
    typeof g.note === "string" &&
    ["active", "paused", "blocked", "budget_limited", "complete"].includes(
      g.status ?? "",
    ) &&
    [g.tokens, g.elapsedMs, g.continuations].every(
      (n) => n === 0 || positive(n),
    ) &&
    (g.tokenLimit === undefined || positive(g.tokenLimit)) &&
    (g.timeLimitMs === undefined ||
      (positive(g.timeLimitMs) && g.timeLimitMs <= 2147483647))
  );
};

// A null entry clears the selection without erasing history. Never fall back to
// an older objective if the last entry is corrupt or belongs to another branch.
export const readGoals = (branch: SessionEntry[]) => {
  const history = new Map<string, Goal>();
  let current: Goal | undefined;
  for (const entry of branch) {
    if (entry.type !== "custom" || entry.customType !== STATE) continue;
    current = isGoal(entry.data) ? entry.data : undefined;
    if (current) history.set(current.id, current);
  }
  return { current, history: [...history.values()] };
};

const durationUnits: Record<string, number> = { s: 1000, m: 60000, h: 3600000 };
export const parseGoal = (args: string) => {
  const resume = /^resume(?:\s|$)/.test(args);
  let text = resume ? args.slice(6).trimStart() : args;
  const limits: Pick<Goal, "tokenLimit" | "timeLimitMs"> = {};
  let verify = false;
  while (text.startsWith("--")) {
    const [flag, value] = text.split(/\s+/, 2);
    text = text.slice(flag.length).trimStart();
    if (flag === "--") break;
    if (flag === "--verify" && !resume && !verify) {
      verify = true;
      continue;
    }
    if (
      flag === "--tokens" &&
      limits.tokenLimit === undefined &&
      /^\d+$/.test(value) &&
      positive(Number(value))
    ) {
      limits.tokenLimit = Number(value);
    } else if (
      flag === "--time" &&
      limits.timeLimitMs === undefined &&
      /^\d+[smh]$/.test(value)
    ) {
      const ms = Number(value.slice(0, -1)) * durationUnits[value.slice(-1)];
      if (!positive(ms) || ms > 2147483647)
        throw new Error(
          "Time must be positive and fit a 32-bit millisecond timer.",
        );
      limits.timeLimitMs = ms;
    } else throw new Error(USAGE);
    text = text.slice(value.length).trimStart();
  }
  if (resume ? text : !text || text.length > 4000) throw new Error(USAGE);
  return { resume, objective: text, verify, limits };
};

export const exhausted = (g: Goal) => {
  if (g.tokenLimit !== undefined && g.tokens >= g.tokenLimit)
    return "Token limit reached";
  if (g.timeLimitMs !== undefined && g.elapsedMs >= g.timeLimitMs)
    return "Time limit reached";
};

export const progress = (g: Goal) => {
  const tokens = `${g.tokens}${g.tokenLimit ? `/${g.tokenLimit}` : ""} tokens`;
  const time = `${Math.floor(g.elapsedMs / 1000)}${g.timeLimitMs ? `/${g.timeLimitMs / 1000}` : ""}s`;
  return `Goal: ${g.status}${g.verify ? " (verify)" : ""} · ${g.continuations}/${MAX_CONTINUATIONS} auto · ${tokens} · ${time}`;
};
