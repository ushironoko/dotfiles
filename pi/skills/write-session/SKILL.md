---
name: write-session
description: "Save actual task progress, ownership changes, decisions, blockers and verification evidence to existing bit issues. Use before compaction, on pause, after meaningful state changes or when asked to checkpoint. No plan document or parent issue is required."
---

# Save current state

Checkpoint what happened and what is currently true. Do not write a plan file, locate one, copy one into an issue, or maintain a second description of future work. Do not create a planning parent or require an approval ceremony to save progress.

`start-work` declares the current scope. This skill saves changes to that state. `restoring-session` reads it back. Keep the record shorter than the work it supports.

## Locate existing tasks

```bash
git branch --show-current
bit issue list --open --all
```

Find relevant `[task:<branch>#<seq>:<task_id>]` issues from the current branch and worktree; legacy `[task:<branch>:<task_id>]` titles are supported too. Retain each immutable bit issue id. Tasks can stand alone. Read their bodies and latest comments. If an older task lacks Session Info, follow its explicit parent relation or `parent:` field only to recover relevant branch/worktree metadata. Match titles and recorded worktree/parent metadata, not only labels: older children may lack a session label. Do not discard them because the labelled set is nonempty. A legacy parent is not required and does not need updating.

If no tasks exist, report that there is nothing to checkpoint. Use `start-work` only when actual implementation needs a new ownership record. If bit is unavailable, report the persistence gap without claiming a save.

## Save only the delta

Compare the recorded state with the current diff, task status and verified results:

- Update Target Files only when ownership changes. Check all open ownership, including children, before the update. Read the issue immediately before a body update and preserve unrelated or concurrent fields. Immediately after recording added scope, recheck `bit issue list --open --all` and resolve overlap before editing.
- Add `Progress:` for meaningful work not already recorded.
- Add `Decision:` for a non-obvious choice and its reason. Reference evidence rather than copying it.
- Add `Blocker:` for an active obstacle and `Resolved:` when it clears.
- Use `Snapshot <UTC timestamp>:` on the task only when a compact resume point adds information: current state, what is verified, active child ownership, and the first practical resume action.

One relevant task is enough for a session-wide decision; reference it from other tasks only if needed. Do not duplicate the same note in every issue. Do not create a snapshot because a timer expired. If nothing changed, write nothing.

Newly discovered scope belongs in the existing ownership record, not an upfront phase breakdown. Adding a separately owned task is `start-work` work, not a reason to create a plan document.

## Completion

Verify successful work and record actual checks, results and revision or a safe evidence reference before closing. `task_completed` uses the Pi session's cwd, not a Bash command's cwd. Use it only when the session is rooted in the task's worktree and its repository/branch/id mapping selects the retained immutable issue id with no other match. Otherwise close the immutable bit issue id through the local CLI from its repository. In either path, reread that exact issue to verify closure. A zero exit status alone is not enough. Never mark pending work complete to make a checkpoint look clean.

A standalone task is not an orphan merely because it has no parent. Existing legacy parents and old planning documents remain untouched unless explicitly owned by the current task.

## Durable knowledge is separate

The parent must evaluate durable-memory candidates at every checkpoint, but a no-op is valid. Progress, task ids, scope and temporary blockers stay in issues. Only verified lasting facts, constraints, user feedback or stable references belong in project memory.

Use the `project-memory` skill: recall before a parent-only put/remove, skip already represented facts, and never call direct `bit notes` or `git notes` commands. Children return candidates rather than writing them. Memory unavailability does not invalidate a successful issue checkpoint.

## Guardrails and report

Use only local issue operations. Never run relay-backed claim/unclaim/claims/watch/import, PR import, relay serve/sync or relay clones. Do not store secrets, raw transcripts or full diffs. Do not write private repository, company/organization/team/client names, private project identifiers, internal-tool names or infrastructure identifiers into checkpoints or durable instructions. Use neutral aliases and safe evidence references, even when the identifiers relate to this task.

Saving state does not authorize a commit, push, PR, worktree removal or live deployment. Preserve uncommitted work on pause. Never edit Session Info to conceal a branch/worktree mismatch; verify which task owns the work first.

For concurrent edits, reread, merge only the intended delta and retry once. Report unresolved conflicts. Ask only when scope, authorization or session identity cannot be determined from evidence.

Report the changed issue ids and the evidence saved, or a one-line no-op. Do not require confirmation for routine local progress persistence. See [examples](references/examples.md).
