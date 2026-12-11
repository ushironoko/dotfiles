import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseAgentMarkdown, type AgentDefinition } from "../../lib/agent-md";
import type { CtxLike, PiLike } from "../../lib/pi-like";
import { capText } from "./spawn";

const loadAgents = (dir: string): AgentDefinition[] => {
  if (!existsSync(dir)) return [];

  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const agents: AgentDefinition[] = [];
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    if (!entry.name.endsWith(".md")) continue;
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;

    try {
      const agent = parseAgentMarkdown(
        readFileSync(join(dir, entry.name), "utf8"),
      );
      if (agent === undefined) continue;
      if (agent.name === "scout" || agent.name === "codex-reviewer") {
        const readers = ["read", "grep", "find", "ls", "hearth_graph"];
        const tools =
          agent.tools?.filter((name) => readers.includes(name)) ?? readers;
        // An empty --tools list would fall back to the default writable profile.
        if (tools.length > 0) agents.push({ ...agent, tools });
      } else {
        agents.push(agent);
      }
    } catch {
      // Ignore unreadable or malformed agent files during discovery.
    }
  }
  return agents;
};

export const loadSessionAgents = (
  dir: string,
  pi: PiLike,
  ctx: CtxLike,
): AgentDefinition[] => {
  const parent = ctx.model;
  const model =
    parent?.provider && parent.id
      ? `${parent.provider}/${parent.id}`
      : undefined;
  const thinking = model === undefined ? undefined : pi.getThinkingLevel();
  return loadAgents(dir).map((agent) =>
    agent.model === undefined ? { ...agent, model, thinking } : agent,
  );
};

const findAgent = (
  agents: AgentDefinition[],
  name: string,
): AgentDefinition => {
  const agent = agents.find((candidate) => candidate.name === name);
  if (agent !== undefined) return agent;
  const available = agents.map((candidate) => candidate.name).join(", ");
  throw new Error(
    capText(
      `Unknown agent: "${name}". Available agents: ${available || "none"}.`,
    ),
  );
};

export { findAgent, loadAgents };
