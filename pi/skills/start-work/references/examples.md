# Start-work examples

## One bounded implementation

The user asks for a parser fix. Inspect the relevant source and existing regression check, then use `worktree_create` for `fix/parser-input`. Record its returned absolute path and continue commands there.

Allocate task id `1` and an unused sequence. Create `[task:fix/parser-input#1:1] Reject invalid parser input` with:

- Session Info: branch, worktree and main repository absolute paths.
- Goal: invalid input returns the documented error.
- Target Files: the parser and its focused regression test.
- Verification: the existing test command and observable expected result.

Retain the returned immutable bit issue id, for example `#42`. There is no parent, plan file or approval stage. Check other open ownership, implement, run the check and inspect the diff. Record the actual command, outcome and revision or safe evidence reference on `#42` before closure.

The original Pi session still has its original cwd; a Bash `cd` does not relocate `task_completed`. If the session is not rooted in the new worktree, close `#42` through the local CLI from its repository and reread it to verify closure. Use `task_completed` only from a session rooted there with a unique id mapping. Preserve the worktree unless the user approves removal.

## Scope discovered during work

The parser fix also needs its public adapter changed. Before editing the adapter, inspect other open issues. If unowned, update the task's Target Files, add one `Target added:` note and immediately recheck other open ownership before editing. If owned elsewhere, leave it alone and continue independent work or report the blocking conflict.

Do not create a future migration document merely because another file became relevant.

## Parallel workers

Declare each actual writer's non-overlapping paths before it starts. For wrapper runners in one Git worktree, run sequentially. For approved sibling worktrees, omit workflow task `cwd`, assign each literal absolute wrapper `--dir`, use disjoint absolute scopes and review their diffs separately.

Use `codex-poc` with managed isolation for competing implementations. The parent judges; no extra aggregation agent or automatic merge is needed.
