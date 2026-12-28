import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const fallback =
  "hearth_graph disabled for this session: the project exceeds 100,000 files. Use scoped grep, find and read, or restart Pi in a smaller directory.";

export default function setupHearthGraphGuard(pi: ExtensionAPI) {
  // Let Hearth's own ignore-aware sweep detect the limit. A startup walk would
  // duplicate its work and could count files outside the graph's universe.
  let disabled = false;
  pi.on("tool_result", (event, ctx) => {
    if (
      event.toolName !== "hearth_graph" ||
      !event.isError ||
      !event.content.some(
        (block) =>
          block.type === "text" &&
          /implicit universe exceeds 100,?000 files/i.test(block.text),
      )
    )
      return;
    if (!disabled) {
      disabled = true;
      pi.setActiveTools(
        pi.getActiveTools().filter((name) => name !== "hearth_graph"),
      );
      if (ctx.hasUI) ctx.ui.notify(fallback, "warning");
    }
    return { content: [{ type: "text", text: fallback }] };
  });
  // A second call may already be queued in the same model response.
  pi.on("tool_call", (event) => {
    if (disabled && event.toolName === "hearth_graph")
      return { block: true, reason: fallback };
  });
}
