---
name: start-work
description: "Begin non-trivial implementation with worktree isolation and lightweight file ownership. Use for features, bug fixes, refactors, new branches, worktrees or parallel work. No plan document, plan mode or planning parent issue is required."
---

# Start work

Declare ownership, then implement a verifiable change. Do not write a separate plan, search for one, mirror it into an issue, or require plan-mode approval. Do not replace the removed document with a long upfront task breakdown.

Keep only the goal, current scope, task identity and acceptance evidence needed to work safely. Pure investigation and trivial edits do not need an implementation worktree or a new issue hierarchy.

## Local-only coordination

Use local `bit issue init/create/list/view/update/close/reopen/comment/search` operations. Never use relay/network operations: `bit issue claim/unclaim/claims/watch/import`, `bit pr import`, `bit relay serve/sync` or `bit clone relay+*`. Do not use direct `bit notes` or `git notes`; project memory is separate.

If bit is missing or fails, report that cross-session coordination is unavailable. Continue safe independent work; do not pretend overlap detection succeeded.

## Locate the work

```bash
git branch --show-current
bit issue list --open --all
```

Read matching task issues and their comments before starting new work. Use `restoring-session` when the branch already has relevant work. Tasks without a parent are normal. A legacy `[plan:...]` issue is optional historical context, not a prerequisite or a document to regenerate.

For new non-trivial writes, use `worktree_create` with a named branch. Continue commands from its returned absolute path. Do not run raw worktree-management commands instead of the managed tools. Existing owned worktrees can be reused when they match the task.

Install dependencies from the lockfile with the repository's package manager. Use Bun for `bun.lock` or `bun.lockb`, and pnpm for `pnpm-lock.yaml`. Do not update versions merely to start work.

## Declare the current write scope

Assign a stable task id unused among this branch's issues. Existing ids are retained on resume; a new id can use `work-<session-token>-<counter>`. Keep the immutable bit issue id returned by creation for updates and closure. Count open and closed issues to avoid reusing an id or sequence number:

```bash
bit issue list --all --label "session:<branch-name>"
```

Create one standalone issue for the current unit of work. Create separate tasks only for independently owned work; do not enumerate hypothetical future phases. No parent or `parent:` field is required.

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

This is an ownership record, not a plan. Keep unknown future scope out of it; add scope when the work reveals it.

## Check overlap

Run `bit issue list --open --all` immediately after declaration, before expanding scope and before completion. Include nested tasks; a label filter must not hide another writer. Read other sessions' relevant Target Files. Compare writes, not only branch names; check creation collisions too.

For overlap, leave the other session's paths untouched and continue the independent part. Read your issue immediately before updating its body, preserve concurrent edits, and add `Excluded:` or `Target added:` only when the scope changes. Recheck other open ownership immediately after recording added scope and resolve any overlap before editing it. Ask only when no safe useful work remains or authorization is missing.

Partition known scopes before parallel writers start. The latest task body is authoritative for ownership; comments record actual progress and decisions, not a second plan.

## Work and checkpoint

Implement directly in small verifiable units. Use `write-session` for meaningful changes in actual state, before compaction or on pause. Do not synchronize any external document or scan the latest file in a planning directory.

Use `restoring-session` to recover existing task ids, worktree, scope, decisions and evidence. Do not recreate completed work or require a parent issue. Treat inherited claims as evidence to verify against the current artifact.

Project-memory startup recall is feature-owned. Do not repeat it here. Evaluate lasting knowledge at checkpoints and completion, using the `project-memory` skill and structured tools when available. Progress and ownership stay in issues; memory is not a task store. Children never write durable memory.

## Complete

Verify the actual result and inspect the aggregate diff. Before closing, record actual checks, outcomes and revision or a safe evidence reference on the exact bit issue id.

`worktree_create` does not change the Pi session's cwd. Running Bash commands from its returned path does not move `task_completed` into that worktree either. Use `task_completed` only when the Pi session itself is rooted in the task's worktree and its repository/branch/task-id mapping selects exactly the retained immutable issue id, with no other match. Otherwise close the recorded immutable issue id through the local CLI from its repository, without invoking a completion adapter against the wrong branch. In either path, reread the exact issue and verify it is closed. A successful command or child exit alone is not enough.

Close only completed work. There is no mandatory planning parent to close. Preserve legacy issues and historical documents unless the task explicitly owns them.

Keep the worktree unless removal is authorized. `worktree_remove` requires explicit user approval, `confirmed: true`, a clean harness-created linked worktree and the returned absolute path. Never remove it merely because the task ended. Commits, pushes, PRs and merges retain their separate authorization rules.

## Delegate deliberately

The parent owns synthesis and judgment. Use background `subagent` / `workflow` completion, not polling. Every fan-out retains the Codex baseline unless the user explicitly opts out:

- `codex-reviewer` for findings and verification; start with one reviewer unless distinct risks justify more.
- `codex-poc` with `isolation: "worktree"` for competing implementations.
- `codex-runner` for explicit write scopes. One wrapper write-mode process per Git worktree; serialize shared-checkout writers or use distinct approved worktrees and disjoint absolute scopes.

A workflow task's `cwd` must remain inside the workflow root. For an approved pre-created sibling worktree, omit task `cwd` and assign its literal absolute wrapper `--dir` in the brief. This is target assignment, not filesystem confinement. Review each resulting worktree diff separately.

All delegated Codex CLI launches use `~/.claude/hooks/lib/codex-stage.sh` without `-m`. Native Codex agents must not nest another CLI. Claude-family agents are optional additions, not a substitute baseline. Same-family fresh context is not cross-model coverage; state what was actually obtained.

A `workflow` plan is an executable tool argument, not a prose planning document. Its validator, isolation and scope contracts remain. See [workflow templates](references/multi-model-workflows.md) only when delegation is useful, and [examples](references/examples.md) for lightweight ownership.
