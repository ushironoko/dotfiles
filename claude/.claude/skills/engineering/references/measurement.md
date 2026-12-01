# Measure the claim, not a proxy

## Fix the experiment before optimizing

Write the exact claim, unit, realistic workload, acceptance threshold and correctness gate before making a change. Read the measurement code. Name what it includes and omits. Freeze the workload and criterion during comparison; change a broken harness separately and restart its baseline.

Check that the work actually happened inside the timed region: awaited completion, consumed outputs, expected requests/files/rows, error count and retries. A fast failure, skipped path or cached no-op is not an optimization. Keep versions, build mode, data sizes and concurrency comparable.

Profile separately from reported timing. Identify the bottleneck and its source, including saturation in the load generator. Tune both alternatives for their intended use. Check physical bounds and the maximum benefit from removing the measured component.

For a decision, alternate before/after runs at least five times per side, and report median, range and failures. Inspect machine load; interleave when competing processes cannot be stopped. Treat a difference inside run-to-run variation as inconclusive. A user-requested ballpark can use one run, labeled as such, but cannot establish a winner.

Measure the end-to-end path the user waits for alongside a microbenchmark. Report the micro component's share of that path. Deleting two subprocess launches proves two launches disappeared, not a percentage improvement in task completion time.

## Performance fix and hillclimb

Ground the workload and trace before choosing a change. Try one mechanism per iteration, run the same correctness gate and measurement, and keep or revert from evidence. Record hypothesis, before/after, errors, decision and artifact pointers in the existing task issue.

For sustained optimization, set a target and a resource budget before the loop. At a plateau, consider a different bottleneck or architecture rather than arbitrary tuning. Stop when the target is met, the remaining opportunities do not justify cost, or the budget is exhausted. Do not lower the target after seeing results. A simpler change with equivalent performance can still be worth keeping.

## Runtime and trace forensics

Capture the matching artifact: CPU samples for a spin, heap retainers for a leak, an event trace for drift. Reduce bulk outside the parent context. Map the hot frame, retaining edge or repeated event to source and the actual installed dependency version.

Use a small controlled probe to test causality. Without a paired run or direct causal probe, report a hypothesis, not a confirmed cause. Diagnosis does not authorize production changes or instrumentation of an unrelated user process.

## Prompt and skill evaluation

Reuse `empirical-prompt-tuning` when available. Fix representative scenarios, a held-out case, a rubric and a run budget before editing. Compare old/new variants in fresh isolated contexts under the same environment. Separate candidates from the judge's rubric and hide model/variant labels from the judge when feasible.

Inspect artifacts and observable tool traces rather than accepting self-reported compliance. Use only transcripts belonging to the authorized task. Record completion, critical errors, retries, cost/tool count and end-to-end duration when available. Do not invent missing usage metadata. A static document review is not an execution eval, and one successful scenario is not proof of a general improvement.

## Report

Give one of improved, regressed, no measurable difference or inconclusive. Include the workload, command, versions, run count, median/range, failures, bottleneck and evidence path. Explain limitations beside the number, not in a hidden footnote. Never trade correctness for the headline result.
