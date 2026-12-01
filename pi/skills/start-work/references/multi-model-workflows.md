# Multi-Model Workflow Plans (codex-default, Claude +α)

Plan templates for the pi-harness `workflow` tool, where OpenAI codex (a
non-Claude model family) is the DEFAULT for every fan-out task. Claude tasks
appear ONLY as optional additions (+α) that you — the parent agent — add at
your own discretion; you still orchestrate, synthesize, and judge. Three plan
shapes:

1. **Codex-default review fan-out** — every reviewer is `codex-reviewer`; lens
   diversity comes from codex `prompt` mode. Optional Claude lenses are +α.
2. **Competing codex PoCs** — several `codex-poc` tasks implement the same spec
   with different approaches, each in an engine-provisioned isolated worktree;
   each diff is reviewed and the parent agent judges. An optional Claude PoC
   is +α.
3. **Scoped codex-runner writes** — tasks write to assigned directories with
   declared scopes. Serialize tasks in one Git worktree; use distinct worktrees
   and engine-validated disjoint `writeScope`s for parallel execution. Review
   the resulting diffs after all writers finish.

## Plan shape

The `workflow` tool takes one declarative JSON plan. It immediately returns an
acceptance result with an invocation ID; the staged result arrives later in an
automatic background-completion message. Never synthesize or judge from the
acceptance text.

```jsonc
// Shape reference (not a runnable plan — "a | b" marks the allowed values)
{
  "stages": [
    {
      "mode": "fanout | single",
      "name": "optional stage name",
      "codexSkip": false,
      "tasks": [
        {
          "agentType": "codex-reviewer | codex-poc | codex-runner | <claude-family>",
          "task": "full task prompt",
          "cwd": "/optional/absolute/working/dir",
          "isolation": "worktree",
          "writeScope": ["path", "..."],
        },
      ],
    },
  ],
}
```

Agent definitions come from `~/.claude/agents/*.md` — `codex-reviewer`,
`codex-poc`, and `codex-runner` are defined there and internally invoke
`~/.claude/hooks/lib/codex-stage.sh`.

## Engine-enforced rules

The plan validator rejects violations — these are contracts, not advice:

- Stages run sequentially, with up to 8 stages and up to 64 tasks in total.
  A single fan-out stage may use all 64 tasks. By default, 32 child processes
  run concurrently across all `subagent` and `workflow` invocations; overflow
  queues in their shared FIFO pool. Machine-local `childRuns.maxConcurrent`
  configuration may tune that process limit from 1 through 64.
- A fan-out task without `agentType` defaults to `codex-reviewer`.
- A fan-out stage whose roster contains no codex-family task
  (`codex-reviewer` / `codex-runner` / `codex-poc`) is REJECTED unless the
  stage sets `"codexSkip": true`. That flag is an explicit user opt-out — set
  it only when the USER asked to omit codex. Claude-family tasks are allowed
  only alongside a codex baseline (+α), never as the roster by themselves.
- `agentType: "codex-poc"` REQUIRES `"isolation": "worktree"`. The engine
  auto-provisions a dedicated linked worktree per such task and assigns it as
  that task's cwd — `cwd` cannot be set manually together with `isolation`.
  Created worktrees are reported and left in place; the engine never merges or
  auto-removes them.
- Two or more `codex-runner` tasks in one fan-out stage must EACH declare
  `writeScope`, all in one path style (all relative or all absolute), pairwise
  non-overlapping.
- A failing task degrades its stage (the stage is reported as FAILED) instead
  of aborting the workflow. Synthesis and judging over the reported results
  are the PARENT agent's job: do them yourself after the automatic
  background-completion message arrives. A
  `"mode": "single"` stage is NOT a parent stand-in — it spawns an agent like
  any other task and requires an explicit `agentType` naming an existing
  `~/.claude/agents/*.md` definition (the validator rejects single-mode tasks
  without one).
- A task's `task` string may contain the reserved placeholder `{previous}`.
  At run time the engine replaces every `{previous}` with a digest of ALL
  already-completed stages, in declaration order, including failed tasks and
  any created worktree absolute paths — so a later review stage can read the
  paths a prior implement stage produced WITHOUT a second `workflow` call.
  First-stage tasks expand it to `(no prior stages)`. The digest is fenced as
  untrusted reference data (not instructions) and is size-capped, so with many
  prior tasks the tail may be truncated. `{previous}` is a reserved token with
  no literal escape. Tasks in the same stage never see each other's output —
  only completed prior stages.
- Child pi processes do NOT inherit the parent session's model. An agent
  whose frontmatter has no `model:` key runs on pi's GLOBAL default model —
  which may be a different provider entirely. Any agent whose family matters
  (e.g. a Claude +α lens) must pin `model: <provider>/<model-id>` in its
  frontmatter.

