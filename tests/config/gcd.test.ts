import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cleanupTestDirectory, setupTestDirectory } from "../test-helpers";

const functions = resolve(
  import.meta.dir,
  "../../shell/functions/interactive.sh",
);
const frequent = "github.com/org/first repo";
const recent = "github.com/org/second";
const other = "github.com/org/third";

// Capture fzf's input on stderr and accept only an actual candidate.
const select = String.raw`
  source "$FUNCTIONS"
  ghq() { printf '%s\n' "$HOME/ghq root"; }
  gwq() { printf '%s\n' '~/trees'; }
  fzf() {
    while IFS= read -r item; do
      printf '%s\n' "$item" >&2
      if [[ $item == "$PICK" ]]; then printf '%s\n' "$item"; fi
    done
  }
  gcd "$MODE" && pwd
`;

for (const shell of ["bash", "zsh"]) {
  test.skipIf(!Bun.which(shell))(
    `gcd (${shell}): history order, selection and worktrees`,
    async () => {
      const home = await setupTestDirectory("gcd", [".cache"]);
      try {
        const root = join(home, "ghq root");
        const history = join(home, ".cache/.ghq_fzf_history");
        const entries = `${frequent}\n${frequent}\n${recent}\n`;
        await writeFile(history, entries);
        for (const repo of [
          frequent,
          recent,
          other,
          "example.com/org/ignored",
        ]) {
          await mkdir(join(root, repo, ".git"), { recursive: true });
        }
        const tree = join(home, "trees/github.com/org/project/my tree");
        await mkdir(join(tree, "metadata"), { recursive: true });
        await writeFile(join(tree, ".git"), "gitdir: metadata\n");
        await writeFile(
          join(tree, "metadata/HEAD"),
          "ref: refs/heads/topic/test\n",
        );
        const label = `⎇ topic/test → ${tree}`;

        const run = (pick: string, mode = "") => {
          const result = Bun.spawnSync([shell, "-c", select], {
            env: {
              HOME: home,
              PATH: process.env.PATH,
              FUNCTIONS: functions,
              PICK: pick,
              MODE: mode,
            },
          });
          expect(result.exitCode, result.stderr.toString()).toBe(0);
          return {
            candidates: result.stderr.toString().trimEnd().split("\n"),
            cwd: result.stdout.toString().trimEnd(),
          };
        };

        expect(run("")).toEqual({
          candidates: [recent, frequent, other, label],
          cwd: process.cwd(),
        });
        expect(run(label, "-f")).toEqual({
          candidates: [frequent, recent, other, label],
          cwd: tree,
        });
        expect(await readFile(history, "utf8")).toBe(entries);
        expect(run(other).cwd).toBe(join(root, other));
        expect(await readFile(history, "utf8")).toBe(`${entries}${other}\n`);
      } finally {
        await cleanupTestDirectory(home);
      }
    },
  );
}
