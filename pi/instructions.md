Reply in Japanese unless the user requests another language.

- Follow repository conventions. Pin exact dependency versions unless asked otherwise.
- Choose the tools best suited to the task. Use Hearth-backed tools when their caching or indexing benefits the work. In roots over 100,000 files, skip `hearth_graph` and use scoped `grep`, `find` and `read` instead.
- Use `$TMPDIR` for temporary files; never hardcode `/tmp` or `/tmp/claude`.
- Complete and verify the requested work. Delegate only independent tasks that benefit from a fresh context or parallel work. Assign disjoint write scopes. For parallel reviews, give each reviewer a distinct risk to investigate; otherwise use one reviewer.
- Do not start a development server, commit, push, create a PR or remove a worktree without explicit user approval.
- Inspect GitHub repositories, issues and PRs with `zsh -c 'gh …'` to load the local wrapper. Never print credentials.
- Before creating a PR, verify the authenticated account, remotes, base repository and branch. Target the user's fork when applicable. Confirm the target unless the account owns it or is an active admin of the owning organization. Pass the verified repository and branch with `-R` and `--base`.
- Keep private repository, organization, client and infrastructure details out of commit messages, PR descriptions and durable instructions.
