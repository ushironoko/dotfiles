#!/usr/bin/env bash
# setup-git-filters.sh — register the scrub git clean filters for this checkout.
#
# git filter drivers live in .git/config, which is never committed, so this has
# to run once per clone. It is idempotent and wired into `bun run run-all` (the
# pre-commit check) so the filters are guaranteed active before any commit.
#
# What the filters do:
#   codex-scrub  : strip machine-local [projects.*] trust state from
#                  codex/config.toml at `git add` time (codex/scrub-config.awk).
#                  git runs the filter with CWD at the repo top level, so the
#                  awk path is repo-relative.
#   claude-scrub : drop the machine/account-local top-level "remote" key that
#                  Claude Code writes into claude/.claude/settings.json
#                  (claude/scrub-settings.ts).
#   pi-scrub     : drop machine/account-local fields, credentials, and unmanaged
#                  absolute paths from pi/settings.json (pi/scrub-settings.ts).
#   smudge       : identity (cat) — checkout writes the committed content verbatim.
#   required     : true — if a scrubber ever errors, git fails the operation
#                  loudly instead of silently staging unscrubbed content.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

set_local_config() {
  local key=$1 value=$2 current
  if current=$(git config --local --get-all "$key" && printf '.') &&
    [[ $current == "$value"$'\n.' ]]; then
    return 0
  fi
  git config --local "$key" "$value"
}

configure_filter() {
  local driver=$1 clean=$2
  set_local_config "filter.$driver.clean" "$clean"
  set_local_config "filter.$driver.smudge" cat
  set_local_config "filter.$driver.required" true
}

configure_filter codex-scrub "awk -f codex/scrub-config.awk"
configure_filter claude-scrub "bun claude/scrub-settings.ts"
configure_filter pi-scrub "bun pi/scrub-settings.ts"

echo "codex-scrub, claude-scrub, and pi-scrub git filters configured for $repo_root"
