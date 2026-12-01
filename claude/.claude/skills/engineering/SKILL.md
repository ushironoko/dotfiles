---
name: engineering
description: Evidence-driven engineering for investigations, design, bug fixes, features, refactors, performance work, adversarial reviews and verification. Use for pstack-style rigor, modernization audits, or non-trivial work that needs a reproducible acceptance check rather than more process.
---

# Engineering

Adapted from Lauren Tan's pstack. See [sources](references/sources.md) and [license](LICENSE).

## Start with the outcome

State the user's goal, the smallest useful deliverable, and an observable done predicate. Inspect repository instructions and the real artifact before choosing tools. Question the requested mechanism when it does not serve the goal.

Read only the reference needed for this task:

| Task                                                            | Reference                                    | Evidence required                                             |
| --------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------- |
| Explain behavior, history, compare technology, audit complexity | [Investigation](references/investigation.md) | Source citations; separate facts, inferences and unknowns     |
| Feature, bug fix, refactor, prototype, migration                | [Build](references/build.md)                 | Reproduction or contract, changed artifact and matching check |
| Perf, profiling, repeated optimization, prompt evaluation       | [Measurement](references/measurement.md)     | Fixed workload, baseline, output correctness and repeat runs  |
| Review, blast radius, real-surface or formal verification       | [Verification](references/verification.md)   | Reproducible proof, or an explicitly unverified risk          |

For mixed work, start with the riskiest unknown. Do not read every reference or run every workflow. Simple mechanical changes need a direct edit and the relevant check, not a panel, prototype, plan document or helper script.

## Shape before logic

Name the state, its owner and its representation before changing logic. At a changed function boundary, sketch the caller's usage, input, output and errors. Compare two shapes when there is a real design choice; do not manufacture alternatives for a settled design.

Prefer a domain model over scattered booleans, a single authoritative schema over synchronized copies, and boundary parsing over repeated internal validation. Make invalid states unrepresentable. Keep mutation local. Make retryable operations idempotent. Separate concurrent writers before adding locks.

Delete dead branches, redundant validators and one-caller forwarding layers before adding machinery. Migrate all callers and delete obsolete internal APIs in the same change, unless an external compatibility contract requires a migration period. A smaller diff is not useful if it preserves the wrong architecture.

## Budget the process

Do not write upfront plans, enter plan mode or require plan approval. Do not move the same plan into a parent issue or mandatory task breakdown. Use the existing `start-work` lifecycle for lightweight write ownership, and `restoring-session` / `write-session` for actual state and evidence. Do not create a second task store, decision log or memory system. Record important decisions and evidence pointers in the existing task issue. Pure investigations need no implementation worktree or task hierarchy unless they produce repository changes.

Do not run whole-project format, lint or tests after each edit. Finish a coherent unit, format only owned files when the formatter supports it, then run the narrowest useful behavioral check and the required repository gates. Never format another worker's files. A package-wide formatter is an explicit batch operation after writers finish, not an invisible post-edit mutation.

Regex matches are not type analysis. Use the project's parser-aware lint and compiler for syntax/type diagnostics. Preserve permission, trust, sandbox, privacy and history protections; they solve a different problem from code quality.

## Delegate only when it buys something

The parent owns design, acceptance and synthesis. Keep small implementation work local. Delegate bounded independent exploration, lengthy checks, a genuinely uncertain prototype, or independent review. Every brief names the goal, exact files/revision, read/write scope, acceptance command and expected report. Pass paths and compact context, not raw transcripts.

Use the harness's existing background tools and automatic completion. Do not poll or add a relay/judge agent merely to repeat another report. For fan-out use the configured Codex baseline: `codex-reviewer` for findings, `codex-poc` in isolated worktrees for competing builds, `codex-runner` for disjoint writes. All delegated Codex CLI launches use `~/.claude/hooks/lib/codex-stage.sh`, without `-m`. Do not launch another CLI from native Codex agents when their contract forbids nesting.

The wrapper permits one write-mode process per Git worktree. Serialize shared-checkout runners or use separate worktrees for parallel writes. A subdirectory does not avoid the lock, and `--dir` does not confine filesystem access.

A fresh context is not a different model family. State the coverage actually obtained. Add another provider only when available and useful; never invent cross-model independence. One focused reviewer is enough unless distinct risks justify more. The parent's aggregate diff is authoritative for shared-checkout workers.

Review findings need proof, not votes. Rerun important repros at the final revision. Reject duplicate, irrelevant or unsupported claims. Keep plausible but unexecuted safety risks visible as unverified; do not silently discard them. Missing coverage is not a pass.

## Close the loop

After two fixes fail the same gate, name and test their shared premise before a third patch. For recurring mistakes, prefer architecture, types, parser-aware lint or behavioral tests over another instruction. Show the new check failing on the actual mistake before calling it enforcement.

Report what changed, why, the exact verification result, and remaining limits. Check the resulting files and side effects, not just a worker's summary or a green compiler. Match evidence to the user-visible claim. Do not claim a speedup from deleted code or a microbenchmark alone.

Keep prose concrete and short. Use real symbols and paths. Do not add a comment-review agent or repeat the global comment policy. Use existing project-memory tools only for verified lasting lessons, not transient progress.

No workflow grants permission to commit, push, open or merge a PR, send messages, deploy, remove worktrees, inspect unrelated private transcripts, or bypass a safety boundary. Follow the host's authorization rules. On pause, preserve the uncommitted work and checkpoint its location; do not create an unauthorized WIP commit.
