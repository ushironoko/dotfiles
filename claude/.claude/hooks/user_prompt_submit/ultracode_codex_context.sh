#!/usr/bin/env bash
# UserPromptSubmit hook: when the prompt opts into ultracode, or the Pi bridge's
# persistent auto-injection is enabled, deterministically inject the cross-model
# mandate so workflow authoring cannot miss it. Silent (exit 0, no output) when
# inactive or on machines where codex is absent or unauthenticated.
set -euo pipefail

INPUT=$(cat)
# Field name differs across harness builds (.prompt / .user_prompt); malformed
# JSON must stay silent (exit 0), matching the documented contract.
PROMPT=$(printf '%s' "$INPUT" | jq -r '.prompt // .user_prompt // empty' 2>/dev/null | tr '[:upper:]' '[:lower:]') || exit 0

case $PROMPT in
  *ultracode*|*"ultra code"*) ;;
  *)
    # Only pi-harness supplies this trusted path. Direct Claude hook execution
    # therefore keeps the original keyword-only activation behavior.
    ULTRACODE_CONFIG="${PI_HARNESS_LOCAL_CONFIG_FILE:-}"
    [ -n "$ULTRACODE_CONFIG" ] && [ -r "$ULTRACODE_CONFIG" ] || exit 0
    jq -se 'length == 1 and (.[0] | type == "object") and (.[0].ultracode.autoInjectContext == true)' "$ULTRACODE_CONFIG" >/dev/null 2>&1 || exit 0
    ;;
esac

# codex is installed via bun; the hook shell may lack that PATH entry.
command -v codex >/dev/null 2>&1 || {
  [ -x "$HOME/.bun/bin/codex" ] && export PATH="$HOME/.bun/bin:$PATH" || exit 0
}

# Auth preflight, cached for 1h so repeated ultracode prompts stay fast.
AUTH_CACHE="${TMPDIR:-/tmp}/codex_auth_ok.$(id -u)"
if [ ! -f "$AUTH_CACHE" ] || [ -n "$(find "$AUTH_CACHE" -mmin +60 2>/dev/null)" ]; then
  codex login status >/dev/null 2>&1 || exit 0
  touch "$AUTH_CACHE"
fi

CTX='Codex CLI is installed and authenticated on this machine. In ultracode workflows, EVERY fan-out subagent defaults to codex (a non-Claude model family) to counter single-model-family blind spots: (1) read-only review/verification fan-outs use agentType "codex-reviewer"; (2) competing isolated-worktree implementation phases use agentType "codex-poc" spawned with isolation "worktree"; (3) write-capable parallel workers use agentType "codex-runner" (codex-stage.sh run, full access from a directory you place them in — the main checkout or a subdirectory, no isolated-worktree requirement; you own their write-scope partitioning; the wrapper permits one write-mode process per Git worktree, so serialize shared-checkout runners or use separate worktrees for parallel writes; --dir sets cwd, not filesystem confinement). Claude subagents are permitted ONLY as optional additions (+α) that you (the main Claude orchestrator) add at your own discretion — never as the mandatory baseline roster; you still orchestrate, synthesize, and judge yourself. All codex calls go through ~/.claude/hooks/lib/codex-stage.sh (auth preflight, timeout, memories off, full access with history writes forbidden; never pass -m). Workflow script templates: ~/.claude/skills/start-work/references/multi-model-workflows.md. If the user explicitly opts out of codex, add the comment "// codex-skip" to the workflow script.'

jq -n --arg ctx "$CTX" '{
  hookSpecificOutput: {
    hookEventName: "UserPromptSubmit",
    additionalContext: $ctx
  }
}'
