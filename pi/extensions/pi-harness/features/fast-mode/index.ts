import type { CtxLike, ModelLike, PiLike } from "../../lib/pi-like";

const isCodex = (model: ModelLike | undefined): boolean =>
  model?.provider === "openai-codex" && model.api === "openai-codex-responses";

export default function setupFastMode(pi: PiLike): void {
  let enabled = false;
  const setEnabled = (ctx: CtxLike, next: boolean): void => {
    enabled = next;
    if (ctx.hasUI) {
      ctx.ui.setStatus?.("codex-fast", enabled ? "Codex fast" : undefined);
    }
  };

  pi.registerCommand("fast", {
    description: "Toggle Codex priority requests (/fast [on|off])",
    handler: async (args, ctx) => {
      const mode = args.trim().toLowerCase();
      if (mode !== "" && mode !== "on" && mode !== "off") {
        ctx.ui.notify("Usage: /fast [on|off]", "warning");
        return;
      }
      const next = mode === "" ? !enabled : mode === "on";
      if (next && !isCodex(ctx.model)) {
        ctx.ui.notify("Fast mode requires an openai-codex model.", "warning");
        return;
      }
      setEnabled(ctx, next);
      ctx.ui.notify(
        enabled
          ? "Codex fast mode on: requesting priority may use more quota."
          : "Codex fast mode off.",
        "info",
      );
    },
  });

  pi.on("session_start", (_event, ctx) => {
    setEnabled(ctx, isCodex(ctx.model));
  });
  pi.on("model_select", ({ model, previousModel }, ctx) => {
    // Preserve /fast off when switching between Codex models.
    const codex = isCodex(model);
    if (codex !== isCodex(previousModel)) setEnabled(ctx, codex);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    if (enabled) setEnabled(ctx, false);
  });
  pi.on("before_provider_request", ({ payload }, { model }) => {
    if (!enabled || !model || !isCodex(model)) return;
    // The hook exposes the selected model, not the dispatched provider.
    if (
      typeof payload !== "object" ||
      payload === null ||
      !("model" in payload) ||
      payload.model !== model.id
    ) {
      return;
    }
    return { ...payload, service_tier: "priority" };
  });
}
