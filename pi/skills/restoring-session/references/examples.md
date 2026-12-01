# Restoration examples

## Standalone task after restart

The current branch has open `[task:fix/parser-input#1:7] Reject invalid parser input`. Its body records the worktree and Target Files; comments contain a passing regression command and an unchecked adapter boundary.

Read the issue and comments, inspect the recorded worktree and diff, adopt task id `7` unchanged and continue the remaining check. Do not create a parent or a plan file. Missing `parent:` is normal.

## Legacy parent-linked task

An older task has `parent: #12` and lacks Session Info. Read parent `#12` for the worktree and branch metadata. Adopt the task's existing id, verify the actual files and continue. A missing Plan section does not block restoration, and the old document is not regenerated.

Tasks can have different sequence numbers from their parent. Select them by branch, worktree and explicit links, not by assuming all issues share one sequence.

## Closed work only

No open task matches. Read a bounded recent set of closed tasks for this branch and report what finished. Do not resurrect tasks, search the newest planning file or turn a legacy open parent into invented pending work.

## Repeated restoration

A task written by another harness has id `t_abc`. Pi adopts `t_abc` verbatim. A second restoration keeps the same id and issue; it creates no duplicate task or relinking comment.

## Ambiguous identity

The issue points to a worktree that no longer exists. Report the mismatch and inspect local Git/worktree evidence. Do not silently create or switch workspaces, change Session Info or remove files. Ask only if the correct ownership cannot be established safely.
