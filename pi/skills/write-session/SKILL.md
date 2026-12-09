---
name: write-session
description: "Save a handoff snapshot of the current work to the branch's bit issue anchor so a later session can resume it. Use before compaction, when pausing, before handing work to another session or machine, or when asked to checkpoint."
---

# Save a handoff snapshot

A handoff anchor is one open local bit issue per branch. Its comments are snapshots that let the next session resume without the conversation. `restoring-session` reads them back.

## Find or create the anchor

```bash
git branch --show-current
bit issue list --open --label handoff
```

The anchor's title is `[handoff:<branch>] <subject>`. Issues live in the repository's shared Git directory, so every worktree of the repository sees the same anchors.

If there is no anchor for the branch, create one:

```bash
bit issue create \
  --title "[handoff:<branch>] <subject>" \
  --label handoff \
  --body "$(cat <<'BODY'
- branch: <branch>
- worktree: <absolute path of the checkout doing the work>
- goal: <one sentence describing the observable result>
BODY
)"
```

Update the body only when the worktree or goal changes.

## Write the snapshot

Add one comment, and only when something changed since the last snapshot:

```bash
bit issue comment add <id> --body "$(cat <<'BODY'
Snapshot <UTC timestamp>
- state: <what is done and what is in progress, including uncommitted work>
- verified: <check that ran and its result, at which revision>
- decisions: <non-obvious choices and why>
- blockers: <open obstacles, or none>
- next: <the first concrete action on resume>
BODY
)"
```

Write what the next session cannot recover from Git alone. Reference files, commands and revisions instead of pasting diffs or logs. A claim of "passing" needs the check and revision it came from.

## Close the anchor

Close it when the branch's work is merged or the user says it is finished. Write a final snapshot first, then `bit issue close <id>`.

## Boundaries

- Use only local `bit issue` operations. Never run `claim`, `unclaim`, `claims`, `watch`, `import`, `sync`, `bit pr import`, `bit relay` or `bit clone relay+*`; they can send issue data off the machine.
- Do not store secrets, tokens, raw transcripts or full diffs. Use neutral wording instead of private repository, organization or client names.
- Saving a snapshot does not authorize a commit, push, PR or worktree removal. Leave uncommitted work in place.
- If `bit issue` prints `git: 'issue' is not a git command`, it ran inside a sandbox that blocks its store. Rerun it with `bash_escalated`.
- Lasting lessons belong in project memory through the `project-memory` skill, not in the anchor. Child agents return memory candidates to the parent instead of writing them.

See [examples](references/examples.md).