## Ground rules you still own

Enforced by the codex wrapper and by your task prompts, not by the plan
validator:

- All codex invocations go through `~/.claude/hooks/lib/codex-stage.sh`
  (auth preflight, portable timeout, `-c features.memories=false` so fan-outs skip the memory pipeline, never
  `-m` — `~/.codex/config.toml` owns model selection).
- Reviewer `prompt` commands in non-interactive children must match the
  deterministic permission contract:
  - For every prompt, short or large, follow `codex-reviewer.md`: allocate an
    exclusive mode-`0600` file directly in the controlled temporary root using
    its documented `bun -e` command. Paste the printed path literally into the
    write tool, then submit only `Read /PRINTED_PRIVATE_PROMPT_FILE completely
and follow it exactly.` through the documented pipeline and
    `bash_escalated`. Use one literal `--dir '/absolute path'` if required.
    Remove the private file afterward using the documented literal-path cleanup.
    Do not use a nested directory or hard-coded `/tmp` path.
  - Never use a heredoc, here-string, input redirection, `--dir "$PWD"`, a
    shell variable, or command substitution. Do not replace the wrapper with a
    direct `codex` fallback.
- For codex reviewer lens diversity use `prompt` mode (a focused prompt on
  stdin); `review` mode is a single holistic diff pass and takes no focus, so
  use it at most once per fan-out stage.
- Every wrapper mode runs codex with `sandbox_mode=danger-full-access` and
  `approval_policy=never`; history writes stay forbidden by a launcher rule
  prepended to stdin prompts, and a run that moves HEAD exits 17.
- The wrapper refuses (exit 14) to run `poc` against anything
  but an isolated worktree — the engine's worktree provisioning satisfies
  this; never try to point a `codex-poc` at the main checkout.
- Nothing confines `codex-runner` writes to the `--dir` target. The engine checks
  declared `writeScope` overlap; it is not filesystem confinement. The wrapper
  permits one write-mode process per Git worktree, refusing concurrent writers
  with exit 16. Subdirectories share the lock. Serialize same-checkout runners
  or use separate worktrees for parallel execution. Keep prompts scoped and
  changes uncommitted; review the aggregate diff after all writers finish.
- Never auto-merge a PoC diff; it stays in its worktree for a human decision.
- Degrade gracefully on rate limits: the wrapper retries rate-limited runs
  with backoff (`--retry`, default 1) and exits 15 when exhausted. The engine
  already reports such a task as FAILED without aborting the workflow —
  proceed with whatever results you have and state the coverage gap in the
  synthesis.
- To add a Claude +α task to a fan-out stage, append a task whose `agentType`
  names an existing `~/.claude/agents/*.md` definition with a pinned
  Claude-family `model:` — only when a same-family lens adds value codex
  can't (e.g. a cross-model Claude review of a codex PoC). The codex baseline
  must remain in the roster.
- Cross-model vs fresh-context: a review is _cross-model_ only when the
  reviewer's family differs from the author's (Claude parent + codex reviewers,
  or a Claude lens over a codex PoC). Same-family review (codex parent + codex
  reviewers, or a Claude lens over Claude work) is _fresh-context_ — it catches
  context/anchoring bias, not model-family blind spots. Since a `model:`-less
  agent runs on pi's global default, do not assume cross-model coverage from the
  roster alone; pin `model:` where family matters and label the coverage you
  actually obtained in the synthesis.

## Template A: codex-default review fan-out

Every reviewer is codex; you synthesize after the automatic background-
completion message arrives, not after the immediate acceptance result. Replace
`<REPO>` with the concrete absolute path to the repo or worktree under review
before submitting the plan. Replace the entire `'<REPO>'` token with that path
properly shell-quoted as one literal `--dir` argument; the child must not
substitute `$PWD`, a shell variable, or `$(...)`.

```json
{
  "stages": [
    {
      "mode": "fanout",
      "name": "review",
      "tasks": [
        {
          "agentType": "codex-reviewer",
          "task": "Holistically review the uncommitted changes in <REPO>. Run: ~/.claude/hooks/lib/codex-stage.sh review --uncommitted --dir '<REPO>' (Bash timeout 600000 ms). Report codex's findings faithfully, each with severity (Critical|High|Medium|Low), file:line, problem, and suggestion. Label the report reviewer=codex:holistic."
        }
      ]
    }
  ]
}
```

Start with one holistic reviewer. Add a focused correctness, domain or safety
review only when it covers a distinct material risk. Each focused reviewer uses
its agent's private prompt-file procedure, not an inline shell prompt.

