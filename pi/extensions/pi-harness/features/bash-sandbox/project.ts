import { constants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createAbortController, isAbortSignal } from "../../lib/abort";
import { runBoundedCommand } from "../../lib/bounded-process";
import { sanitizeChildEnvAsync } from "../../lib/child-env";
import {
  MAX_GIT_WORKTREE_PORCELAIN_BYTES,
  parseGitWorktreePorcelain,
} from "../../lib/git-worktree-porcelain";
import { isPathWithin } from "../../lib/trust";

const DISCOVERY_TIMEOUT_MS = 5_000;
const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });

interface SandboxGitProject {
  readonly activeWorktree: string;
  readonly commonDir: string;
  readonly protectedGitPaths: readonly string[];
}

const worktreeBacklink = async (
  gitDir: string,
  root: string,
): Promise<void> => {
  const dotGit = join(root, ".git");
  const dotGitInfo = await lstat(dotGit);
  if (!dotGitInfo.isFile())
    throw new Error("Invalid linked worktree .git file");
  const handle = await open(
    join(gitDir, "gitdir"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    const buffer = Buffer.alloc(4_097);
    if (!info.isFile() || info.size >= buffer.length)
      throw new Error("Invalid linked worktree backlink");
    const { bytesRead } = await handle.read(buffer);
    const backlink = decoder
      .decode(buffer.subarray(0, bytesRead))
      .replace(/\r?\n$/, "");
    if (
      bytesRead !== info.size ||
      !backlink ||
      /[\r\n]/u.test(backlink) ||
      backlink.includes("\0") ||
      (await realpath(resolve(gitDir, backlink))) !== dotGit
    ) {
      throw new Error("Git worktree backlink mismatch");
    }
  } finally {
    await handle.close();
  }
};

export const discoverSandboxGitProject = async (
  cwd: string,
  signal?: AbortSignal,
): Promise<SandboxGitProject | undefined> => {
  const parent = isAbortSignal(signal) ? signal : undefined;
  const controller = createAbortController();
  const cancel = () => controller.abort();
  const checkAborted = () => {
    if (controller.signal.aborted) {
      throw new Error("Git sandbox discovery cancelled or timed out");
    }
  };
  const git = async (
    directory: string,
    args: string[],
    stdoutMaxBytes: number,
  ) => {
    const env = await sanitizeChildEnvAsync(
      process.env,
      { GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
      { cwd: directory },
    );
    checkAborted();
    return runBoundedCommand("git", args, {
      cwd: directory,
      env,
      signal: controller.signal,
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      stdoutMaxBytes,
      stderrMaxBytes: 4_096,
    });
  };
  const directory = async (path: string): Promise<string> => {
    const canonical = await realpath(path);
    checkAborted();
    const info = await stat(canonical);
    const hasControl = [...canonical].some((char) => {
      const code = char.charCodeAt(0);
      return code <= 31 || code === 127;
    });
    if (!info.isDirectory() || hasControl) {
      throw new Error("Git sandbox discovery returned an unsafe directory");
    }
    return canonical;
  };
  const gitIdentity = async (path: string) => {
    const result = await git(
      path,
      [
        "rev-parse",
        "--path-format=absolute",
        "--show-toplevel",
        "--absolute-git-dir",
        "--git-common-dir",
      ],
      16_384,
    );
    const paths = decoder
      .decode(result.stdout)
      .replace(/\r?\n$/, "")
      .split(/\r?\n/u);
    if (
      result.exitCode !== 0 ||
      paths.length !== 3 ||
      paths.some((item) => !isAbsolute(item))
    ) {
      throw new Error("Git worktree identity unavailable");
    }
    const [top, gitDir, commonDir] = await Promise.all(paths.map(directory));
    if (top === undefined || gitDir === undefined || commonDir === undefined) {
      throw new Error("Git worktree identity unavailable");
    }
    return { top, gitDir, commonDir };
  };

  const verifyWorktree = async (
    root: string,
    identity: Awaited<ReturnType<typeof gitIdentity>>,
    commonDir: string,
  ): Promise<string[]> => {
    const { top, gitDir } = identity;
    if (top !== root || identity.commonDir !== commonDir)
      throw new Error("Git worktree identity mismatch");
    const protectedPaths = [
      // Keep a .git pointer immutable, not the primary metadata directory.
      ...(gitDir === join(root, ".git") ? [] : [join(root, ".git")]),
      join(gitDir, "config.worktree"),
      join(gitDir, "config.worktree.lock"),
    ];
    if (gitDir === commonDir) return protectedPaths;
    if (dirname(gitDir) !== join(commonDir, "worktrees"))
      throw new Error(
        "Linked worktree admin directory is outside the Git worktree registry",
      );
    await worktreeBacklink(gitDir, root);
    return [
      ...protectedPaths,
      join(gitDir, "gitdir"),
      join(gitDir, "commondir"),
    ];
  };

  const discover = async (): Promise<SandboxGitProject | undefined> => {
    const listed = await git(
      cwd,
      ["worktree", "list", "--porcelain", "-z"],
      MAX_GIT_WORKTREE_PORCELAIN_BYTES,
    );
    checkAborted();
    if (
      listed.exitCode === 128 &&
      decoder
        .decode(listed.stderr)
        .startsWith(
          "fatal: not a git repository (or any of the parent directories)",
        )
    ) {
      return undefined;
    }
    const records =
      listed.exitCode === 0
        ? parseGitWorktreePorcelain(listed.stdout)
        : undefined;
    if (records === undefined) throw new Error("Git worktree discovery failed");
    const roots = await Promise.all(
      records
        .filter(({ bare, prunable }) => !bare && !prunable)
        .map(({ path }) => directory(path)),
    );
    const activeWorktree = [...roots]
      .sort((left, right) => right.length - left.length)
      .find((root) => isPathWithin(cwd, root));
    if (activeWorktree === undefined)
      throw new Error("Current directory is not in a registered Git worktree");
    const active = await gitIdentity(cwd);
    if (active.top !== activeWorktree)
      throw new Error("Git worktree identity mismatch");
    const registered = await Promise.all(
      roots.map(async (root) => {
        const identity = root === cwd ? active : await gitIdentity(root);
        if (root === activeWorktree && identity.gitDir !== active.gitDir)
          throw new Error("Git worktree identity mismatch");
        return verifyWorktree(root, identity, active.commonDir);
      }),
    );
    checkAborted();
    return {
      activeWorktree,
      commonDir: active.commonDir,
      protectedGitPaths: registered.flat(),
    };
  };

  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => {
        reject(new Error("Git sandbox discovery cancelled or timed out"));
      },
      { once: true },
    );
  });
  parent?.addEventListener("abort", cancel, { once: true });
  if (parent?.aborted === true) cancel();
  const timer = setTimeout(cancel, DISCOVERY_TIMEOUT_MS);
  try {
    return await Promise.race([discover(), aborted]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", cancel);
    cancel();
  }
};
