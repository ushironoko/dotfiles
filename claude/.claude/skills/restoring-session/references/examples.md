# Restoration examples

## Standalone task after restart

The current branch has open `[task:fix/parser-input#1:7] Reject invalid parser input`. Its body records the worktree and Target Files; comments contain a passing regression command and an unchecked adapter boundary.

Read the issue and comments and inspect the recorded worktree and diff. Missing `parent:` is normal. Keep the immutable issue id and existing compatibility id `7`. Continue from the bit record; do not create a native task, rename the issue, create a parent or write a plan file. If another open issue uses a native task's new numeric id, that collision cannot redirect exact-issue closure.

Codex retains its stable compatibility id instead of renaming it to a transient agent id.

## Legacy parent-linked task

An older task has `parent: #12` and lacks Session Info. Read parent `#12` for the worktree and branch metadata. Restore task identity using the host's rules, verify the actual files and continue. A missing Plan section does not block restoration, and the old document is not regenerated.

Tasks can have different sequence numbers from their parent. Select them by branch, worktree and explicit links, not by assuming all issues share one sequence.

## Closed work only

No open task matches. Read a bounded recent set of closed tasks for this branch and report what finished. Do not resurrect tasks, search the newest planning file or turn a legacy open parent into invented pending work.

## Repeated restoration

The bit issue and compatibility id already exist. Reuse them even if the native task list is empty. An existing native task can be shown when its mapping is unique, but restoration never requires creating, renumbering or relinking it.

## Ambiguous identity

The issue points to a worktree that no longer exists. Report the mismatch and inspect local Git/worktree evidence. Do not silently create or switch workspaces, change Session Info or remove files. Ask only if the correct ownership cannot be established safely.
