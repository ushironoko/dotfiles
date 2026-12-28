import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import type { BashSandboxConfig } from "../../config";
import { isPathWithin } from "../../lib/trust";
import { discoverSandboxGitProject } from "./project";

export interface BashSandboxProfile {
  readonly cwd: string;
  readonly gitCommonDir?: string;
  readonly writableRoots: readonly string[];
  readonly configuredWriteRoots: readonly string[];
  readonly networkMode: "denied" | "allowlisted";
  readonly fingerprint: string;
  readonly runtimeConfig: SandboxRuntimeConfig;
}

interface BuildProfileOptions {
  readonly home?: string;
  readonly discoverProject?: typeof discoverSandboxGitProject;
  readonly canonicalize?: (path: string) => string;
}

const expandHome = (path: string, home: string): string => {
  if (path === "~") return home;
  return path.startsWith("~/") ? resolve(home, path.slice(2)) : path;
};

const unique = (values: readonly string[]): string[] => [...new Set(values)];

const canonicalizeWithMissingTail = (
  path: string,
  canonicalize: (path: string) => string,
): string => {
  let current = resolve(path);
  const missingTail: string[] = [];
  while (true) {
    try {
      return resolve(canonicalize(current), ...missingTail);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      const parent = dirname(current);
      if (
        code !== "ENOENT" ||
        parent === current ||
        lstatSync(current, { throwIfNoEntry: false }) !== undefined
      ) {
        throw error;
      }
      missingTail.unshift(basename(current));
      current = parent;
    }
  }
};

type SandboxReadDeny = SandboxRuntimeConfig["filesystem"]["denyRead"][number];

const sandboxPathSpellings = (
  entry: SandboxReadDeny,
  canonicalize: (path: string) => string,
): string[] => {
  const path = typeof entry === "string" ? entry : entry.path;
  if (!isAbsolute(path)) {
    throw new Error("bash sandbox requires absolute filesystem paths");
  }
  const spelling =
    process.platform === "darwin" && typeof entry === "string"
      ? path.replace(/\/\*\*$/, "") || "/"
      : path;
  if (typeof entry === "string" && /[*?[\]]/.test(spelling)) {
    if (process.platform === "darwin") return [];
    throw new Error("bash sandbox cannot verify filesystem glob overlap");
  }
  return unique([
    resolve(spelling),
    canonicalizeWithMissingTail(spelling, canonicalize),
  ]);
};

const assertWritableRootsOutsideDenyRead = (
  writableRoots: readonly string[],
  denyRead: readonly SandboxReadDeny[],
  canonicalize: (path: string) => string = realpathSync.native,
): void => {
  const deniedPaths = denyRead.flatMap((entry) =>
    sandboxPathSpellings(entry, canonicalize),
  );
  for (const root of writableRoots) {
    for (const path of sandboxPathSpellings(
      { path: root, literal: true },
      canonicalize,
    )) {
      if (
        deniedPaths.some(
          (denied) =>
            path === denied ||
            path.startsWith(denied === "/" ? "/" : `${denied}/`),
        )
      ) {
        throw new Error("bash sandbox writable root overlaps denyRead");
      }
    }
  }
};

const runtimeWritePaths = (
  roots: readonly string[],
  configuredRoots: readonly string[],
): SandboxRuntimeConfig["filesystem"]["allowWrite"] =>
  roots.map((path) =>
    /[*?[\]]/.test(path) && !configuredRoots.includes(path)
      ? { path, literal: true }
      : path,
  );

const profileFingerprint = (runtimeConfig: SandboxRuntimeConfig): string =>
  createHash("sha256")
    .update("pi-harness-bash-sandbox-v1")
    .update("\0")
    .update(JSON.stringify(runtimeConfig))
    .digest("hex");

const literalPaths = (paths: readonly string[]) =>
  unique(paths).map((path) => ({ path, literal: true as const }));

export const withBashSandboxWritableRoots = (
  profile: BashSandboxProfile,
  writableRoots: readonly string[],
  protectedGitPaths: readonly string[] = [],
): BashSandboxProfile => {
  const nextWritableRoots = unique(writableRoots);
  const existingDenies = profile.runtimeConfig.filesystem.denyWrite;
  const denyAdditions = literalPaths(protectedGitPaths).filter(
    ({ path }) =>
      !existingDenies.some(
        (entry) =>
          typeof entry !== "string" && entry.path === path && entry.literal,
      ),
  );
  if (
    denyAdditions.length === 0 &&
    nextWritableRoots.length === profile.writableRoots.length &&
    nextWritableRoots.every(
      (root, index) => root === profile.writableRoots[index],
    )
  ) {
    return profile;
  }
  if (nextWritableRoots.some((root) => !profile.writableRoots.includes(root))) {
    assertWritableRootsOutsideDenyRead(
      nextWritableRoots,
      profile.runtimeConfig.filesystem.denyRead,
    );
  }
  const runtimeConfig: SandboxRuntimeConfig = {
    ...profile.runtimeConfig,
    filesystem: {
      ...profile.runtimeConfig.filesystem,
      allowWrite: runtimeWritePaths(
        nextWritableRoots,
        profile.configuredWriteRoots,
      ),
      denyWrite: [...existingDenies, ...denyAdditions],
    },
  };
  return {
    ...profile,
    writableRoots: nextWritableRoots,
    fingerprint: profileFingerprint(runtimeConfig),
    runtimeConfig,
  };
};

