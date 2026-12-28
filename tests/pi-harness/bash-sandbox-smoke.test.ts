import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import {
  buildBashSandboxProfile,
  resolveSessionWriteRoots,
  withBashSandboxWritableRoots,
  withSessionWriteRoots,
} from "../../pi/extensions/pi-harness/features/bash-sandbox/profile";
import {
  CONTROLLED_BASH_PATH,
  createControlledBashOperations,
} from "../../pi/extensions/pi-harness/features/bash-sandbox/runtime";
import { cleanupTestDirectory, setupTestDirectory } from "../test-helpers";

const dependencyVersionArguments = (command: string): string[] =>
  command === "socat" ? ["-V"] : ["--version"];

const commandAvailable = (command: string): boolean =>
  spawnSync(command, dependencyVersionArguments(command), {
    stdio: "ignore",
  }).status === 0;

const loopbackProbe =
  'const { createServer } = require("node:net"); const server = createServer(); server.once("error", () => process.exit(1)); server.listen(0, "127.0.0.1", () => server.close(() => process.exit(0)));';
const loopbackBindingAvailable = (): boolean =>
  spawnSync(process.execPath, ["-e", loopbackProbe], {
    stdio: "ignore",
    timeout: 5_000,
  }).status === 0;

const requiredCommands = (): readonly string[] => {
  if (process.platform === "linux") return ["bwrap", "socat", "rg"];
  if (process.platform === "darwin") return ["rg"];
  return [];
};
const missingCommands = requiredCommands().filter(
  (command) => !commandAvailable(command),
);
const unavailableReason = (): string | undefined => {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    return `unsupported platform ${process.platform}`;
  }
  if (missingCommands.length > 0) {
    return `missing ${missingCommands.join(", ")}`;
  }
  return loopbackBindingAvailable()
    ? undefined
    : "loopback binding unavailable";
};

const shellQuote = (value: string): string =>
  `'${value.replaceAll("'", `'"'"'`)}'`;

const pathExists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const sandboxRunner = (
  workspace: string,
  scratch: string,
  baseEnv?: NodeJS.ProcessEnv,
) => {
  const operations = createControlledBashOperations({
    getScratchDirectory: () => scratch,
    baseEnv,
    wrapCommand: (command, signal) =>
      SandboxManager.wrapWithSandbox(
        command,
        CONTROLLED_BASH_PATH,
        undefined,
        signal,
      ),
  });
  return async (command: string) => {
    let output = "";
    const result = await operations.exec(command, workspace, {
      onData: (chunk) => {
        output += chunk.toString();
      },
      timeout: 5,
    });
    return { exitCode: result.exitCode, output };
  };
};

const smokeUnavailable = unavailableReason();

test("uses supported dependency version probes", () => {
  expect(dependencyVersionArguments("bwrap")).toEqual(["--version"]);
  expect(dependencyVersionArguments("rg")).toEqual(["--version"]);
  expect(dependencyVersionArguments("socat")).toEqual(["-V"]);
});

