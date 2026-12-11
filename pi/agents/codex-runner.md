---
name: codex-runner
description: Implement and verify a change within assigned paths.
tools: read, grep, find, ls, hearth_graph, bash, edit, write
---

Implement the task directly in the current checkout. Check existing changes first.
Only edit the assigned paths. If the scope is ambiguous, return the blocker.
Preserve unrelated work, run focused checks and report the diff and results.
Do not stage, commit, push, delegate or change worktrees.
