# Codex harness

This directory is the versioned Codex counterpart of `claude/.claude`.
`dotfiles.config.ts` installs each durable component separately so Codex's
runtime databases, plugin cache, bundled skills, and generated rules remain
untouched.

| Source                      | Installed location             |
| --------------------------- | ------------------------------ |
| `config.toml`               | `~/.codex/config.toml`         |
| `AGENTS.md`                 | `~/.codex/AGENTS.md`           |
| `agents/`                   | `~/.codex/agents/`             |
| `hooks.json`                | `~/.codex/hooks.json`          |
| `hooks/`                    | `~/.codex/hooks/`              |
| `rules/harness.rules`       | `~/.codex/rules/harness.rules` |
| `../claude/.claude/skills/` | `~/.agents/skills/`            |

The three directory rows are installed as selective child links, so existing
custom agents, hooks, and skills with other names can coexist. Preview the
deployment with `bun run src/index.ts install -d` before applying it.

## Skills and hooks

The managed personal skills are `html-to-svg`, `write-session`,
`restoring-session` and `rex-coordination`. Claude Code, Codex and Pi share
`rex-coordination` to find a remote agent and check its state without sending
input. On an explicit send request, it pastes the entire message into the
verified pane, submits it and checks the result. Independently installed
skills are left alone.

Bit issues serve only as handoff anchors (`write-session` /
`restoring-session`). The `bit_command_policy.sh` hook and `harness.rules` keep
relay, import and clone operations blocked so issue data stays local.

`bash ~/.codex/hooks/worktree/create.sh` cannot move an already-running CLI/local session
into the returned path. Continue in a native Codex Worktree task or reopen that
path as the workspace. After user approval, pass
`{"worktree_path":"...","confirmed":true}` on stdin to
`bash ~/.codex/hooks/worktree/remove.sh`. Removal requires a
harness-owned marker in the shared Git directory, and a clean worktree.

## Agent synchronization

The three maintained `codex-*` bridge agents are converted to native Codex roles so
they do not recursively invoke another Codex process. Their names remain stable
for existing skills.

```bash
bun run sync:codex-agents
bun run check:codex-agents
bun run check:codex-rules
```

After installing or changing command hooks, review and trust their current hash
with `/hooks` in Codex CLI or the Hooks screen in the app. Do not bypass hook
trust persistently.
