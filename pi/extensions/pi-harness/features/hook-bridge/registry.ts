import type { HarnessPaths } from "../../lib/paths";

export interface BridgeHookSpec {
  id: string;
  stage: "tool_call" | "tool_result" | "before_agent_start";
  matcher?: RegExp;
  script: string;
  timeoutMs: number;
  maxOutputBytes: number;
  requiresTrust?: boolean;
}

export const buildRegistry = (_paths: HarnessPaths): BridgeHookSpec[] => [];
