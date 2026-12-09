import { describe, expect, test } from "bun:test";
import { mapToolCall } from "../../pi/extensions/pi-harness/lib/tool-map";

describe("mapToolCall workflow", () => {
  test("passes the workflow tool through unchanged", () => {
    const input = {
      stages: [
        {
          mode: "fanout",
          tasks: [{ agentType: "codex-reviewer", task: "review" }],
        },
      ],
    };
    expect(mapToolCall("workflow", input)).toEqual({
      toolName: "workflow",
      toolInput: input,
    });
  });
});
