# Start-work examples

## One bounded implementation

The user asks for a parser fix. Inspect the relevant source and regression check, then use the host's managed worktree lifecycle for `fix/parser-input`.

Choose an unused compatibility id such as `work-a7c2-1` and create `[task:fix/parser-input#1:work-a7c2-1] Reject invalid parser input`. Retain its returned immutable bit issue id, for example `#42`. Record:

- Session Info: branch, worktree and main repository absolute paths.
- Goal: invalid input returns the documented error.
- Target Files: the parser and its focused regression test.
- Verification: the existing test command and observable expected result.

There is no parent, plan file or approval stage. Check other open ownership, implement, run the check and inspect the diff. Add the actual command, outcome and revision or safe evidence reference to `#42`, close that exact issue through the local CLI and reread its state. No native task creation, renumbering or completion hook is required.

Codex also retains the stable compatibility id and verifies the exact issue state. Preserve the worktree unless the user approves removal.

## Scope discovered during work

The parser fix also needs its public adapter changed. Before editing the adapter, inspect other open issues. If unowned, update the task's Target Files, add one `Target added:` note and immediately recheck other open ownership before editing. If owned elsewhere, leave it alone and continue independent work or report the blocking conflict.

Do not create a future migration document merely because another file became relevant.

## Parallel workers

Declare each actual writer's non-overlapping paths before it starts. For wrapper runners in one Git worktree, run sequentially. Use distinct approved worktrees for parallel execution. A directory argument sets cwd, not filesystem confinement.

Use `codex-poc` with managed isolation for competing implementations. The parent judges; no extra aggregation agent or automatic merge is needed.
