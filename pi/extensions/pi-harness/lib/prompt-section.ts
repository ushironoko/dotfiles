import type { AgentStartInjection, BeforeAgentStartEvent } from "./pi-like";

// Returning a full systemPrompt freezes the current tool loadout in the prompt.
// Use Pi's section patches unless another extension already forced a prompt.
export const addPromptSection = (
  event: Pick<BeforeAgentStartEvent, "systemPrompt" | "systemPromptOptions">,
  name: string,
  content: string,
): AgentStartInjection => {
  const options = event.systemPromptOptions;
  if (
    options &&
    options.forceSystemPrompt === undefined &&
    options.sections &&
    typeof options.sections === "object"
  ) {
    Object.assign(options.sections, { [name]: content });
    return {};
  }
  const base = event.systemPrompt?.trimEnd() ?? "";
  return {
    systemPrompt: base.includes(content)
      ? base
      : [base, content].filter(Boolean).join("\n\n"),
  };
};
