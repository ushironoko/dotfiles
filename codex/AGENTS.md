Communicate in Japanese unless the user requests another language.

- Pin exact dependency versions unless the user requests otherwise.
- Do not commit, push, or create a PR without explicit authorization.
- For parallel writes, assign disjoint paths. Native Codex roles do not
  constitute cross-model review.
- Worktree creation does not change the active workspace. Reopen the new
  worktree before editing. Obtain user approval before removing it.

## TypeScript projects

These are defaults for the user's own repositories and new code. In an existing
codebase whose established conventions differ, follow the codebase.

- If `pnpm-lock.yaml` exists, use pnpm. Otherwise, if `bun.lock` or `bun.lockb`
  exists, use Bun.
- Use ESM and functional composition. Avoid classes, global mutable state, and
  singleton patterns.
- Do not create `.d.ts` files.
- Do not start a development server unless the user explicitly asks for it.

## Pull requests and confidential information

Before `gh pr create`:

1. Check the checkout's Git remotes and resolve the intended base repository
   and branch. Verify repository details and identify forks with
   `gh repo view <host>/<owner>/<repo> --json nameWithOwner,isFork,defaultBranchRef`.
   If the checkout is a fork, target the user's fork, not upstream.
2. Skip separate target confirmation only when ownership of the verified base
   repository is established for the authenticated `gh` account on that host:
   - For a personally owned repository, the login from
     `gh api --hostname <host> user --jq .login` must match the repository owner.
   - For an organization-owned repository,
     `gh api --hostname <host> user/memberships/orgs/<org>` must show
     `state: active` and `role: admin` in the owning organization.
   - Repository-level `ADMIN` access alone does not establish ownership.
3. Otherwise, including when ownership cannot be verified, show the base
   repository and branch to the user and obtain explicit approval.
4. Pin the verified target with `-R <host>/<owner>/<repo> --base <branch>`.

Never put private repository names, organization/client names, internal project
details, or infrastructure identifiers in commit messages, PR descriptions, or
durable instruction files.
