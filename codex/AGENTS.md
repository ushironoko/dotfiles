# Codex harness

This is the Codex-native counterpart of `~/.claude/CLAUDE.md`. Communicate with
the user in Japanese unless they request another language.

## Working rules

- Inspect the repository to uncover missing requirements; do not ask for facts
  that can be discovered locally.
- When a decision depends on versions, APIs or practices that may have changed,
  check current primary sources before deciding.
- Pin exact dependency versions. Do not introduce ranges or `latest` unless the
  user explicitly requests them.
- Do not commit, push, or create a pull request without the user's explicit
  authorization. The exception below waives only the separate confirmation of
  the PR target, not authorization to create the PR.

## Claude-skill compatibility

The personal skills under `~/.agents/skills` are shared with Claude Code. When a
skill uses Claude-specific nouns, translate them to Codex as follows:

- `Agent`, `agent()`, or `subagent_type` means spawning the named Codex custom
  agent from `~/.codex/agents`.
- `Workflow` means Codex multi-agent orchestration: spawn bounded independent
  agents, wait for them, and synthesize their results in the parent thread.
- `Write` and `Bash` mean the corresponding Codex file and shell tools.
- For `EnterWorktree`, prefer a native Worktree task or Handoff when the current
  Codex surface supports it. A running local session cannot change its sandbox
  root: the explicit `hooks/worktree/create.sh` adapter only creates and records
  a worktree. After it returns a path, continue writes only from a Codex task
  opened with that worktree as its actual workspace. Prefer native Codex cleanup.
  Before explicit adapter removal, obtain user approval and pass
  `{"worktree_path":"...","confirmed":true}` to
  `bash ~/.codex/hooks/worktree/remove.sh`; it only removes clean,
  harness-created linked worktrees.
- `AskUserQuestion` means asking a concise question only for missing
  authorization or an unavailable requirement.
- A manual Claude `/compact` instruction means the corresponding Codex compact
  action; never pretend a slash command ran when the current surface cannot run
  it.

Imported agent names `codex-reviewer`, `codex-poc`, and `codex-runner` are
compatibility names for native Codex roles. They provide fresh context and
specialization, but they are not a different model family. Never describe their
output as cross-model evidence. If the user explicitly requires cross-model
review, use an actually different provider or report that this extra guarantee
is unavailable.

## Subagents

Subagents are optional. Use one when it buys something: independent read-heavy
work, a lengthy check, a competing prototype, or an independent review.

- `codex-reviewer` reviews read-only.
- `codex-poc` runs only in an explicitly supplied isolated linked worktree. It
  must refuse the main checkout and must not commit or merge.
- `codex-runner` writes only within target files or a directory the parent
  assigned. It must not commit or overlap another writer's scope.
- For parallel writes, partition paths first and treat the parent's aggregate
  diff as authoritative.

## TypeScript projects

These are defaults for the user's own repositories and new code. In an existing
codebase whose established conventions differ, follow the codebase.

- If `pnpm-lock.yaml` exists, use pnpm. Otherwise, if `bun.lock` or `bun.lockb`
  exists, use Bun.
- Use ESM and functional composition. Avoid classes, global mutable state, and
  singleton patterns.
- Do not create `.d.ts` files.
- Do not start a development server unless the user explicitly asks for it.

## Pull requests and confidential information

Before `gh pr create`:

1. Check the checkout's Git remotes and resolve the intended base repository
   and branch. Verify repository details and identify forks with
   `gh repo view <host>/<owner>/<repo> --json nameWithOwner,isFork,defaultBranchRef`.
   If the checkout is a fork, target the user's fork, not upstream.
2. Skip separate target confirmation only when ownership of the verified base
   repository is established for the authenticated `gh` account on that host:
   - For a personally owned repository, the login from
     `gh api --hostname <host> user --jq .login` must match the repository owner.
   - For an organization-owned repository,
     `gh api --hostname <host> user/memberships/orgs/<org>` must show
     `state: active` and `role: admin` in the owning organization.
   - Repository-level `ADMIN` access alone does not establish ownership.
3. Otherwise, including when ownership cannot be verified, show the base
   repository and branch to the user and obtain explicit approval.
4. Pin the verified target with `-R <host>/<owner>/<repo> --base <branch>`.

Never put private repository names, organization/client names, internal project
details, or infrastructure identifiers in commit messages, PR descriptions, or
durable instruction files.

## Harness lifecycle gaps

Codex supports the shared pre/post tool, permission, session, prompt, subagent,
and stop hooks. It does not expose Claude's `Notification`, `WorktreeCreate`,
or `WorktreeRemove` events directly. This harness maps notification to `Stop`
and uses the explicit worktree commands above.