After the automatic background-completion message arrives, synthesize the
reported results yourself: rank
cross-lens DISAGREEMENTS first (issues one lens found and the others missed),
then agreements by severity. If any reviewer task was reported FAILED (e.g.
rate-limited), state the coverage gap explicitly. Synthesis is the parent's
role — do not delegate it to a plan stage.

To add a Claude +α lens, append one more task to the fan-out roster (the
codex baseline stays). The `agentType` must name an existing
`~/.claude/agents/*.md` definition whose frontmatter PINS a Claude-family
model (child pi processes do not inherit the parent's model; an unpinned
agent runs on the global default provider):

```json
{
  "agentType": "<your-claude-lens-agent>",
  "task": "Review the uncommitted changes in <REPO> through a <domain> lens only. Report each finding with severity and file:line. Label the report reviewer=claude:<lens>."
}
```

## Template B: competing codex PoCs

Each `codex-poc` task gets its own engine-provisioned isolated worktree (do
not set `cwd` on these tasks). Give each PoC a DIFFERENT approach angle.
Replace `<SPEC>` with the implementation spec (goal, constraints, files,
verification).

```json
{
  "stages": [
    {
      "mode": "fanout",
      "name": "implement",
      "tasks": [
        {
          "agentType": "codex-poc",
          "isolation": "worktree",
          "task": "Delegate this spec to codex: <SPEC>. Approach guidance: prefer the smallest, most direct change. Your cwd is an isolated worktree — follow your Execution Flow (codex-stage.sh poc). Report builder=codex:direct, the worktree absolute path (git rev-parse --show-toplevel), a summary, and git diff --stat."
        },
        {
          "agentType": "codex-poc",
          "isolation": "worktree",
          "task": "Delegate this spec to codex: <SPEC>. Approach guidance: prefer the most robust, defensively-validated design. Your cwd is an isolated worktree — follow your Execution Flow (codex-stage.sh poc). Report builder=codex:robust, the worktree absolute path (git rev-parse --show-toplevel), a summary, and git diff --stat."
        }
      ]
    },
    {
      "mode": "fanout",
      "name": "review",
      "tasks": [
        {
          "agentType": "codex-reviewer",
          "task": "The implement stage's PoC reports (with each builder's worktree absolute path) follow:\n{previous}\nReview the PoC labeled builder=codex:direct: find its worktree absolute path in the reports above, then run: ~/.claude/hooks/lib/codex-stage.sh review --uncommitted --dir '<that worktree>' (Bash timeout 600000 ms). Report findings with severity and file:line; note builder=codex:direct."
        },
        {
          "agentType": "codex-reviewer",
          "task": "The implement stage's PoC reports (with each builder's worktree absolute path) follow:\n{previous}\nReview the PoC labeled builder=codex:robust: find its worktree absolute path in the reports above, then run: ~/.claude/hooks/lib/codex-stage.sh review --uncommitted --dir '<that worktree>' (Bash timeout 600000 ms). Report findings with severity and file:line; note builder=codex:robust."
        }
      ]
    }
  ]
}
```

Judge the outcome yourself after the automatic background-completion message
arrives: recommend ONE PoC to adopt
(with required fixes) and say what to graft from the losers. NEVER merge
anything — each diff stays in its worktree for a human decision; list the
worktree absolute paths in the verdict. Judging is the parent's role — do not
delegate it to a plan stage.

The PoC worktree paths are engine-assigned and unknown when you write the plan,
so the review tasks reference them through `{previous}` — the engine splices the
implement stage's reports (including each worktree absolute path) into the
review prompts at run time. The reviewer must copy the selected concrete path
as one properly shell-quoted literal `--dir '/absolute path'` argument, never
through a shell variable or substitution. This keeps the implement→review flow
in a single `workflow` call.

An optional Claude PoC is +α: append to the implement roster a Claude-family
task with `"isolation": "worktree"` — the codex PoCs remain the mandatory
baseline. A Claude review of a codex PoC is likewise a discretionary +α in the
review stage (cross-model coverage).

## Template C: sequential same-checkout codex-runner writes

The wrapper locks the Git worktree, not the selected subdirectory. Separate
single stages avoid exit 16 while retaining explicit scopes. For actual
parallel writes, first provision distinct worktrees and use disjoint absolute
`writeScope` paths. A runner does not require worktree isolation, but the
wrapper does not permit concurrent write modes in the same worktree.

The example below assumes `<REPO>` is the workflow root. A task's `cwd` must
resolve inside that root; a sibling worktree is rejected even if it belongs to
the same Git repository. Do not copy the `cwd` fields below when assigning
pre-created sibling worktrees.

