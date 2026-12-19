#!/usr/bin/env bash
# agents-flow shared library. Sourced by flow, ticket.sh, worktree.sh and check.sh.
#
# Loads, in this order:
#   1. defaults;
#   2. the project's .agents-flow.conf (next to the .agents-flow/ folder these scripts live in);
#   3. the stack adapter (adapter.sh) and the board adapter (board.sh);
#   4. the conf again, so functions defined there override the adapter's (e.g. af_test() { make test; }).
#
# Variables available to adapters:
#   AF_HOME   folder holding these scripts (.agents-flow/)
#   AF_ROOT   main repository folder (never a worktree), where .worktrees/ lives
#   AF_CONF   path of the loaded .agents-flow.conf

# --- locations -------------------------------------------------------------------------------

AF_HOME="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AF_CHECKOUT="$(dirname "$AF_HOME")"
AF_ROOT="$(dirname "$(git -C "$AF_HOME" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)")"
if [[ -z "$AF_ROOT" || "$AF_ROOT" == "." ]]; then
    echo "agents-flow: $AF_HOME is not inside a git repository." >&2
    exit 1
fi
AF_CONF="${AF_CONF:-$AF_CHECKOUT/.agents-flow.conf}"
[[ -f "$AF_CONF" ]] || AF_CONF="$AF_ROOT/.agents-flow.conf"

# --- defaults --------------------------------------------------------------------------------

REPO=""
BOARD="local"
ADAPTER="node"
SITE_NAME="$(basename "$AF_ROOT")"
INTEGRATION_BRANCH="develop"
RELEASE_BRANCH="main"
REMOTE="origin"
SESSION_REGEX='^(claude|antigravity)(-[a-z0-9]+)?$'
LABEL_AGENT_PREFIX="agent:"
LABEL_BLOCKED="blocked"
LABEL_READY="in-develop"
LABEL_IN_PROGRESS="in-progress"
TAKE_RECHECK_SECONDS=2

# shellcheck disable=SC1090
[[ -f "$AF_CONF" ]] && source "$AF_CONF"

# --- helpers ---------------------------------------------------------------------------------

die() { echo "$*" >&2; exit 1; }
warn() { echo "agents-flow: $*" >&2; }
has_fn() { declare -F "$1" >/dev/null; }

# Path of a ticket's worktree.
wt_path() { echo "$AF_ROOT/.worktrees/t$1"; }

# Path of a worktree relative to the main folder (handy for messages).
wt_rel() { echo ".worktrees/t$1"; }

# Ref new branches start from and checks diff against: <remote>/<integration> if it exists.
base_ref() {
    if git -C "$AF_ROOT" show-ref -q --verify "refs/remotes/$REMOTE/$INTEGRATION_BRANCH"; then
        echo "$REMOTE/$INTEGRATION_BRANCH"
    else
        echo "$INTEGRATION_BRANCH"
    fi
}

# Validates a session name and prints it.
check_session() {
    local session="${1:-}"
    if [[ ! "$session" =~ $SESSION_REGEX ]]; then
        die "Invalid session '$session'. Use claude, antigravity, or claude-2, antigravity-1… (regex: $SESSION_REGEX)"
    fi
    echo "$session"
}

check_number() {
    [[ "${1:-}" =~ ^[0-9]+$ ]] || die "Missing or invalid ticket number: '${1:-}'"
    echo "$1"
}

# Shared cache for board adapters (git-ignored, shared by all worktrees).
af_cache_dir() {
    mkdir -p "$AF_ROOT/.agents-flow/cache"
    echo "$AF_ROOT/.agents-flow/cache"
}

# --- code host (GitHub in v1; a GitLab host would replace these functions) -------------------

host_pr_create() { # base head title body
    gh pr create --repo "$REPO" --base "$1" --head "$2" --title "$3" --body "$4"
}

host_pr_checks() { # pr
    gh pr checks "$1" --repo "$REPO"
}

host_pr_merge() { # pr
    gh pr merge "$1" --repo "$REPO" --merge
}

host_pr_summary() {
    [[ -n "$REPO" ]] && command -v gh >/dev/null || return 0
    echo "Open PRs:"
    gh pr list --repo "$REPO" --state open --json number,title,headRefName,baseRefName,statusCheckRollup \
        --jq '.[] | "  #\(.number)\t\(.title)\t\(.headRefName) → \(.baseRefName)\tCI: \([.statusCheckRollup[]?.conclusion] | unique | join(",") | if . == "" then "pending" else . end)"' \
        || warn "could not list pull requests"
}

# --- adapters ---------------------------------------------------------------------------------

af_load_file() { # kind name
    local kind="$1" name="$2" file
    file="$AF_HOME/$kind.sh"
    # Running from the agents-flow repo itself: use adapters/ and boards/ directly.
    [[ -f "$file" ]] || file="$AF_HOME/../${kind}s/$name.sh"
    [[ -f "$file" ]] || die "agents-flow: $kind '$name' not found ($AF_HOME/$kind.sh)."
    # shellcheck disable=SC1090
    source "$file"
}

af_load_file adapter "$ADAPTER"
af_load_file board "$BOARD"
# Project overrides win over adapter functions.
# shellcheck disable=SC1090
[[ -f "$AF_CONF" ]] && source "$AF_CONF"
true
