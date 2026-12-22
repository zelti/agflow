#!/usr/bin/env bash
# Installs agflow in a project.
#
#   ./install.sh [--dry-run] [--yes] <project-path>
#
# The first time it asks for the repository, the board, the stack adapter and the site name, and
# writes .agflow.conf (owned by the project afterwards). Then it writes every managed file,
# exactly like update.sh. If the conf already exists, it is reused and nothing is asked.
#
# Answers can come from the environment instead of the prompts: REPO, BOARD, BOARD_PROJECT,
# ADAPTER, SITE_NAME, INTEGRATION_BRANCH, RELEASE_BRANCH. With --yes, missing answers take their
# default. --dry-run prints what would be written and writes nothing.
set -euo pipefail

AF_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY_RUN=false
YES=false
PROJECT=""
for arg in "$@"; do
    case "$arg" in
        --dry-run) DRY_RUN=true ;;
        --yes | -y) YES=true ;;
        -h | --help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        -*) echo "Unknown option $arg" >&2; exit 1 ;;
        *) PROJECT="$arg" ;;
    esac
done
[[ -n "$PROJECT" ]] || { sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
PROJECT="$(cd "$PROJECT" && pwd)"
top="$(git -C "$PROJECT" rev-parse --show-toplevel 2>/dev/null)" || { echo "$PROJECT is not a git repository." >&2; exit 1; }
[[ "$top" == "$PROJECT" ]] || { echo "Give the repository's top folder ($top), not a subfolder." >&2; exit 1; }
# A worktree is fine (install on a ticket's branch, commit, merge); defaults come from the main folder.
MAIN_FOLDER="$PROJECT"
common="$(cd "$PROJECT" && cd "$(git rev-parse --git-common-dir)" && pwd)"
if [[ "$(cd "$PROJECT" && cd "$(git rev-parse --git-dir)" && pwd)" != "$common" ]]; then
    MAIN_FOLDER="$(dirname "$common")"
    echo "Installing into a worktree of $MAIN_FOLDER: commit the files on its branch and merge them."
fi

# Answers given in the environment, captured before anything else sets these names.
declare -A given=()
for key in REPO BOARD BOARD_PROJECT ADAPTER SITE_NAME INTEGRATION_BRANCH RELEASE_BRANCH; do
    [[ -n "${!key:-}" ]] && given[$key]="${!key}"
done

# shellcheck source=installer/sync.sh
source "$AF_SRC/installer/sync.sh"

# The scripts themselves are installed once per machine; the project only gets .agflow/crew.
if [[ "$DRY_RUN" != true ]]; then
    bash "$AF_SRC/install-kit.sh" | sed '$d'
fi

conf="$PROJECT/.agflow.conf"
[[ -f "$conf" ]] || [[ ! -f "$PROJECT/.agents-flow.conf" ]] || conf="$PROJECT/.agents-flow.conf"
if [[ -f "$conf" ]]; then
    say "Using the existing $(basename "$conf") (edit it by hand to change the answers)."
    sync_project "$conf"
    exit 0
fi

interactive=false
[[ "$YES" == false && -r /dev/tty ]] && { : < /dev/tty; } 2>/dev/null && interactive=true

ask() { # key question default [choices…]
    local key="$1" question="$2" default="$3" answer
    shift 3
    if [[ -n "${given[$key]:-}" ]]; then
        answer="${given[$key]}"
    elif [[ "$interactive" == true ]]; then
        local hint="$default"
        (($#)) && hint="$default; options: $*"
        read -r -p "$question [$hint]: " answer < /dev/tty
        answer="${answer:-$default}"
    else
        answer="$default"
    fi
    if (($#)) && [[ " $* " != *" $answer "* ]]; then
        echo "Invalid $key '$answer'. Options: $*" >&2
        exit 1
    fi
    printf -v "$key" '%s' "$answer"
}

list_names() { # dir
    local f names=()
    for f in "$1"/*.sh; do names+=("$(basename "$f" .sh)"); done
    echo "${names[@]}"
}

# Defaults guessed from the project.
default_repo=""
if url="$(git -C "$PROJECT" remote get-url origin 2>/dev/null)"; then
    default_repo="$(sed -nE 's#^(git@github\.com:|https://github\.com/|ssh://git@github\.com/)([^/]+/[^/]+)/?$#\2#p' <<< "$url")"
    default_repo="${default_repo%.git}"
fi
default_adapter=node
[[ -f "$PROJECT/artisan" ]] && default_adapter=laravel-phpdevforge
default_board=local
[[ -n "$default_repo" ]] && default_board=github-projects

ask REPO "GitHub repository (owner/name, empty if none)" "$default_repo"
# shellcheck disable=SC2046
ask BOARD "Ticket board" "$default_board" local github-issues github-projects
BOARD_PROJECT=""
if [[ "$BOARD" == github-projects ]]; then
    ask BOARD_PROJECT "GitHub Project number (gh project list --owner ${REPO%%/*})" ""
    [[ "$BOARD_PROJECT" =~ ^[0-9]+$ ]] || { echo "BOARD_PROJECT must be a number." >&2; exit 1; }
fi
if [[ "$BOARD" == github-* && -z "$REPO" ]]; then
    echo "The $BOARD board needs REPO." >&2
    exit 1
fi
# shellcheck disable=SC2046
ask ADAPTER "Stack adapter" "$default_adapter" $(list_names "$AF_SRC/adapters")
ask SITE_NAME "Site name (worktree sites are <name>-t<n>)" "$(basename "$MAIN_FOLDER")"
ask INTEGRATION_BRANCH "Integration branch" develop
ask RELEASE_BRANCH "Release branch" main

# Optional keys documented in the adapter's and board's headers, as comments.
optional_keys() { # file
    sed -n '/^# Conf keys/,/^# Sourced by/p' "$1" | sed -nE 's/^#   ([A-Z_]+=.*)$/# \1/p' \
        | grep -vE '^# (REPO|BOARD_PROJECT)=' || true
}

{
    echo "# agflow configuration. Owned by this project: install.sh and update.sh never rewrite it."
    echo "# Keys are documented in agflow's README (\"Conf keys\")."
    printf 'REPO=%q\n' "$REPO"
    printf 'BOARD=%q\n' "$BOARD"
    [[ -n "$BOARD_PROJECT" ]] && printf 'BOARD_PROJECT=%q\n' "$BOARD_PROJECT"
    printf 'ADAPTER=%q\n' "$ADAPTER"
    printf 'SITE_NAME=%q\n' "$SITE_NAME"
    printf 'INTEGRATION_BRANCH=%q\n' "$INTEGRATION_BRANCH"
    printf 'RELEASE_BRANCH=%q\n' "$RELEASE_BRANCH"
    keys="$(optional_keys "$AF_SRC/adapters/$ADAPTER.sh")"
    [[ -n "$keys" ]] && printf '\n# Optional keys of the %s adapter (defaults shown):\n%s\n' "$ADAPTER" "$keys"
    if [[ "$BOARD" == github-projects ]]; then
        printf '\n# Optional keys of the github-projects board (defaults shown):\n%s\n' \
            '# BOARD_OWNER=owner                   # defaults to the owner part of REPO
# BOARD_STATUS_FIELD=Status
# BOARD_STATUS_TODO=Todo
# BOARD_STATUS_IN_PROGRESS="In Progress"'
    fi
    cat <<'EOF'

# Labels and session names (defaults shown):
# LABEL_AGENT_PREFIX="agent:"
# LABEL_BLOCKED=blocked
# LABEL_READY=in-develop
# LABEL_IN_PROGRESS=in-progress
# SESSION_REGEX='^[a-z0-9][a-z0-9._-]{0,47}$'

# Optional overrides of adapter functions, e.g.:
# af_test() { local n="$1" dir="$2"; shift 2; af_run "$n" "$dir" make test "$@"; }
EOF
} > "$SYNC_TMP/conf"

put_generated .agflow.conf "$SYNC_TMP/conf"
sync_project "$SYNC_TMP/conf"
