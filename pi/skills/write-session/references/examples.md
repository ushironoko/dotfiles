# Checkpoint examples

## Useful progress

Standalone issue `#42` owns a parser and its test. The regression now passes, but the public adapter has not been checked. Add one `Progress:` note with a safe command form or evidence reference, outcome, revision and remaining gap. Redact private identifiers rather than copying a raw command or path. No parent issue is needed.

If scope changed, reread the body, check all other open owners including children, and update Target Files. Recheck open ownership immediately after the update and resolve overlap before editing.

## No changes

The latest note already contains the current result, scope and blocker. A second checkpoint writes nothing. Elapsed time alone does not justify another snapshot.

## Pause with uncommitted work

Refer to the worktree already recorded in Session Info instead of copying its absolute path. Save a sanitized diff summary, safe evidence references for what passed, active child ownership and the first practical resume action. Preserve the files. Do not create a WIP commit, plan document or new parent just to pause.

## Verified completion

The task is finished but its issue is open. First record actual checks, outcomes and revision or safe evidence. Use `task_completed` only if the Pi session itself is rooted in that task's worktree and the id matches uniquely. Otherwise close the recorded immutable bit issue id through the local CLI from its repository. Reread that exact issue to verify its closed state; never close a different branch's same-numbered task.

## Legacy records

A prior session linked its task to a `[plan:...]` parent. Save current progress on the task. Do not compare that parent with any external file, regenerate its Plan section or require a migration before continuing.

Lasting verified knowledge can be evaluated separately through project-memory. Temporary progress stays in the issue.