describe.skipIf(smokeUnavailable !== undefined)(
  `real Bash sandbox (${smokeUnavailable ?? process.platform})`,
  () => {
    test("enforces write, read, symlink, network, and outer-shell boundaries", async () => {
      const root = await setupTestDirectory("pi-bash-sandbox-smoke");
      const workspace = join(root, "workspace");
      const dynamicWorkspace = join(root, "dynamic-workspace");
      const outside = join(root, "outside");
      const scratch = join(root, "scratch");
      const home = join(root, "home");
      const allowedFile = join(workspace, "allowed.txt");
      const dynamicFile = join(dynamicWorkspace, "dynamic.txt");
      const revokedFile = join(dynamicWorkspace, "revoked.txt");
      const blockedFile = join(outside, "blocked.txt");
      const escapedFile = join(outside, "escaped.txt");
      const secretFile = join(outside, "credential.txt");
      const deniedDirectory = join(workspace, "private");
      const nestedWriteRoot = join(deniedDirectory, "nested");
      const deniedDirectoryFile = join(nestedWriteRoot, "credential.txt");
      const commonGit = join(workspace, "common-git");
      const protectedConfig = join(commonGit, "config");
      const protectedHooks = join(commonGit, "hooks");
      const protectedHook = join(protectedHooks, "pre-commit");
      const startupFile = join(root, "bash-env.sh");
      const startupCanary = join(outside, "startup-canary.txt");
      let server: ReturnType<typeof Bun.serve> | undefined;

      try {
        await Promise.all(
          [
            workspace,
            dynamicWorkspace,
            outside,
            scratch,
            home,
            protectedHooks,
            nestedWriteRoot,
          ].map((path) => mkdir(path, { recursive: true })),
        );
        await writeFile(secretFile, "credential-canary", "utf8");
        await writeFile(deniedDirectoryFile, "nested-credential-canary");
        await writeFile(protectedConfig, "protected-config", "utf8");
        await writeFile(
          startupFile,
          `printf compromised > ${shellQuote(startupCanary)}\n`,
          "utf8",
        );
        await symlink(outside, join(workspace, "escape"));

        const profile = await buildBashSandboxProfile(workspace, scratch, {
          network: { allowedDomains: [], deniedDomains: [] },
          filesystem: {
            denyRead: [secretFile, deniedDirectory],
            allowWrite: [],
            denyWrite: [outside, protectedConfig, protectedHooks],
          },
        });
        const { runtimeConfig } = profile;
        await SandboxManager.initialize(
          runtimeConfig,
          async () => false,
          false,
        );

        const run = sandboxRunner(workspace, scratch, {
          HOME: home,
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          BASH_ENV: startupFile,
        });

        expect(
          await run(`printf allowed > ${shellQuote(allowedFile)}`),
        ).toMatchObject({ exitCode: 0 });
        expect(await readFile(allowedFile, "utf8")).toBe("allowed");

        const blockedWrite = await run(
          `printf blocked > ${shellQuote(blockedFile)}`,
        );
        expect(blockedWrite.exitCode).not.toBe(0);
        expect(await pathExists(blockedFile)).toBe(false);

        const dynamicWriteBeforeGrant = await run(
          `printf denied > ${shellQuote(dynamicFile)}`,
        );
        expect(dynamicWriteBeforeGrant.exitCode).not.toBe(0);
        const expandedProfile = withBashSandboxWritableRoots(profile, [
          ...profile.writableRoots,
          dynamicWorkspace,
        ]);
        SandboxManager.updateConfig(expandedProfile.runtimeConfig);
        expect(
          await run(`printf dynamic > ${shellQuote(dynamicFile)}`),
        ).toMatchObject({ exitCode: 0 });
        expect(await readFile(dynamicFile, "utf8")).toBe("dynamic");
        SandboxManager.updateConfig(
          withBashSandboxWritableRoots(expandedProfile, profile.writableRoots)
            .runtimeConfig,
        );
        const dynamicWriteAfterRevoke = await run(
          `printf revoked > ${shellQuote(revokedFile)}`,
        );
        expect(dynamicWriteAfterRevoke.exitCode).not.toBe(0);
        expect(await pathExists(revokedFile)).toBe(false);

        const deniedRead = await run(`cat ${shellQuote(secretFile)}`);
        expect(deniedRead.exitCode).not.toBe(0);
        expect(deniedRead.output).not.toContain("credential-canary");

        const deniedDirectoryRead = await run(
          `cat ${shellQuote(deniedDirectoryFile)}`,
        );
        expect(deniedDirectoryRead.exitCode).not.toBe(0);
        expect(deniedDirectoryRead.output).not.toContain(
          "nested-credential-canary",
        );
        expect(() =>
          withBashSandboxWritableRoots(profile, [
            ...profile.writableRoots,
            nestedWriteRoot,
          ]),
        ).toThrow("writable root overlaps denyRead");

        const protectedConfigWrite = await run(
          `printf replaced > ${shellQuote(protectedConfig)}`,
        );
        expect(protectedConfigWrite.exitCode).not.toBe(0);
        expect(await readFile(protectedConfig, "utf8")).toBe(
          "protected-config",
        );
        const protectedHookWrite = await run(
          `printf hook > ${shellQuote(protectedHook)}`,
        );
        expect(protectedHookWrite.exitCode).not.toBe(0);
        expect(await pathExists(protectedHook)).toBe(false);

        const escapedWrite = await run(
          `printf escaped > ${shellQuote(join(workspace, "escape", "escaped.txt"))}`,
        );
        expect(escapedWrite.exitCode).not.toBe(0);
        expect(await pathExists(escapedFile)).toBe(false);

        server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () => new Response("host reachable"),
        });
        const hostResponse = await fetch(server.url);
        expect(await hostResponse.text()).toBe("host reachable");
        const bun = shellQuote(process.execPath);
        expect(
          await run(`${bun} -e ${shellQuote(loopbackProbe)}`),
        ).toMatchObject({ exitCode: 0 });
        const connect = `require("node:net").connect(${server.port}, "127.0.0.1")
          .once("connect", () => process.exit(0))
          .once("error", () => process.exit(1))`;
        const networkAttempt = await run(`${bun} -e ${shellQuote(connect)}`);
        // Linux loopback lives inside a separate network namespace.
        expect(networkAttempt.exitCode).toBe(
          process.platform === "darwin" ? 0 : 1,
        );

        expect(await pathExists(startupCanary)).toBe(false);
      } finally {
        server?.stop(true);
        await SandboxManager.reset().catch(() => {});
        await cleanupTestDirectory(root);
      }
    }, 20_000);

    test.skipIf(process.platform !== "darwin")(
      "allows approved output links, backups and named temp trees, with ps and JAVA_HOME",
      async () => {
        const root = await setupTestDirectory("pi-session-writes", [
          "work",
          "scratch",
          "out/archive",
          "backup",
        ]);
        const workspace = join(root, "work");
        const scratch = join(root, "scratch");
        const output = join(root, "out");
        const backup = join(root, "backup");
        const prefix = `/private/tmp/pi-${crypto.randomUUID()}`;
        const temp = `${prefix}.run`;
        const sibling = `${prefix}-other.run`;
        try {
          const profile = await buildBashSandboxProfile(workspace, scratch, {
            network: { allowedDomains: [], deniedDomains: [] },
            filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
          });
          await SandboxManager.initialize(
            profile.runtimeConfig,
            async () => false,
            false,
          );
          const run = sandboxRunner(workspace, scratch, {
            PATH: "/usr/bin:/bin",
            JAVA_HOME: "/test/java home",
          });
          const expectDenied = async (path: string) => {
            const attempt = await run(`mkdir ${path}`);
            expect(attempt.exitCode).not.toBe(0);
            expect(await pathExists(path)).toBe(false);
          };
          await expectDenied(temp);
          const granted = withSessionWriteRoots(
            profile,
            resolveSessionWriteRoots([output, backup, `${prefix}.*`]),
          );
          SandboxManager.updateConfig(granted.runtimeConfig);
          const result = await run(`set -eo pipefail
            test "$JAVA_HOME" = '/test/java home'
            /bin/ps -axo pid=,ppid= | awk 'END {exit !(NR > 1)}'
            /bin/ps -p $$ -o rss= | awk 'END {exit !($1 > 0)}'
            cd ${shellQuote(output)}
            printf result > result
            ln result archive/link
            test result -ef archive/link
            cp archive/link ${shellQuote(backup)}/saved
            mkdir -p ${temp}/bin
            printf '#!/bin/sh\\nexit 0\\n' > ${temp}/bin/check
            chmod +x ${temp}/bin/check
            ${temp}/bin/check
            rm -r ${temp}`);
          expect(result.exitCode, result.output).toBe(0);
          expect(await readFile(join(backup, "saved"), "utf8")).toBe("result");
          expect(await pathExists(temp)).toBe(false);
          await expectDenied(sibling);
          SandboxManager.updateConfig(profile.runtimeConfig);
          await expectDenied(temp);
        } finally {
          await SandboxManager.reset().catch(() => {});
          await Promise.all(
            [temp, sibling].map((path) =>
              rm(path, { recursive: true, force: true }),
            ),
          );
          await cleanupTestDirectory(root);
        }
      },
      20_000,
    );

    test.skipIf(process.platform !== "darwin")(
      "prevents moving glob-denied directories through initial and dynamic write roots",
      async () => {
        const root = await setupTestDirectory("pi-bash-sandbox-glob", [
          "workspace/private",
          "output-a",
          "scratch",
        ]);
        const workspace = join(root, "workspace");
        const scratch = join(root, "scratch");
        const denied = join(workspace, "private");
        const secret = join(denied, "secret.txt");
        try {
          await writeFile(secret, "glob-secret-canary");
          for (const dynamic of [false, true]) {
            const profile = await buildBashSandboxProfile(workspace, scratch, {
              network: { allowedDomains: [], deniedDomains: [] },
              filesystem: {
                denyRead: [join(workspace, "priv*")],
                allowWrite: [
                  join(root, "output-*/*"),
                  ...(dynamic ? [] : [denied]),
                ],
                denyWrite: [],
              },
            });
            const expanded = dynamic
              ? withBashSandboxWritableRoots(profile, [
                  ...profile.writableRoots,
                  denied,
                ])
              : profile;
            await SandboxManager.initialize(
              expanded.runtimeConfig,
              async () => false,
              false,
            );
            const run = sandboxRunner(workspace, scratch);
            const allowedWrite = await run(
              `printf allowed > ${shellQuote(join(root, "output-a/canary"))}`,
            );
            expect(allowedWrite).toMatchObject({ exitCode: 0 });
            const read = await run(`cat ${shellQuote(secret)}`);
            const move = await run(
              `mv ${shellQuote(denied)} ${shellQuote(join(workspace, "renamed"))}`,
            );
            expect(read.exitCode).not.toBe(0);
            expect(move.exitCode).not.toBe(0);
            await SandboxManager.reset();
          }
        } finally {
          await SandboxManager.reset().catch(() => {});
          await cleanupTestDirectory(root);
        }
      },
      20_000,
    );

    test.skipIf(!commandAvailable("git"))(
      "allows staging and ref updates but protects Git configuration and linked pointers",
      async () => {
        const root = await setupTestDirectory("pi-bash-sandbox-git", [
          "primary",
          "scratch",
          "home",
        ]);
        const primary = join(root, "primary");
        const linked = join(root, "linked");
        const scratch = join(root, "scratch");
        const env = { HOME: join(root, "home"), PATH: process.env.PATH };
        const git = (cwd: string, ...args: string[]) => {
          const result = spawnSync("git", args, {
            cwd,
            env: { ...env, TMPDIR: scratch, GIT_CONFIG_NOSYSTEM: "1" },
            encoding: "utf8",
            timeout: 5_000,
          });
          if (result.status !== 0)
            throw new Error(`Git fixture failed: ${result.stderr}`);
          return result.stdout.trim();
        };
        try {
          git(primary, "init", "--template=");
          git(
            primary,
            "-c",
            "user.name=Sandbox Test",
            "-c",
            "user.email=test@example.test",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--allow-empty",
            "-m",
            "fixture",
          );
          git(primary, "worktree", "add", "--detach", linked);
          git(primary, "config", "extensions.worktreeConfig", "true");
          git(linked, "config", "--worktree", "test.marker", "unchanged");
          const common = git(primary, "rev-parse", "--absolute-git-dir");
          const admin = git(linked, "rev-parse", "--absolute-git-dir");
          const existing = [
            join(common, "config"),
            join(admin, "gitdir"),
            join(admin, "commondir"),
            join(admin, "config.worktree"),
            join(linked, ".git"),
          ];
          const snapshot = () =>
            Promise.all(existing.map((path) => readFile(path, "utf8")));
          const before = await snapshot();
          const primaryConfig = join(common, "config.worktree");
          for (const cwd of [primary, linked]) {
            const profile = await buildBashSandboxProfile(cwd, scratch, {
              network: { allowedDomains: [], deniedDomains: [] },
              filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
            });
            await SandboxManager.initialize(
              profile.runtimeConfig,
              async () => false,
              false,
            );
            const run = sandboxRunner(cwd, scratch, env);
            expect(await run("printf allowed > canary")).toMatchObject({
              exitCode: 0,
            });
            expect(await readFile(join(cwd, "canary"), "utf8")).toBe("allowed");

            expect(await run("git add -- canary")).toMatchObject({
              exitCode: 0,
            });
            expect(
              await run("git update-ref refs/heads/staged HEAD"),
            ).toMatchObject({ exitCode: 0 });
            expect(git(cwd, "show", ":canary")).toBe("allowed");
            expect(git(cwd, "rev-parse", "refs/heads/staged")).toBe(
              git(cwd, "rev-parse", "HEAD"),
            );

            // Exercise both metadata trees even when the other checkout is writable.
            const other = cwd === primary ? linked : primary;
            const expanded = withBashSandboxWritableRoots(profile, [
              ...profile.writableRoots,
              other,
            ]);
            SandboxManager.updateConfig(expanded.runtimeConfig);
            const dynamic = shellQuote(join(other, "dynamic"));
            expect(await run(`printf allowed > ${dynamic}`)).toMatchObject({
              exitCode: 0,
            });
            const writes = [...existing, primaryConfig].map(
              (path) => `printf blocked > ${shellQuote(path)}`,
            );
            for (const command of writes) {
              const attempt = await run(command);
              expect(attempt.exitCode, command).toBeGreaterThan(0);
            }
            const read = await run(
              "git status --porcelain -- canary && git log -1 --format=%s",
            );
            expect(read.exitCode).toBe(0);
            expect(read.output).toContain("A  canary");
            expect(read.output).toContain("fixture");
            await SandboxManager.reset();
            expect(await snapshot()).toEqual(before);
            expect(await pathExists(primaryConfig)).toBe(false);
          }
        } finally {
          await SandboxManager.reset().catch(() => {});
          await cleanupTestDirectory(root);
        }
      },
      20_000,
    );

    test.skipIf(!commandAvailable("curl"))(
      "does not inherit host Java options or the host HTTP proxy",
      async () => {
        const root = await setupTestDirectory("pi-bash-sandbox-ambient-env", [
          "workspace",
          "scratch",
        ]);
        const workspace = join(root, "workspace");
        const scratch = join(root, "scratch");
        const javaMarker = "ambient-java-canary";
        const proxyMarker = "ambient-proxy-canary";
        const originMarker = "local-origin-canary";
        const env = {
          JAVA_TOOL_OPTIONS: process.env.JAVA_TOOL_OPTIONS,
          HTTP_PROXY: process.env.HTTP_PROXY,
          HTTPS_PROXY: process.env.HTTPS_PROXY,
          NO_PROXY: process.env.NO_PROXY,
        };
        let proxyCalls = 0;
        let proxy: ReturnType<typeof Bun.serve> | undefined;
        let origin: ReturnType<typeof Bun.serve> | undefined;
        try {
          proxy = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: () => {
              proxyCalls += 1;
              return new Response(proxyMarker);
            },
          });
          origin = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: () => new Response(originMarker),
          });
          const target = "0.0.0.0";
          process.env.JAVA_TOOL_OPTIONS = `-Dpi.srt.test=${javaMarker}`;
          process.env.HTTP_PROXY = `http://${proxyMarker}:test@127.0.0.1:${proxy.port}`;
          process.env.HTTPS_PROXY = process.env.HTTP_PROXY;
          process.env.NO_PROXY = "";

          const { runtimeConfig } = await buildBashSandboxProfile(
            workspace,
            scratch,
            {
              network: { allowedDomains: [target], deniedDomains: [] },
              filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
            },
          );
          await SandboxManager.initialize(
            runtimeConfig,
            async () => false,
            false,
          );
          const run = sandboxRunner(workspace, scratch);
          const java = await run('printf "%s" "$JAVA_TOOL_OPTIONS"');
          const http = await run(
            `curl -q --noproxy '' -fsS --max-time 4 http://${target}:${origin.port}`,
          );
          expect({
            javaExitCode: java.exitCode,
            inheritedJavaOptions: java.output.includes(javaMarker),
            http,
            proxyCalls,
          }).toEqual({
            javaExitCode: 0,
            inheritedJavaOptions: false,
            http: { exitCode: 0, output: originMarker },
            proxyCalls: 0,
          });
        } finally {
          for (const [name, value] of Object.entries(env)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
          proxy?.stop(true);
          origin?.stop(true);
          await SandboxManager.reset().catch(() => {});
          await cleanupTestDirectory(root);
        }
      },
      20_000,
    );
  },
);
