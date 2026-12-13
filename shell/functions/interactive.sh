#!/usr/bin/env bash

# Interactive Shell Functions
# Collection of fzf-based interactive functions for bash and zsh
# These functions provide enhanced navigation and repository management

# ============================================================================
# FCD - Fuzzy Change Directory
# Interactive directory navigation using fzf
# ============================================================================

fcd() {
  local current_path="${1:-$(pwd)}"
  
  while true; do
    # Build the directory list as a string
    local dirs_string=""
    
    # Add control options
    dirs_string="cd\n"
    
    # Add parent directory if not at root
    if [[ "$current_path" != "/" ]]; then
      dirs_string="${dirs_string}../\n"
    fi
    
    # Add subdirectories and symlinks
    if [[ -d "$current_path" ]]; then
      # Use find for compatibility with both shells
      # Include both directories and symlinks that point to directories
      while IFS= read -r item; do
        local basename="${item##*/}"
        # Check if it's a symlink that points to a directory
        if [[ -L "$item" ]]; then
          # Check if the symlink points to a directory
          if [[ -d "$item" ]]; then
            # Add symlink marker
            dirs_string="${dirs_string}${basename}/ →\n"
          fi
        elif [[ -d "$item" ]]; then
          # Regular directory
          dirs_string="${dirs_string}${basename}/\n"
        fi
      done < <(find "$current_path" -maxdepth 1 \( -type d -o -type l \) ! -path "$current_path" 2>/dev/null | sort)
    fi
    
    # Setup preview command
    local preview_cmd='
      selected={}
      current_path="'"$current_path"'"
      if [[ "$selected" == "cd" ]]; then
        echo "📁 Current: $current_path"
        echo ""
        echo "Press ENTER to change to this directory"
      elif [[ "$selected" == "../" ]]; then
        parent="$(dirname "$current_path")"
        echo "📁 Parent: $parent"
        echo ""
        ls -la "$parent" 2>/dev/null | head -20
      else
        # Remove symlink marker if present
        selected_clean="${selected% →}"
        target="$current_path/${selected_clean%/}"
        if [[ -L "$target" ]]; then
          # Handle symlink
          echo "🔗 Symlink: $target"
          real_path=$(readlink -f "$target" 2>/dev/null)
          if [[ -n "$real_path" ]]; then
            echo "→ Target: $real_path"
            if [[ -d "$real_path" ]]; then
              echo ""
              ls -la "$real_path" 2>/dev/null | head -20
            else
              echo "(Target is not accessible or not a directory)"
            fi
          else
            echo "(Broken symlink)"
          fi
        elif [[ -d "$target" ]]; then
          echo "📁 Directory: $target"
          echo ""
          ls -la "$target" 2>/dev/null | head -20
        fi
      fi
    '
    
    # Show fzf selector with fresh instance
    local selected
    selected=$(echo -e "$dirs_string" | sed '/^$/d' | fzf \
      --height 80% \
      --reverse \
      --layout=reverse-list \
      --header "$current_path" \
      --preview "$preview_cmd" \
      --preview-window "down,40%,wrap" \
      --bind "esc:abort" \
      --bind "ctrl-/:toggle-preview" \
      --bind "ctrl-l:clear-query" \
      --prompt "Search/Navigate > " \
      --ansi \
      --info=inline \
      --cycle \
      --marker "▶" \
      --pointer "▶" \
      --algo=v2
      )
    
    # Handle selection
    if [[ -z "$selected" ]]; then
      # Cancelled
      return 0
    elif [[ "$selected" == "cd" ]]; then
      # Change to the current virtual path
      cd "$current_path" || return 1
      echo "cd: $current_path"
      return 0
    elif [[ "$selected" == "../" ]]; then
      # Navigate to parent
      current_path=$(dirname "$current_path")
    else
      # Navigate to subdirectory (remove symlink marker if present)
      selected_clean="${selected% →}"
      current_path="$current_path/${selected_clean%/}"
      # Resolve symlinks and normalize path
      current_path=$(cd "$current_path" 2>/dev/null && pwd || echo "$current_path")
    fi
  done
}

# ============================================================================
# GHQ/FZF Functions
# Repository management with ghq and fzf
# ============================================================================

# 選択履歴ファイル
GHQ_SELECT_HISTFILE="$HOME/.cache/.ghq_fzf_history"

