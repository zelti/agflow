#!/usr/bin/env bash
# agflow shared library. Sourced by crew, ticket.sh, worktree.sh and check.sh.
#
# Since 2.1 these scripts live once per machine (install-kit.sh puts them in
# ~/.local/share/agflow/kit/<version>/), not in each project. The project is the one in
# AF_ROOT (the project's .agflow/crew exports it) or, failing that, the git repository of the
# current folder.
#
# Loads, in this order:
#   1. defaults;
#   2. the project's .agflow.conf (in its main folder);
#   3. the stack adapter (adapters/<ADAPTER>.sh), the board adapter (boards/<BOARD>.sh) and the
#      agent adapters (agents/<name>.sh, for each name in AGENTS);
#   4. the conf again, so functions defined there override the adapter's (e.g. af_test() { make test; }).
#
# Variables available to adapters:
#   AF_HOME   folder holding these scripts (the installed kit)
#   AF_ROOT   main repository folder (never a worktree), where .worktrees/ lives
#   AF_CONF   path of the loaded .agflow.conf

# --- locations -------------------------------------------------------------------------------

AF_HOME="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -z "${AF_ROOT:-}" ]]; then
    AF_ROOT="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)")"
fi
if [[ -z "$AF_ROOT" || "$AF_ROOT" == "." ]]; then
    echo "agflow: $PWD is not inside a git repository; run .agflow/crew from the project." >&2
    exit 1
fi
export AF_ROOT
AF_CONF="${AF_CONF:-$AF_ROOT/.agflow.conf}"

# --- defaults --------------------------------------------------------------------------------

REPO=""
BOARD="local"
ADAPTER="node"
AGENTS="claude antigravity"
SITE_NAME="$(basename "$AF_ROOT")"
INTEGRATION_BRANCH="develop"
RELEASE_BRANCH="main"
REMOTE="origin"
SESSION_REGEX='^[a-z0-9][a-z0-9._-]{0,47}$'
LABEL_AGENT_PREFIX="agent:"
LABEL_BLOCKED="blocked"
LABEL_READY="in-develop"
LABEL_IN_PROGRESS="in-progress"
TAKE_RECHECK_SECONDS=2

# shellcheck disable=SC1090
[[ -f "$AF_CONF" ]] && source "$AF_CONF"

# --- helpers ---------------------------------------------------------------------------------

die() { echo "$*" >&2; exit 1; }
warn() { echo "agflow: $*" >&2; }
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

# Session names. A session is one agent conversation working on one ticket. Its name is either the
# one the user gave it (e.g. their terminal tab's name) or, when none is given, an automatic one:
#   <agent>-<first 4 chars of the session id>-t<ticket>      e.g. claude-fd71-t12
# The agent kind and session id come from the environment (AF_AGENT / AF_SESSION_ID override them).

session_kind() {
    local agent
    if [[ -n "${AF_AGENT:-}" ]]; then echo "$AF_AGENT"; return; fi
    for agent in $AGENTS; do
        if "${agent}_detect"; then echo "$agent"; return; fi
    done
    [[ -n "${AI_AGENT:-}" ]] && echo "${AI_AGENT%%[_-]*}"
}

session_id() {
    local id="${AF_SESSION_ID:-}" agent
    if [[ -z "$id" ]]; then
        for agent in $AGENTS; do
            id="$("${agent}_session_id")"
            [[ -n "$id" ]] && break
        done
    fi
    id="$(tr -cd 'a-z0-9' <<< "${id,,}")"
    echo "${id:0:4}"
}

# Automatic name for ticket <n>, or nothing if the environment doesn't tell who we are.
session_auto() { # n
    local kind id
    kind="$(session_kind)"
    id="$(session_id)"
    [[ -n "$kind" && -n "$id" ]] || return 1
    echo "$kind-$id-t$1"
}

# Normalizes and validates a session name (given, or automatic for ticket <n>) and prints it.
check_session() { # given [n]
    local session="${1:-}"
    if [[ -z "$session" ]]; then
        [[ -n "${2:-}" ]] && session="$(session_auto "$2")"
        [[ -n "$session" ]] || die "Can't tell which session this is: pass a session name (e.g. the name of the user's terminal tab), or set AF_AGENT and AF_SESSION_ID."
    fi
    session="${session,,}"
    session="${session// /-}"
    if [[ ! "$session" =~ $SESSION_REGEX ]]; then
        die "Invalid session name '$session': use lowercase letters, digits, '-', '.' or '_' (regex: $SESSION_REGEX)."
    fi
    echo "$session"
}

check_number() {
    [[ "${1:-}" =~ ^[0-9]+$ ]] || die "Missing or invalid ticket number: '${1:-}'"
    echo "$1"
}

# Shared cache for board adapters (git-ignored, shared by all worktrees).
af_cache_dir() {
    # agflow 1.x cached in .agents-flow/cache/ of the main folder, which the 2.0 .gitignore no longer
    # covers. A cache is rebuilt on demand: drop the old one. (Goes away in 2.1.)
    if [[ -d "$AF_ROOT/.agents-flow/cache" ]]; then
        rm -rf "$AF_ROOT/.agents-flow/cache"
        rmdir "$AF_ROOT/.agents-flow" 2>/dev/null || true
    fi
    mkdir -p "$AF_ROOT/.agflow/cache"
    echo "$AF_ROOT/.agflow/cache"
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

# Required contract for stack adapters (af_*) and board adapters (bd_*), checked on load.
# Optional functions (af_format_check, af_build, af_site_url, af_describe, bd_show) are guarded
# with has_fn by the scripts that call them.
AF_ADAPTER_API=(af_setup af_teardown af_run af_test af_check_plan)
# Agent adapters: each function is prefixed with the agent's name (claude_detect…).
AF_AGENT_API=(detect session_id stop skills_dir settings_file install)
AF_BOARD_API=(
    bd_describe bd_available bd_mine bd_owner bd_take bd_release bd_done
    bd_pending bd_release_refs bd_released bd_new bd_comment bd_block
    bd_unblock bd_summary
)

af_validate_api() { # kind name functions…
    local kind="$1" name="$2" fn missing=()
    shift 2
    for fn in "$@"; do
        has_fn "$fn" || missing+=("$fn")
    done
    if ((${#missing[@]})); then
        local joined
        printf -v joined '%s, ' "${missing[@]}"
        die "agflow: $kind '$name' lacks ${joined%, }"
    fi
}

af_load_file() { # kind name
    local kind="$1" name="$2" file
    file="$AF_HOME/${kind}s/$name.sh"
    # Running from the agflow repo itself (core/): adapters/ and boards/ are next to it.
    [[ -f "$file" ]] || file="$AF_HOME/../${kind}s/$name.sh"
    [[ -f "$file" ]] || die "agflow: $kind '$name' not found in $AF_HOME/${kind}s/."
    # shellcheck disable=SC1090
    source "$file"
    case "$kind" in
        adapter) af_validate_api "$kind" "$name" "${AF_ADAPTER_API[@]}" ;;
        board) af_validate_api "$kind" "$name" "${AF_BOARD_API[@]}" ;;
        agent) af_validate_api "$kind" "$name" "${AF_AGENT_API[@]/#/${name}_}" ;;
    esac
}

af_load_file adapter "$ADAPTER"
af_load_file board "$BOARD"
for _agent in $AGENTS; do af_load_file agent "$_agent"; done
unset _agent
# Project overrides win over adapter functions.
# shellcheck disable=SC1090
[[ -f "$AF_CONF" ]] && source "$AF_CONF"
true
