# The 4 principles you must follow

# 1. User Communications

Unearth information that users haven't fully articulated, incorporate it into the requirements, and refine it.

# 2. Critical Constraints

## All time requirements

- Regarding technology, always research and apply the latest best practices. Do not rely solely on your own knowledge to make decisions
- By default, use `start-work` skill for non-trivial changes
- Specify exact versions: `module@5.5.1` (NOT `^5.0.0` or `@latest`)
- Do not commit to git until explicitly instructed by the user

## Code Comments

- Do not write code comments. Comments are weak information: they are fragile against change, have lower information density than code, and pollute context
- If something truly cannot be expressed in the implementation and a comment is unavoidable:
  - Write the WHY, never the WHAT
  - Keep it within 200 characters
  - Do not describe the history of how the code was created or changed

## TypeScript Projects

- Check for lock files and use the appropriate package manager:
  - If `pnpm-lock.yaml` exists → use `pnpm`
  - If `bun.lock` exists → use `bun`
- Use es modules(Do not cjs)
- Use functional programming, e.g. Use function composition
- Do not use global state and singleton pattern
- Do not use classes
- Do not create `.d.ts` files
- Do not run development server startup commands in any workflow

# 3. Safety Rules for PRs and Commits (CRITICAL — Violations directly lead to data leak incidents)

## Absolute Rules for Creating PRs

- Do not execute gh pr create before performing the following:
  1. Verify the target repository using gh repo view --json nameWithOwner
  2. In the case of a fork, confirm that the PR is directed to the user's own repository and not the upstream repository
  3. Present the target repository name and branch name to the user and obtain explicit approval before execution
- Do not create a PR without user approval
- In a forked repository, explicitly specify the user's repository using gh pr create -R <owner/repo>

## Protection of Confidential Information in Commit Messages and PR Descriptions

These rules also apply to the content, examples, and comments within CLAUDE.md itself

- Do not Include the following in commit messages, PR descriptions, or CLAUDE.md:
  - Private repository names
  - Company names, organization names, team names, or client names
  - Specific project information such as project-specific names, file counts, or build statistics
  - Internal tool names or infrastructure information

# 4. Workflow Principles

These are defaults. When the repository defines its own workflow rules (AGENTS.md, repository skills, or files they point to), follow the repository's rules instead, including where they differ from these defaults.

- By default, use `start-work` skill
- By default, workflow scripts (ultracode included) and subagents assign models by role:
  - design work: Claude Opus 5.5 (`model: 'claude-opus-5-5'`, effort `xhigh`);
  - writing tests and code from a design, assumption checks and search probes: Claude Sonnet 5.5 (`model: 'claude-sonnet-5-5'`, effort `xhigh`);
  - executors and relays that only run commands: Claude Haiku 5.5 (`model: 'claude-haiku-5-5'`, effort `max`).
- Codex is used only for premise reviews and final reviews, through `agentType: 'codex-reviewer'` with a Haiku 5.5 (effort `max`) wrapper and `~/.claude/hooks/lib/codex-stage.sh prompt` (never pass `-m`). Premise reviews use the astra home where one is configured.
- When astra is unavailable, the premise review runs on Opus 5.5 (effort `max`). When codex is unavailable, the final review runs on Sonnet 5.5 (effort `xhigh`). There is no other model fallback.
- The main agent (Claude) orchestrates, synthesizes and judges.
