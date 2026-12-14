import {
  description,
  literal,
  maxLength,
  minLength,
  object,
  pipe,
  string,
  union,
} from "@tskm/core";

export const UpdateGoalParameters = object({
  status: union([literal("complete"), literal("blocked")]),
  evidence: pipe(
    string(),
    minLength(1),
    maxLength(4000),
    description(
      "Final report: evidence for each requirement, or the blocker and what is needed next.",
    ),
  ),
});
