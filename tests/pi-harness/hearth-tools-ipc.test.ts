import { test } from "bun:test";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

test("managed Pi children reuse the parent cache, edit queue and Bash barrier", async () => {
  await promisify(execFile)(
    "node",
    [join(import.meta.dir, "fixtures/hearth-ipc.mjs")],
    {
      timeout: 25_000,
    },
  );
}, 30_000);
