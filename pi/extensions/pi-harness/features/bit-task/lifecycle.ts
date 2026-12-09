export const buildWorktreeCreatePayload = (name: string): string =>
  JSON.stringify({ name });

export const buildWorktreeRemovePayload = (canonicalPath: string): string =>
  JSON.stringify({ confirmed: true, worktree_path: canonicalPath });
