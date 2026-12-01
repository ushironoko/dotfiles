# Verify the real contract

## Adversarial review and blast radius

State intent and the exact artifact under review: base/head SHAs plus the uncommitted diff when relevant. If workers share a checkout, wait for writers to finish before trusting an aggregate review. Changed artifacts invalidate prior acceptance evidence; rerun affected checks after a fix.

Trace changed symbols and reverse dependencies, then examine what symbol search misses: config/JSON/wire formats, dynamic registration, lifecycle ordering, persisted state, external dependency semantics and other language consumers. Inspect the pinned dependency's actual source when safety depends on it.

Find the one or two facts the change is safe because of. Prove them with the cheapest direct probe of the real code. A file citation supports a claim; an executable counterexample is stronger. Use the matching runtime surface for claims that depend on it.

Ask independent reviewers to break the intended behavior, not find a quota of issues. Each finding names the location, command, actual result and expected result. Parent reruns important repros and groups shared root causes. No verified findings is valid. Unexecuted serious risks remain explicitly unverified rather than being erased by a run-only filter.

Do not add a panel to every change. Different lenses on one model give fresh-context coverage, not cross-provider evidence. A missing reviewer or failed verification lane is a coverage gap, never a pass.

## Real-surface verification

Exercise the interface a user touches: CLI invocation, API request, rendered UI interaction or public library call. Check side effects and failures, not just a screenshot, internal setter, compilation or worker summary. Use temporary HOME/config/data roots; do not drive an unrelated running instance or read real credentials for an offline smoke test.

For visual parity, capture the baseline before the migration and compare the same states, viewport, fonts and data with image diffs. Do not alter the baseline or harness to hide a regression. Report observed nondeterminism separately. A unit test cannot establish pixel parity.

If a project lacks a repeatable real-surface check, build a project-local verification recipe from its existing tooling, not a generic new framework. Include:

1. Build/launch commands, prerequisites, readiness and an isolated data/profile location.
2. A health/version check before driving and after an unexpected result.
3. A small feature map of real entry points, actions and expected visible/side-effect outcomes.
4. Evidence capture locations and exact cleanup of processes/state created by the run.
5. One end-to-end execution of the recipe, including cleanup and proof that evidence survives it.

A recipe never executed is a draft. Maintain it by comparing changed source/entry points against its coverage and driving the affected features again. Distinguish documentation drift, a harness gap and a product bug. Do not rewrite product expectations to bless an observed failure.

## Formal verification when tests miss interleavings

Use only when the consequence and state space justify it, such as retries, parsers, shared-writer ownership or state machines. Prefer the cheapest suitable tool: property-based tests over real code, an SMT/code verifier, a bounded model checker, or a proof assistant. Do not add TLA+, Lean or a renderer to ordinary edits by default.

State one property and the user harm if it fails. Map each model transition and atomic step to actual source. Record bounds, assumptions, covered symbols, tool version, invocation and the revision at which model and code were compared. A model pass is not a proof of all implementation behavior.

Demonstrate sensitivity by breaking the guarded property in an isolated variant. The check must fail; restore the variant and rerun. Explain counterexamples in domain terms, optionally as a small transition diagram. A diagram is an explanation, not the verifier.

When covered code changes, compare from the recorded sync revision, update the model from the code rather than from desired checker output, rerun and repeat the sensitivity check. Classify in-sync, updated, bug or blocked. Never weaken a property without evidence the intended contract changed. Do not advance the sync record for blocked coverage.

## Handoff and shipping

Return verified results, cleared concerns and unverified risks separately. Record command/output and revision with important evidence. Use the existing `create-pr` and lifecycle skills; do not create a parallel shipping framework.

A green CI or old review does not verify a later patch. For an authorized stack, verify each dependent unit on the code it will actually use and stop at the first unverified prerequisite. Recheck changed patches before accepting or landing them. Any merge or external write still needs the host's required authorization. Never infer it from a request for rigor or autonomous investigation.
