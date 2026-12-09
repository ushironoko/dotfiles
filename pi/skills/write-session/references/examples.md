# Snapshot examples

## Pause with uncommitted work

```text
Snapshot 2026-12-09T14:05Z
- state: parser rejects invalid input; src/parser.ts and tests/parser.test.ts modified, not committed
- verified: bun test tests/parser.test.ts passes at a1b2c3d plus the uncommitted diff
- decisions: validate at the boundary instead of inside each consumer, so callers keep receiving parsed values
- blockers: none
- next: check the CLI adapter in src/cli.ts still maps the new error to exit code 2
```

## Nothing changed

The latest snapshot already describes the current diff, checks and next action. Write nothing.

## Handing off to another machine

Push the branch only if the user asked for it. Otherwise say in `state` that the work exists only on this machine, and name the checkout path in the anchor body.

## Finished work

The PR merged. Add a final snapshot naming the merged PR and the last verified revision, then close the anchor.
