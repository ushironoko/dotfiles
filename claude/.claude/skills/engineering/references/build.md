# Build a verifiable unit

## Bug fix

1. State intended and observed behavior. Reproduce on the affected surface before editing.
2. If a cheap local regression target exists, write it and observe failure for the intended reason. Prefer no new test over a brittle test of mocks or private internals.
3. Trace the first incorrect state or transition, rather than adding a guard at every symptom. A guard is a fix when the rejected state is genuinely legitimate boundary input.
4. Make the smallest root-cause change. Rerun the original repro and nearby contracts.
5. Report failing-before and passing-after evidence. If the original surface was unavailable, say what remains unverified.

## Feature

Trace the subsystem, name the state model and sketch the caller's usage before implementation. Define observable success and error behavior. Build the smallest vertical slice that exercises real boundaries, verify it, then extend. Delegate only across established seams. Shared primitives must settle before dependent writers start.

When uncertainty could change the design, make two small probes of the competing shapes. Compare against criteria fixed before seeing the outputs. Pick one coherent shape and incorporate only useful evidence from the other. Do not combine every abstraction or automatically merge candidate worktrees.

## Refactor or migrate

Capture current behavior before moving structure, using existing tests, a characterization check or an equivalence probe. Compiler success alone does not pin behavior. Identify what reader burden, invalid state or repeated branch the target shape removes.

Move one verifiable unit at a time. Check all callers, configuration strings, generated artifacts and external consumers. Migrate internal callers and delete the old path together. If external callers require compatibility, make its owner and removal condition explicit instead of pretending it is dead code.

Run the original behavioral check and inspect the final diff. A reshape that only adds layers has not earned its place. Preserve unrelated user changes and machine-local state.

## Prototype

Name the decision the experiment will settle. Work outside production source in an isolated scratch directory or dedicated worktree. Use the smallest real dependency/API probe or visual sketch that distinguishes the options. Do not build a production framework around a throwaway decision tool.

Drive each alternative on the matching surface. Record what happened and what choice it supports. A sketch is not shippable code; a prototype result is not full regression coverage. Do not start a development server when host instructions forbid it.

## Long or multi-phase work

Start with a directly verifiable unit and the riskiest unknown. Declare current write ownership and the relevant acceptance check in its existing task issue. Add scope as it is discovered. Record actual decisions and results there: hypothesis, change, evidence, keep/revert. Do not write a separate plan, planning parent, mandatory upfront breakdown or second audit store. An explicit user request for a design document is a different deliverable.

On a failed gate, distinguish a regression at the current revision from a pre-existing failure. Never weaken the gate to make the implementation pass. Stop a losing approach, test its premise and change direction instead of stacking patches.

On pickup, read the prior checkpoint and inspect the actual branch/worktree/diff. Reuse recorded artifacts, but verify consequential claims against the current state. On pause, record pending work, active child ownership, evidence paths and the first resume action. Preserve uncommitted work; commits and worktree removal still require authorization.

## Skill authoring and repeated mistakes

Keep the skill description consistent with its behavior and its real host tools. Use one entry point with task-specific references rather than a new global instruction for every lesson. Evaluate meaningful routing/behavior changes with fixed scenarios, not tests that only search for reassuring words.

For a repeated mistake, remove the bad path structurally, then consider types, parser-aware lint and a behavioral test, in that order. Use prose only for judgment that cannot be enforced. Prove new enforcement rejects a real bad variant and accepts the valid one. Remove redundant instructions once the structural rule covers them.
