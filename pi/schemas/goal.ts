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
  status: union([
    literal("complete"),
    literal("blocked"),
    literal("pause"),
    literal("resume"),
  ]),
  evidence: pipe(
    string(),
    minLength(1),
    maxLength(4000),
    description(
      "Completion evidence, blocker, temporary pause reason and condition for resuming, or what now allows resumption.",
    ),
  ),
});