# ファイル内容を逆順出力（履歴の新しい順表示に使用）
revcat() {
  if command -v tac >/dev/null 2>&1; then
    tac "$@"
  elif tail -r /dev/null >/dev/null 2>&1; then
    tail -r "$@"
  else
    awk '{ buf[NR]=$0 } END { for (i=NR;i>0;i--) print buf[i] }' "$@"
  fi
}

# List all repositories
gls() { 
  ghq list
}

# 履歴を先に流し、未選択のリポジトリを後ろに追加する。
_gcd_repos() {
  local root=$1 order=$2 histfile=$3 git_dir repo
  {
    if [[ -f "$histfile" ]]; then
      if [[ $order == frequency ]]; then
        awk '{ n[$0]++ } END { for (r in n) print n[r] "\t" r }' "$histfile" | sort -rn | cut -f2-
      else
        awk '{ lines[NR]=$0 } END { for (i=NR; i>0; i--) print lines[i] }' "$histfile"
      fi
    fi
    # リポジトリの中身を列挙せず .git だけを直接調べる。
    for git_dir in "$root"/github.com/.git "$root"/github.com/{*,*/*}/.git; do
      [[ -d "$git_dir" ]] || continue
      repo=${git_dir%/.git}
      printf '%s\n' "${repo#"$root"/}"
    done | sort
  } | awk 'length && !seen[$0]++ { print; fflush() }'
}

# zsh は $(<file) で一括読み込み。macOS の Bash 3.2 では fork を避けるため read を使う。
_gcd_read_ref() {
  if [[ -n ${ZSH_VERSION:-} ]]; then
    REPLY=$(<"$1")
  else
    IFS= read -r < "$1" || [[ -n $REPLY ]]
  fi
}

_gcd_worktrees() {
  local base=${GWQ_BASEDIR:-} git_file dir gitdir ref REPLY
  if [[ -z $base ]]; then
    base=$(gwq config get worktree.basedir 2>/dev/null) || return 0
    base=${base/#\~/$HOME}
  fi
  [[ -d $base ]] || return 0

  # 従来の maxdepth 5 と同じ範囲。各 worktree につき外部コマンドを起動しない。
  for git_file in "$base"/.git "$base"/{*,*/*,*/*/*,*/*/*/*}/.git; do
    [[ -f $git_file ]] || continue
    dir=${git_file%/.git}
    _gcd_read_ref "$git_file" || continue
    gitdir=${REPLY#gitdir: }
    [[ $gitdir == /* ]] || gitdir=$dir/$gitdir
    if [[ -f $gitdir/HEAD ]] && _gcd_read_ref "$gitdir/HEAD"; then
      ref=${REPLY#ref: refs/heads/}
    else
      ref=${dir##*/}
    fi
    printf '⎇ %s → %s\n' "$ref" "$dir"
  done
}

# ghq root の問い合わせだけシェル内で再利用。候補と HEAD は毎回読み直す。
_GCD_GHQ_ROOT=
gcd() {
  local ghq_root=${GHQ_ROOT:-${_GCD_GHQ_ROOT:-}}
  local histfile=${GHQ_SELECT_HISTFILE:-$HOME/.cache/.ghq_fzf_history}
  local order=recent selected
  [[ ${1:-} == -f ]] && order=frequency
  [[ $histfile == /* ]] || histfile=$PWD/$histfile
  if [[ $ghq_root != /* ]]; then
    ghq_root=$(ghq root) || return 1
    [[ -n $ghq_root ]] || return 1
    [[ -n ${GHQ_ROOT:-} ]] || _GCD_GHQ_ROOT=$ghq_root
  fi

  # shellcheck disable=SC2016 # fzf のプレビューシェルで展開する
  local preview_cmd='
    selected={}
    case "$selected" in
      ⎇*) dir=${selected#* → } ;;
      *) dir=$GCD_ROOT/$selected ;;
    esac
    head -n200 "$dir/README.md" 2>/dev/null || echo "No README.md"
  '

  # 並列で収集し、表示順は cat で固定。早期選択時の SIGPIPE より fzf の終了状態を優先する。
  selected=$(
    if [[ -n ${ZSH_VERSION:-} ]]; then
      setopt null_glob glob_dots
    else
      shopt -s nullglob dotglob
    fi
    set +o pipefail
    cat <(_gcd_repos "$ghq_root" "$order" "$histfile") <(_gcd_worktrees) |
      GCD_ROOT="$ghq_root" fzf --exit-0 --height 40% --reverse \
        --header "ghq repositories ($order order)" \
        --preview "$preview_cmd" --preview-window "right:40%"
  ) || return 0
  [[ -n $selected ]] || return 0

  if [[ $selected == ⎇* ]]; then
    cd -- "${selected#* → }" || return 1
  else
    cd -- "$ghq_root/$selected" || return 1
    [[ -d ${histfile%/*} ]] || mkdir -p "${histfile%/*}"
    printf '%s\n' "$selected" >> "$histfile"
  fi
}

# Open repository in VS Code (interactive)
ghcode() { 
  local r=$(ghq list | fzf --height 40% --reverse)
  [ -n "$r" ] && code "$(ghq root)/$r"
}

# Clone repository (no args: your repos, with args: any repo)
gget() { 
  [ $# -eq 0 ] && ghq get "https://github.com/$(gh repo list --limit 1000 --json nameWithOwner --jq '.[].nameWithOwner' | fzf --height 40% --reverse --preview "gh repo view {}")" || ghq get "$@"
}

# Search and clone from GitHub
gget-search() {
  [ $# -eq 0 ] && echo "Usage: gget-search <query>" && return 1
  local r=$(gh search repos "$*" --limit 30 --json fullName,description,stargazersCount | jq -r '.[] | .fullName' | fzf --height 40% --reverse --preview "gh repo view {}")
  [ -n "$r" ] && ghq get "https://github.com/$r"
}

# Create new GitHub repo and clone
ghnew() { 
  [ $# -eq 0 ] && echo "Usage: ghnew <name> [--public|--private]" && return 1
  gh repo create "$@" && ghq get "https://github.com/$(gh api user --jq .login)/$1" && cd "$(ghq root)/github.com/$(gh api user --jq .login)/$1"
}

# Remove repository (interactive, multi-select, oldest first)
grm() {
  local ghq_root
  ghq_root=$(ghq root | head -n1) || return

  local selected
  selected=$(
    ghq list -p | while IFS= read -r d; do
      local mtime
      if stat --version >/dev/null 2>&1; then
        # GNU stat
        mtime=$(date -d "@$(stat -c %Y "$d")" +%Y-%m-%d 2>/dev/null)
      else
        # BSD stat (macOS)
        mtime=$(date -r "$(stat -f %m "$d")" +%Y-%m-%d 2>/dev/null)
      fi
      printf '%s\t%s\n' "${mtime:-unknown}" "${d#$ghq_root/}"
    done | sort | fzf --multi --height 40% --reverse \
      --header "Select repositories to remove (oldest first, TAB to multi-select)" | cut -f2
  ) || return

  if [[ -z "$selected" ]]; then
    echo "No repositories selected."
    return
  fi

  echo "Removing:"
  echo "$selected" | sed 's/^/  /'
  echo ""
  echo -n "Are you sure? (y/N) "
  read -r reply
  [[ ! "$reply" =~ ^[yY]$ ]] && return

  local histfile="$GHQ_SELECT_HISTFILE"

  echo "$selected" | while IFS= read -r r; do
    rm -rf "${ghq_root}/${r}"
    if [[ -f "$histfile" ]]; then
      grep -v "^${r}$" "$histfile" > "${histfile}.tmp" && mv "${histfile}.tmp" "$histfile"
    fi
    echo "Removed ${r}"
  done
}

# Git branch cleanup with safety checks
gclean() {
  local ghq_root=$(ghq root)
  local items=""

  # 1. Gone branches (current repo)
  git fetch --prune
  local branches=$(git branch -vv | grep ': gone]' | awk '{print $1}' | grep -v "^*")
  for branch in $branches; do
    items="${items}[branch] ${branch}\n"
  done

  # 2. git worktrees (non-main)
  if command -v gwq &>/dev/null; then
    while IFS= read -r line; do
      [ -n "$line" ] && items="${items}[worktree] ${line}\n"
    done < <(gwq list -g --json 2>/dev/null | jq -r '.[] | select(.is_main == false) | "\(.branch) → \(.path)"' 2>/dev/null)
  fi

  items=$(echo -e "$items" | sed '/^$/d')

  if [ -z "$items" ]; then
    echo "Nothing to clean up"
    return 0
  fi

  # Use fzf for selection (multi-select enabled)
  local selected=$(echo "$items" | fzf --multi --height 40% --reverse \
    --header "Select items to delete (TAB to select, ENTER to confirm)")

  if [ -z "$selected" ]; then
    echo "No items selected"
    return 0
  fi

  # Confirmation
  echo "Will delete:"
  echo "$selected"
  echo -n "Continue? [y/N]: "
  read -r confirm

  if [ "$confirm" = "y" ] || [ "$confirm" = "Y" ]; then
    echo "$selected" | while IFS= read -r item; do
      case "$item" in
        \[branch\]*)
          local name="${item#\[branch\] }"
          git branch -D "$name" && echo "Deleted branch: $name"
          ;;
        \[worktree\]*)
          local target="${item#*→ }"
          local main_repo=""
          if [ -f "$target/.git" ]; then
            main_repo=$(sed -n 's|^gitdir: \(.*\)/\.git/worktrees/.*|\1|p' "$target/.git")
          fi
          if [ -n "$main_repo" ] && [ -d "$main_repo/.git" ]; then
            git -C "$main_repo" worktree remove --force "$target" && echo "Removed worktree: $target"
          elif command -v gwq &>/dev/null; then
            gwq remove -g -f "$target" && echo "Removed worktree: $target"
          else
            git worktree remove --force "$target" && echo "Removed worktree: $target"
          fi
          ;;
      esac
    done
  else
    echo "Cancelled"
  fi
}

# Git switch to remote branch with fzf
gsw() {
  # Fetch latest remote branches
  git fetch --prune

  # Get all remote branches (excluding HEAD)
  # Remove 'origin/' prefix and trim whitespace
  local branches=$(git branch -r | grep -v HEAD | sed 's/^[[:space:]]*//' | sed 's/origin\///' | sort -u)

  if [ -z "$branches" ]; then
    echo "No remote branches found"
    return 1
  fi

  # Get current branch
  local current_branch=$(git branch --show-current)

  # Setup preview command
  local preview_cmd='
    branch={}
    # Trim any whitespace
    branch=$(echo "$branch" | sed "s/^[[:space:]]*//;s/[[:space:]]*$//")

    echo "🌿 Branch: $branch"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo ""

    # Show last 5 commits
    git log --oneline --graph --decorate "origin/$branch" -n 5 2>/dev/null

    echo ""
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

    # Show branch info
    git log -1 --pretty=format:"Author: %an <%ae>%nDate:   %ad%nCommit: %H%n%nMessage:%n%s%n%b" "origin/$branch" 2>/dev/null
  '

  # Show fzf selector
  local selected=$(echo "$branches" | fzf \
    --height 80% \
    --reverse \
    --layout=reverse-list \
    --header "Select branch to switch (current: $current_branch)" \
    --preview "$preview_cmd" \
    --preview-window "down,60%,wrap" \
    --bind "esc:abort" \
    --bind "ctrl-/:toggle-preview" \
    --prompt "Branch > " \
    --ansi \
    --info=inline \
    --cycle \
    --marker "▶" \
    --pointer "▶"
  )

  # Handle selection
  if [ -z "$selected" ]; then
    echo "No branch selected"
    return 0
  fi

  # Clean up branch name - remove all whitespace
  selected=$(echo "$selected" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')

  # Debug output
  echo "Selected branch: '$selected'"

  # Check if branch exists locally
  if git show-ref --verify --quiet "refs/heads/$selected"; then
    # Branch exists locally, just switch
    echo "Switching to existing local branch: $selected"
    git switch "$selected"
  else
    # Create and switch to new branch tracking the remote
    echo "Creating and switching to new branch: $selected (tracking origin/$selected)"
    git switch -c "$selected" "origin/$selected"
  fi
}

# Show ghq commands help
ghq-help() {
  echo "ghq/fzf commands:"
  echo "  gls         - List all repositories"
  echo "  gcd         - Change directory to GitHub repository (interactive, -f for frequency order)"
  echo "  ghcode      - Open repository in VS Code (interactive)"
  echo "  gget        - Clone repository (no args: your repos, with args: any repo)"
  echo "  gget-search - Search and clone from GitHub"
  echo "  ghnew       - Create new GitHub repo and clone"
  echo "  grm         - Remove repository (multi-select, oldest first)"
  echo "  gclean      - Clean up gone branches, git worktrees (interactive)"
  echo "  gsw         - Switch to remote branch with fzf (interactive)"
  echo "  fcd         - Interactive directory navigation with fzf"
  echo "  ns          - Run package.json scripts with fzf (interactive)"
  echo ""
  echo "Use 'type <command>' to see the function definition"
}

# ============================================================================
# NS - NPM Package Scripts Runner
# Interactive package.json scripts execution using fzf
# ============================================================================

ns() {
  # Find package.json in current or parent directories
  local pkg_dir="$PWD"
  local pkg_json=""

  while [[ "$pkg_dir" != "/" ]]; do
    if [[ -f "$pkg_dir/package.json" ]]; then
      pkg_json="$pkg_dir/package.json"
      break
    fi
    pkg_dir=$(dirname "$pkg_dir")
  done

  if [[ -z "$pkg_json" ]]; then
    echo "Error: No package.json found in current or parent directories"
    return 1
  fi

  # Extract scripts from package.json (using | as separator to avoid conflicts with scripts like test:unit)
  local scripts=$(jq -r '.scripts | to_entries | .[] | "\(.key)|\(.value)"' "$pkg_json" 2>/dev/null)

  if [[ -z "$scripts" ]]; then
    echo "Error: No scripts found in package.json"
    return 1
  fi

  # Detect package manager
  local pkg_manager="npm"
  local pkg_dir_base=$(dirname "$pkg_json")

  if [[ -f "$pkg_dir_base/pnpm-lock.yaml" ]]; then
    pkg_manager="pnpm"
  elif [[ -f "$pkg_dir_base/bun.lockb" ]] || [[ -f "$pkg_dir_base/bun.lock" ]]; then
    pkg_manager="bun"
  elif [[ -f "$pkg_dir_base/yarn.lock" ]]; then
    pkg_manager="yarn"
  elif [[ -f "$pkg_dir_base/package-lock.json" ]]; then
    pkg_manager="npm"
  fi

  # Setup preview command
  local preview_cmd='
    script_line={}
    script_name="${script_line%%|*}"
    script_cmd="${script_line#*|}"
    pkg_manager="'"$pkg_manager"'"
    pkg_dir="'"$pkg_dir_base"'"

    echo "📦 Package Manager: $pkg_manager"
    echo "📁 Directory: $pkg_dir"
    echo ""
    echo "🚀 Script: $script_name"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "$script_cmd"
    echo ""
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    echo "Will execute: $pkg_manager run $script_name"
  '

  # Show fzf selector
  local selected
  selected=$(echo "$scripts" | fzf \
    --height 60% \
    --reverse \
    --layout=reverse-list \
    --header "Select script to run (in: $pkg_dir_base)" \
    --preview "$preview_cmd" \
    --preview-window "down,50%,wrap" \
    --bind "esc:abort" \
    --bind "ctrl-/:toggle-preview" \
    --prompt "Script > " \
    --ansi \
    --info=inline \
    --cycle \
    --marker "▶" \
    --pointer "▶"
  )

  # Handle selection
  if [[ -z "$selected" ]]; then
    return 0
  fi

  # Extract script name (using | separator)
  local script_name="${selected%%|*}"

  # Change to package.json directory and run the script
  (
    cd "$pkg_dir_base" || return 1
    echo "🚀 Running: $pkg_manager run $script_name"
    echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
    $pkg_manager run "$script_name"
  )
}

# ============================================================================
# Export functions based on shell
# ============================================================================

if [[ -n "$BASH_VERSION" ]]; then
  # Running in bash - export functions
  export -f fcd
  export -f revcat
  export -f gls
  export -f _gcd_repos _gcd_read_ref _gcd_worktrees gcd
  export -f ghcode
  export -f gget
  export -f gget-search
  export -f ghnew
  export -f grm
  export -f gclean
  export -f gsw
  export -f ghq-help
  export -f ns
elif [[ -n "$ZSH_VERSION" ]]; then
  # Running in zsh - no need to export
  :
fi