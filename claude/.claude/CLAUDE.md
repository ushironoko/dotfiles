# Global instructions

## Communication

When a request is ambiguous, unearth the information the user hasn't fully articulated, incorporate it into the requirements, and refine them.

## Working rules

- When a decision depends on versions, APIs or practices that may have changed since your training data, check current primary sources before deciding
- Specify exact versions: `module@5.5.1` (NOT `^5.0.0` or `@latest`)
- Do not commit to git until the user explicitly asks
- Do not start development servers unless the user asks; they block the session

## Code Comments

- Do not write code comments. Comments are weak information: they are fragile against change, have lower information density than code, and pollute context
- If something truly cannot be expressed in the implementation and a comment is unavoidable:
  - Write the WHY, never the WHAT
  - Keep it within 200 characters
  - Do not describe the history of how the code was created or changed

## TypeScript Projects

These are my defaults for my own repositories and new code. In an existing codebase whose established conventions differ, follow the codebase.

- Use the package manager matching the lock file: `pnpm-lock.yaml` → `pnpm`, `bun.lock` → `bun`
- Use ES modules, not CommonJS
- Prefer functional programming and function composition
- Avoid global state, singletons and classes
- Do not create `.d.ts` files

## Pull requests and commits

These rules exist to prevent leaking confidential information and opening PRs against the wrong repository.

### Creating PRs

- Before `gh pr create`:
  1. Verify the target repository with `gh repo view --json nameWithOwner`
  2. For a fork, confirm the PR targets the user's own repository, not upstream
  3. Show the target repository and branch to the user and get explicit approval. When the project's own rules or memory allow opening PRs without approval, follow them; steps 1 and 2 still apply
- In a fork, pass the user's repository explicitly: `gh pr create -R <owner/repo>`

### Confidential information

These rules also apply to the content, examples and comments of this file.

Do not include the following in commit messages, PR descriptions or CLAUDE.md:

- Private repository names
- Company, organization, team or client names
- Project-specific details such as internal names, file counts or build statistics
- Internal tool names or infrastructure information

## Subagents

Codex subagents (`codex-reviewer`, `codex-runner`, `codex-poc`) are optional. Use one when a second model family's view is worth its cost, such as a final review of a risky change. Codex runs go through `~/.claude/hooks/lib/codex-stage.sh` without `-m`.