For parallel writes in sibling worktrees approved for this task:

1. Provision the worktrees with the managed worktree tool and retain their
   returned absolute paths. Do not invent paths or weaken the cwd validator.
2. Omit each runner task's `cwd`, so the Pi child stays at the workflow root.
3. Set disjoint absolute `writeScope` paths inside the assigned worktrees.
   In each task, pass its concrete, shell-quoted absolute path as the trusted
   wrapper's `--dir`, using the runner's private prompt-file procedure.
4. Review each worktree's diff separately. There is no shared aggregate diff
   until changes are deliberately integrated; never merge them automatically.

The managed wrapper has full access; this is explicit target assignment, not
filesystem confinement. Keep its task and paths within the authorized scope.

```json
{
  "stages": [
    {
      "mode": "single",
      "name": "write-a",
      "tasks": [
        {
          "agentType": "codex-runner",
          "cwd": "<REPO>/packages/a",
          "writeScope": ["packages/a"],
          "task": "Delegate this write task to codex, scoped to <REPO>/packages/a (--dir). Touch ONLY files under packages/a; do not write outside it. Spec: <what to create/modify under packages/a, and how to verify>. Run: ~/.claude/hooks/lib/codex-stage.sh run --dir '<REPO>/packages/a' --timeout 600 (task on stdin; Bash timeout 600000 ms). Report codex's summary, git diff --stat, and status (complete or incomplete)."
        }
      ]
    },
    {
      "mode": "single",
      "name": "write-b",
      "tasks": [
        {
          "agentType": "codex-runner",
          "cwd": "<REPO>/packages/b",
          "writeScope": ["packages/b"],
          "task": "Delegate this write task to codex, scoped to <REPO>/packages/b (--dir). Touch ONLY files under packages/b; do not write outside it. Spec: <what to create/modify under packages/b, and how to verify>. Run: ~/.claude/hooks/lib/codex-stage.sh run --dir '<REPO>/packages/b' --timeout 600 (task on stdin; Bash timeout 600000 ms). Report codex's summary, git diff --stat, and status (complete or incomplete)."
        }
      ]
    },
    {
      "mode": "fanout",
      "name": "review",
      "tasks": [
        {
          "agentType": "codex-reviewer",
          "task": "Review the aggregate uncommitted changes in <REPO>. Run: ~/.claude/hooks/lib/codex-stage.sh review --uncommitted --dir '<REPO>' (Bash timeout 600000 ms). Review after both scoped writes have finished. Report findings with severity and file:line."
        }
      ]
    }
  ]
}
```

Stages are barriers: each write finishes before the next, then review sees the
aggregate diff. The `--dir` argument sets cwd, not a sandbox: the wrapper uses
full access. Prompts and declared scopes do not enforce filesystem confinement.
Nothing is committed; the parent decides what to keep.

## Wrapper quick reference

Permission-safe reviewer prompt input:

```bash
printf '%s' 'Read /PRINTED_PRIVATE_PROMPT_FILE completely and follow it exactly.' |
  ~/.claude/hooks/lib/codex-stage.sh prompt --timeout 600

printf '%s' 'Read /PRINTED_PRIVATE_PROMPT_FILE completely and follow it exactly.' |
  ~/.claude/hooks/lib/codex-stage.sh prompt --dir '/literal/absolute path' --timeout 600
```

For every prompt, follow the current `codex-reviewer` agent definition:
allocate one exclusive private file in the controlled temporary root, write it
with the write tool, pass its concrete literal path, then remove that file.
Do not substitute a nested directory or hard-coded `/tmp` path.

```bash
~/.claude/hooks/lib/codex-stage.sh review [--uncommitted | --base <branch> | --commit <sha>] --dir <abs> [--timeout <sec>]
~/.claude/hooks/lib/codex-stage.sh prompt [--dir <abs>] [--timeout <sec>]   # prompt on stdin
~/.claude/hooks/lib/codex-stage.sh poc --worktree <abs> [--timeout <sec>]   # spec on stdin, isolated worktree only
~/.claude/hooks/lib/codex-stage.sh run --dir <abs> [--timeout <sec>]   # task on stdin, main checkout or subdir allowed (no --out)
```

All modes also accept `--retry <n>` / `--retry-wait <sec>` (rate-limit backoff;
defaults 1 / 30).

Exit codes: 0 ok / 11 codex missing / 12 unauthenticated (`codex login`) /
13 usage (also `run`'s non-git-work-tree target) / 14 not an isolated worktree
(`poc`) / 15 rate limited (retryable) / 16 concurrent worktree writer /
17 forbidden HEAD movement / 124 timed out. Any other non-zero code
is codex's own, passed through.
