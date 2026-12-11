import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

export const CHILD_EFFORTS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly ThinkingLevel[];

export type ChildEffort = (typeof CHILD_EFFORTS)[number];

export const isChildEffort = (value: unknown): value is ChildEffort =>
  CHILD_EFFORTS.some((level) => level === value);

export const CHILD_EFFORT_GUIDANCE =
  "For each subagent or workflow task, set effort by difficulty regardless of role. Prefer low for lookups, medium for scoped implementation, high for complex debugging, and xhigh for difficult design or review.";
