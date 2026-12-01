---
name: start-work
description: "Begin non-trivial implementation with worktree isolation and lightweight file ownership. Use for features, bug fixes, refactors, new branches, worktrees or parallel work. No plan document, plan mode or planning parent issue is required."
---

# Start work

Declare ownership, then implement a verifiable change. Do not write a separate plan, search for one, mirror it into an issue, or require plan-mode approval. Do not replace the removed document with a long upfront task breakdown.

Keep only the goal, current scope, task identity and acceptance evidence needed to work safely. Pure investigation and trivial edits do not need an implementation worktree or a new issue hierarchy.

## Local-only coordination

Use local `bit issue init/create/list/view/update/close/reopen/comment/search` operations. Never use relay/network operations: `bit issue claim/unclaim/claims/watch/import`, `bit pr import`, `bit relay serve/sync` or `bit clone relay+*`. Do not use direct `bit notes` or `git notes`; durable memory is separate.

If bit is missing or fails, report that cross-session coordination is unavailable. Continue safe independent work; do not pretend overlap detection succeeded.

## Locate the work

```bash
git branch --show-current
bit issue list --open --all
```

Read matching task issues and their comments before starting new work. Use `restoring-session` when the branch already has relevant work. Tasks without a parent are normal. A legacy `[plan:...]` issue is optional historical context, not a prerequisite or a document to regenerate.

For new non-trivial writes, use Claude Code's managed `EnterWorktree` lifecycle with a named branch. Its hooks create the worktree. Continue from the returned absolute path. Existing owned worktrees can be reused when they match the task. Codex users follow the worktree adapter and workspace rules in `~/.codex/AGENTS.md` instead.

Install dependencies from the lockfile with the repository's package manager. Use Bun for `bun.lock` or `bun.lockb`, and pnpm for `pnpm-lock.yaml`. Do not update versions merely to start work.

## Declare the current write scope

Allocate a stable compatibility id unique among the branch's issues, such as `work-<session-token>-<counter>`. Do not use a freshly recreated native task number as the canonical identity. Native task-list UI is optional, not a reason to create or renumber tasks. Count open and closed issues to avoid reusing an id or sequence number:

```bash
bit issue list --all --label "session:<branch-name>"
```

Create one standalone issue for that unit. Create separate tasks only for independently owned work; do not enumerate hypothetical future phases. No parent or `parent:` field is required.

```bash
bit issue create \
  --title "[task:<branch-name>#<seq>:<task_id>] <subject>" \
  --label "session:<branch-name>" \
  --body "$(cat <<'BODY'
## Session Info
- branch: <branch-name>
- worktree: <absolute-worktree-path>
- main repo: <absolute-main-repo-path>

## Goal
<one sentence describing the observable result>

## Target Files
- path/to/file.ts (modify|create|delete)

## Verification
<the relevant behavioral check or expected observable result>
BODY
)"
```

Keep the immutable bit issue id returned by creation: it is the identity used for updates and closure. This is an ownership record, not a plan. Keep unknown future scope out of it; add scope when the work reveals it.

## Check overlap

Run `bit issue list --open --all` immediately after declaration, before expanding scope and before completion. Include nested tasks; a label filter must not hide another writer. Read other sessions' relevant Target Files. Compare writes, not only branch names; check creation collisions too.

For overlap, leave the other session's paths untouched and continue the independent part. Read your issue immediately before updating its body, preserve concurrent edits, and add `Excluded:` or `Target added:` only when the scope changes. Recheck other open ownership immediately after recording added scope and resolve any overlap before editing it. Ask only when no safe useful work remains or authorization is missing.

Partition known scopes before parallel writers start. The latest task body is authoritative for ownership; comments record actual progress and decisions, not a second plan.

## Work and checkpoint

Implement directly in small verifiable units. Use `write-session` for meaningful changes in actual state, before compaction or on pause. Do not synchronize any external document or scan the latest file in a planning directory.

Use `restoring-session` to recover existing task identities, worktree, scope, decisions and evidence. Do not recreate completed work or require a parent issue. Treat inherited claims as evidence to verify against the current artifact.

At checkpoints and completion, evaluate lasting knowledge separately from progress. Use the host's existing durable-memory mechanism when available, without inventing another store or copying transcripts. Ownership and current status stay in issues.

## Complete

Verify the actual result and inspect the aggregate diff. Before closing, record the actual checks, outcomes and revision or a safe evidence reference on the exact bit issue id. Close that id through the local CLI, then `bit issue view <id>` to verify its closed state. A successful close command or child exit alone is not enough.

Do not recreate a native task, rename an issue, or call `TaskUpdate(..., completed)` merely to drive bit closure. Existing completion hooks match branch plus task id and may affect multiple issues when ids collide. If no completion hook was launched, use direct exact-id closure. If a legacy TaskCompleted hook already started, first establish that its execution finished, reread the exact issue, and close it only if still open. If execution status is unknown, leave the issue open and report the pending state; do not race it with manual fallback. A legacy adapter may run only when its execution repository/branch and sole selected immutable issue id match the target. Codex follows the same identity and postcondition rules in `~/.codex/AGENTS.md`.

Close only completed work. There is no mandatory planning parent to close. Preserve legacy issues and historical documents unless the task explicitly owns them.

Do not invoke worktree removal until the user explicitly approves and the worktree is clean. Preserve uncommitted work, do not use force-removal as cleanup, and follow the host's managed lifecycle. Commits, pushes, PRs and merges retain their separate authorization rules.

## Delegate deliberately

The parent owns synthesis and judgment. Every fan-out retains the Codex baseline unless the user explicitly opts out:

- `codex-reviewer` for findings and verification; start with one reviewer unless distinct risks justify more.
- `codex-poc` with `isolation: "worktree"` for competing implementations.
- `codex-runner` for explicit write scopes. One wrapper write-mode process per Git worktree; serialize shared-checkout writers or use distinct approved worktrees.

All delegated Codex CLI launches use `~/.claude/hooks/lib/codex-stage.sh` without `-m`. Native Codex agents must not nest another CLI. Claude-family agents are optional additions, not a substitute baseline. Same-family fresh context is not cross-model coverage; state what was actually obtained.

Workflow scripts are executable orchestration, not prose planning documents. See [workflow templates](references/multi-model-workflows.md) only when delegation is useful, and [examples](references/examples.md) for lightweight ownership.
