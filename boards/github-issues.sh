#!/usr/bin/env bash
# agflow board adapter: GitHub issues + labels, no Project.
#
# A ticket is an open issue of $REPO. State comes from labels and open/closed:
#   Todo         open, no agent label
#   In Progress  open, labels <LABEL_AGENT_PREFIX><session> and <LABEL_IN_PROGRESS>
#   in-develop   open, label <LABEL_READY> (merged into the integration branch, not yet published)
#   Done         closed (GitHub closes it via "Closes #n" when the release PR is merged)
# <LABEL_BLOCKED> marks a ticket waiting for a user decision. Labels are created on demand.
#
# Conf keys: REPO (owner/name). Sourced by the kit's lib.sh; see docs/boards.md.

_gh_agent_label() { echo "${LABEL_AGENT_PREFIX}$1"; }

_gh_ensure_label() { # name color description
    gh label create "$1" --repo "$REPO" --color "$2" --description "$3" >/dev/null 2>&1 || true
}

# Moves a ticket to todo | in-progress | in-develop. The Projects board overrides this.
_gh_set_state() { # n state
    case "$2" in
        in-progress)
            _gh_ensure_label "$LABEL_IN_PROGRESS" FBCA04 "Someone is working on it"
            gh issue edit "$1" --repo "$REPO" --add-label "$LABEL_IN_PROGRESS" >/dev/null
            ;;
        todo | in-develop)
            gh issue edit "$1" --repo "$REPO" --remove-label "$LABEL_IN_PROGRESS" >/dev/null 2>&1 || true
            ;;
    esac
}

# Open issues as JSON, filtered locally: GitHub search is slow to index new issues.
_gh_open_issues() {
    gh issue list --repo "$REPO" --state open --limit 500 --json number,title,labels,updatedAt "$@"
}

_gh_jq_defs() {
    cat <<EOF
def names: [.labels[].name];
def is_agent: startswith("$LABEL_AGENT_PREFIX");
def owner: (names | map(select(is_agent) | ltrimstr("$LABEL_AGENT_PREFIX")) | join(","));
def line: "#\(.number)\t\(.title)";
EOF
}

bd_describe() {
    echo "GitHub issues of \`$REPO\` (labels mark state; no Project board)"
}

bd_available() {
    _gh_open_issues --jq "$(_gh_jq_defs)"'
        map(select(names | any(is_agent or . == "'"$LABEL_BLOCKED"'" or . == "'"$LABEL_READY"'") | not))
        | sort_by(.number) | .[] | line'
}

bd_mine() { # session
    gh issue list --repo "$REPO" --state open --limit 500 --label "$(_gh_agent_label "$1")" --json number,title \
        --jq 'sort_by(.number) | .[] | "#\(.number)\t\(.title)"'
}

bd_owner() { # n
    gh issue view "$1" --repo "$REPO" --json labels \
        --jq '[.labels[].name | select(startswith("'"$LABEL_AGENT_PREFIX"'")) | ltrimstr("'"$LABEL_AGENT_PREFIX"'")] | join(",")'
}

bd_show() { # n
    # The issue, then its comments (the plan and its estimate live in a comment).
    gh issue view "$1" --repo "$REPO" || return
    local comments
    comments="$(gh issue view "$1" --repo "$REPO" --comments 2>/dev/null)"
    [[ -n "$comments" ]] && printf '\n--- comments\n%s\n' "$comments"
    return 0
}

bd_take() { # n session branch
    local n="$1" session="$2" branch="$3" label color=7C3AED owner
    label="$(_gh_agent_label "$session")"
    [[ "$session" == antigravity* ]] && color=2563EB
    _gh_ensure_label "$label" "$color" "Ticket taken by session $session"
    gh issue edit "$n" --repo "$REPO" --add-label "$label" >/dev/null
    # Second check: if another session took it at the same moment, the later one backs off.
    sleep "$TAKE_RECHECK_SECONDS"
    owner="$(bd_owner "$n")"
    if [[ "$owner" != "$session" ]]; then
        gh issue edit "$n" --repo "$REPO" --remove-label "$label" >/dev/null
        echo "Another session took ticket #$n at the same time ($owner). Pick another one." >&2
        return 1
    fi
    _gh_set_state "$n" in-progress
    bd_comment "$n" "Taken by **$session**. Branch: \`$branch\`."
}

bd_release() { # n session
    gh issue edit "$1" --repo "$REPO" --remove-label "$(_gh_agent_label "$2")" >/dev/null
    _gh_set_state "$1" todo
    bd_comment "$1" "**$2** released it."
}

bd_done() { # n session
    _gh_ensure_label "$LABEL_READY" 0E8A16 "Merged into $INTEGRATION_BRANCH, not yet published"
    gh issue edit "$1" --repo "$REPO" --add-label "$LABEL_READY" >/dev/null
    _gh_set_state "$1" in-develop
    bd_comment "$1" "Merged into \`$INTEGRATION_BRANCH\` by **$2**. Published when the user asks to deploy."
}

bd_pending() {
    gh issue list --repo "$REPO" --state open --limit 500 --label "$LABEL_READY" --json number,title \
        --jq 'sort_by(.number) | .[] | "#\(.number)\t\(.title)"'
}

bd_release_refs() { # ns…
    local n
    for n in "$@"; do
        echo "Closes #$n — $(gh issue view "$n" --repo "$REPO" --json title --jq .title)"
    done
}

bd_released() { # ns…
    # GitHub already closed them if the release branch is the default one; close any left open.
    local n
    for n in "$@"; do
        if [[ "$(gh issue view "$n" --repo "$REPO" --json state --jq .state)" == OPEN ]]; then
            gh issue close "$n" --repo "$REPO" --comment "Published to \`$RELEASE_BRANCH\`." >/dev/null
        fi
    done
}

bd_new() { # title body
    local url n
    url="$(gh issue create --repo "$REPO" --title "$1" --body "${2:-}")"
    n="${url##*/}"
    _gh_set_state "$n" todo
    echo "$n"
}

bd_comment() { # n text
    gh issue comment "$1" --repo "$REPO" --body "$2" >/dev/null
}

bd_block() { # n text
    _gh_ensure_label "$LABEL_BLOCKED" D93F0B "Waiting for a user decision"
    gh issue edit "$1" --repo "$REPO" --add-label "$LABEL_BLOCKED" >/dev/null
    bd_comment "$1" "**Blocked, waiting for the user:** $2"
}

bd_unblock() { # n
    gh issue edit "$1" --repo "$REPO" --remove-label "$LABEL_BLOCKED" >/dev/null
}

bd_summary() {
    _gh_open_issues --jq "$(_gh_jq_defs)"'
        def ind: "  " + line;
        "Available:", (map(select(names | any(is_agent or . == "'"$LABEL_BLOCKED"'" or . == "'"$LABEL_READY"'") | not)) | sort_by(.number) | .[] | ind),
        "In progress:", (map(select((names | any(is_agent)) and (names | index("'"$LABEL_READY"'") | not))) | sort_by(.number) | .[] | "\(ind)\t[\(owner)] updated \(.updatedAt[0:10])"),
        "Blocked:", (map(select(names | index("'"$LABEL_BLOCKED"'"))) | sort_by(.number) | .[] | ind),
        "In '"$INTEGRATION_BRANCH"', not published:", (map(select(names | index("'"$LABEL_READY"'"))) | sort_by(.number) | .[] | ind)'
}
