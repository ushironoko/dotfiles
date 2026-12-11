import { description, optional, picklist, pipe } from "@tskm/core";
import { CHILD_EFFORTS } from "../extensions/pi-harness/features/child-runs/effort";

export const TaskEffort = optional(
  pipe(
    picklist(CHILD_EFFORTS),
    description("Reasoning effort for this task. Choose by difficulty."),
  ),
);