// Only the named macOS temp convention can introduce a glob. A single '*'
// matches just the directory entry in Seatbelt; '**' includes its descendants.
export const resolveSessionWriteRoots = (paths: unknown): string[] => {
  if (!Array.isArray(paths) || paths.length < 1 || paths.length > 8) {
    throw new Error("Expected 1–8 sandbox write paths");
  }
  const home = homedir();
  return unique(
    paths.map((path: unknown) => {
      if (
        typeof path !== "string" ||
        path.length > 4096 ||
        /[\p{C}\p{Zl}\p{Zp}]/u.test(path)
      ) {
        throw new Error("Invalid sandbox write path");
      }
      if (
        process.platform === "darwin" &&
        /^\/private\/tmp\/[A-Za-z0-9][A-Za-z0-9_.-]*\.\*$/.test(path)
      ) {
        return `${path}*`;
      }
      const expanded = expandHome(path, home);
      if (!isAbsolute(expanded) || /[*?[\]]/.test(path)) {
        throw new Error(
          "Expected an absolute directory or a named macOS temporary prefix",
        );
      }
      const root = realpathSync.native(expanded);
      const info = lstatSync(root);
      if (
        !info.isDirectory() ||
        info.uid !== process.getuid?.() ||
        /[*?[\]]/.test(root) ||
        [home, "/private/tmp", "/private/var/tmp", "/tmp", "/var/tmp"].some(
          (protectedPath) => isPathWithin(protectedPath, root),
        )
      ) {
        throw new Error("Expected a dedicated sandbox write directory");
      }
      return root;
    }),
  );
};

export const withSessionWriteRoots = (
  profile: BashSandboxProfile,
  roots: readonly string[],
): BashSandboxProfile =>
  withBashSandboxWritableRoots(
    {
      ...profile,
      configuredWriteRoots: unique([...profile.configuredWriteRoots, ...roots]),
    },
    [...profile.writableRoots, ...roots],
  );

export const buildBashSandboxProfile = async (
  cwd: string,
  scratchDirectory: string,
  config: BashSandboxConfig,
  signal?: AbortSignal,
  options: BuildProfileOptions = {},
): Promise<BashSandboxProfile> => {
  if (config.configurationError !== undefined) {
    throw new Error(config.configurationError);
  }
  const canonicalize = options.canonicalize ?? realpathSync.native;
  const canonicalCwd = canonicalize(cwd);
  const project = await (options.discoverProject ?? discoverSandboxGitProject)(
    canonicalCwd,
    signal,
  );
  const gitCommonDir = project?.commonDir;

  const home = options.home ?? homedir();
  const configuredWriteRoots = config.filesystem.allowWrite.map((path) =>
    canonicalizeWithMissingTail(expandHome(path, home), canonicalize),
  );
  const writableRoots = unique([
    project?.activeWorktree ?? canonicalCwd,
    // Linked checkouts keep their index and shared objects outside the checkout.
    ...(gitCommonDir === undefined ? [] : [gitCommonDir]),
    scratchDirectory,
    ...configuredWriteRoots,
  ]);
  const denyRead = unique(
    config.filesystem.denyRead.map((path) => expandHome(path, home)),
  );
  assertWritableRootsOutsideDenyRead(writableRoots, denyRead, canonicalize);
  const protectedGitPaths =
    project === undefined
      ? []
      : [
          ...project.protectedGitPaths,
          join(project.commonDir, "config"),
          join(project.commonDir, "config.lock"),
          join(project.commonDir, "config.worktree"),
          join(project.commonDir, "config.worktree.lock"),
          join(project.commonDir, "hooks"),
          // Only the worktree hooks should publish safe-removal markers.
          join(project.commonDir, "codex-harness-worktrees"),
        ];
  const denyWrite = [
    ...unique(
      config.filesystem.denyWrite.map((path) => expandHome(path, home)),
    ),
    ...literalPaths(protectedGitPaths),
  ];
  const runtimeConfig: SandboxRuntimeConfig = {
    network: {
      allowedDomains: [...config.network.allowedDomains],
      deniedDomains: [...config.network.deniedDomains],
      allowLocalBinding: true,
      // Rex uses its local control socket for both pane access and host lookup.
      // Linux seccomp cannot grant a single socket; keep its default denial.
      ...(process.platform === "darwin"
        ? {
            allowUnixSockets: [
              join(home, "Library/Application Support/rex/server.sock"),
            ],
          }
        : {}),
      // Seatbelt: Go's system certificate verifier uses the per-user trust service.
      allowMachLookup: ["com.apple.trustd.agent"],
      parentProxy: { noProxy: "*" },
    },
    filesystem: {
      denyRead,
      allowWrite: runtimeWritePaths(writableRoots, configuredWriteRoots),
      denyWrite,
      allowGitConfig: false,
    },
    credentials: {
      envVars: [{ name: "JAVA_TOOL_OPTIONS", mode: "deny" }],
      files: denyRead.map((path) => ({ path, mode: "deny" as const })),
    },
    enableWeakerNestedSandbox: false,
    mandatoryDenySearchDepth: 5,
  };
  const fingerprint = profileFingerprint(runtimeConfig);

  return {
    cwd: canonicalCwd,
    gitCommonDir,
    writableRoots,
    configuredWriteRoots,
    networkMode:
      config.network.allowedDomains.length === 0 ? "denied" : "allowlisted",
    fingerprint,
    runtimeConfig,
  };
};
