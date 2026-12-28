import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import setupHearthGraphGuard from "../../pi/extensions/pi-harness/features/hearth-graph-guard";
import { createSdkExtensionRunner } from "./sdk-extension-runner";

const limit = "Graph build failed: implicit universe exceeds 100000 files";

const setup = async () => {
  const selections: string[][] = [];
  const warnings: string[] = [];
  const { runner, errors } = await createSdkExtensionRunner(
    [
      (pi) =>
        setupHearthGraphGuard({
          ...pi,
          getActiveTools: () =>
            selections.at(-1) ?? [
              "read",
              "hearth_graph",
              "grep",
              "memory_recall",
            ],
          setActiveTools: (names) => {
            selections.push(names);
          },
        }),
    ],
    tmpdir(),
  );
  runner.setUIContext(
    {
      ...runner.getUIContext(),
      notify: (message) => {
        warnings.push(message);
      },
    },
    "tui",
  );
  const result = (toolName: string, text: string, isError = true) =>
    runner.emitToolResult({
      type: "tool_result",
      toolName,
      toolCallId: "1",
      input: {},
      details: undefined,
      isError,
      content: [{ type: "text", text }],
    });
  const call = (toolName: string) =>
    runner.emitToolCall({
      type: "tool_call",
      toolName,
      toolCallId: "2",
      input: {},
    });
  return { selections, warnings, errors, result, call };
};

test("a native universe overflow disables only graph queries and explains the fallback once", async () => {
  const sdk = await setup();
  const patch = await sdk.result("hearth_graph", limit);
  expect(patch?.isError).toBe(true);
  expect(patch?.content).toEqual([
    {
      type: "text",
      text: expect.stringContaining("scoped grep, find and read"),
    },
  ]);
  expect(await sdk.call("hearth_graph")).toMatchObject({ block: true });
  expect(await sdk.call("grep")).toBeUndefined();
  await sdk.result("hearth_graph", limit);
  expect(sdk.selections).toEqual([["read", "grep", "memory_recall"]]);
  expect(sdk.warnings).toHaveLength(1);
  expect(sdk.errors).toEqual([]);
});

test("normal graph results, unrelated errors and other tools do not disable the graph", async () => {
  const sdk = await setup();
  expect(await sdk.result("grep", limit)).toBeUndefined();
  expect(await sdk.result("hearth_graph", limit, false)).toBeUndefined();
  expect(await sdk.result("hearth_graph", "unknown module")).toBeUndefined();
  expect(await sdk.call("hearth_graph")).toBeUndefined();
  expect(sdk.selections).toEqual([]);
  expect(sdk.warnings).toEqual([]);
  expect(sdk.errors).toEqual([]);
});
