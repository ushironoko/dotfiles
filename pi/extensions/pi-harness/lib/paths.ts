/**
 * Path resolution with an injectable HOME so tests can point the harness at a
 * temporary directory instead of the real user profile.
 */
import { homedir } from "node:os";
import { join } from "node:path";

export interface HarnessPaths {
  home: string;
  claudeHooksDir: string;
  piAgentsDir: string;
  codexHooksDir: string;
  localConfigFile: string;
  logDir: string;
}

export const resolvePaths = (home: string = homedir()): HarnessPaths => ({
  home,
  claudeHooksDir: join(home, ".claude", "hooks"),
  piAgentsDir: join(home, ".pi", "agent", "agents"),
  codexHooksDir: join(home, ".codex", "hooks"),
  localConfigFile: join(home, ".pi", "agent", "pi-harness.local.json"),
  logDir: join(home, ".pi", "agent", "pi-harness", "logs"),
});
