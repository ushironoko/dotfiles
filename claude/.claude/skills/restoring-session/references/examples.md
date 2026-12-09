# Restoration examples

## Resume after compaction

`[handoff:fix/parser-input] Reject invalid parser input` is open. Its latest snapshot says the parser test passed at `a1b2c3d` and the CLI adapter is unchecked. `git status` shows the same two modified files. Rerun `bun test tests/parser.test.ts`, report the status, then check the adapter.

## Snapshot and checkout disagree

The snapshot lists uncommitted changes, but `git status` is clean and a new commit exists. Report the difference and inspect the commit before continuing. Do not rewrite the snapshot to hide it.

## Missing worktree

The anchor names a worktree path that no longer exists. Report it, list `git worktree list`, and ask where to continue only if the branch is not checked out anywhere.

## No anchor

The branch has no `[handoff:...]` issue. Say there is nothing to restore and proceed with the user's request.
