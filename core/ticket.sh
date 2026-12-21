#!/usr/bin/env bash
# Tickets on the board (the board adapter decides where they live).
#
# <session> names the agent session. Give the name the user chose (e.g. their terminal tab's) or
# leave it out: flow then uses <agent>-<4 chars of the session id>-t<n>, e.g. claude-fd71-t12.
#
#   flow ticket whoami [<n>]                the automatic session name (for ticket <n>)
#   flow ticket available                  open tickets nobody took
#   flow ticket mine <session>             open tickets taken by that session
#   flow ticket show <n>                   title, state and body of a ticket
#   flow ticket take <n> [<session>] <branch>  claim it, move it to In Progress, create .worktrees/t<n>
#   flow ticket release <n> [<session>]    back to Todo (only your own tickets)
#   flow ticket done <n> [<session>]       after the merge into the integration branch: mark it in-develop
#   flow ticket finish <n>                 delete the worktree, its site, its databases and local branch
#   flow ticket block <n> "<question>"     comment the question and mark the ticket blocked
#   flow ticket unblock <n>                remove the blocked mark once the user answered
#   flow ticket comment <n> "<text>"       comment on a ticket
#   flow ticket pending                    tickets in the integration branch, not yet published
#   flow ticket board                      summary: available, in progress, blocked, in-develop, open PRs
#   flow ticket publish                    ONLY when the user asked to deploy: open the release PR
#   flow ticket published                  after the release PR is merged: close the published tickets
#   flow ticket new [--number] "<title>" "<body>"  create a ticket; --number prints only its number
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

pending_numbers() {
    bd_pending | grep -oE '^#[0-9]+' | tr -d '#' || true
}

cmd="${1:-}"
[[ $# -gt 0 ]] && shift
case "$cmd" in
    whoami)
        if [[ -n "${1:-}" ]]; then
            session_auto "$(check_number "$1")" || die "Can't tell which session this is (no agent or session id in the environment)."
        else
            kind="$(session_kind)"; id="$(session_id)"
            [[ -n "$kind" && -n "$id" ]] || die "Can't tell which session this is (no agent or session id in the environment)."
            echo "$kind-$id-t<n>"
        fi
        ;;
    available)
        bd_available
        ;;
    mine)
        bd_mine "$(check_session "${1:?Missing the session name}")"
        ;;
    show)
        number="$(check_number "${1:-}")"
        has_fn bd_show || die "The '$BOARD' board has no 'show'; open the ticket in its own UI."
        bd_show "$number"
        ;;
    take)
        number="$(check_number "${1:-}")"
        if [[ $# -ge 3 ]]; then
            session="$(check_session "$2" "$number")"
            branch="$3"
        else
            session="$(check_session "" "$number")"
            branch="${2:?Missing branch, e.g. feat/$number-short-description}"
        fi
        owner="$(bd_owner "$number")"
        if [[ -n "$owner" && "$owner" != "$session" ]]; then
            die "Ticket #$number is already taken by: $owner. Pick another one."
        fi
        # bd_take is race-safe: it fails if another session took the ticket at the same moment.
        bd_take "$number" "$session" "$branch"
        echo "Ticket #$number taken by $session and moved to In Progress."
        echo "Session: $session (tell the user, so they can name their terminal tab the same)."
        bash "$AF_HOME/worktree.sh" create "$number" "$branch"
        ;;
    release)
        number="$(check_number "${1:-}")"
        session="$(check_session "${2:-}" "$number")"
        if [[ "$(bd_owner "$number")" != "$session" ]]; then
            die "Ticket #$number does not belong to $session; not releasing it."
        fi
        bd_release "$number" "$session"
        echo "Ticket #$number is back in Todo."
        ;;
    done)
        number="$(check_number "${1:-}")"
        session="$(check_session "${2:-}" "$number")"
        bd_done "$number" "$session"
        echo "Ticket #$number marked $LABEL_READY. It is published when the user asks to deploy."
        ;;
    finish)
        bash "$AF_HOME/worktree.sh" delete "$(check_number "${1:-}")"
        ;;
    block)
        number="$(check_number "${1:-}")"
        bd_block "$number" "${2:?Missing the question for the user}"
        echo "Ticket #$number marked $LABEL_BLOCKED. Ask the user the same question."
        ;;
    unblock)
        number="$(check_number "${1:-}")"
        bd_unblock "$number"
        echo "Ticket #$number is no longer $LABEL_BLOCKED."
        ;;
    comment)
        number="$(check_number "${1:-}")"
        bd_comment "$number" "${2:?Missing the comment text}"
        ;;
    pending)
        bd_pending
        ;;
    board)
        bd_summary
        host_pr_summary
        ;;
    publish)
        [[ -n "$REPO" ]] || die "No REPO in .agents-flow.conf: merge $INTEGRATION_BRANCH into $RELEASE_BRANCH by hand, then run 'flow ticket published'."
        mapfile -t numbers < <(pending_numbers)
        if ((${#numbers[@]} == 0)); then
            warn "No ticket is marked $LABEL_READY. Make sure $INTEGRATION_BRANCH has changes before publishing."
            refs="No tickets marked."
        else
            refs="$(bd_release_refs "${numbers[@]}")"
        fi
        host_pr_create "$RELEASE_BRANCH" "$INTEGRATION_BRANCH" \
            "Publish $INTEGRATION_BRANCH to $RELEASE_BRANCH" \
            "$(printf 'Deploy requested by the user.\n\n%s\n' "$refs")"
        ;;
    published)
        mapfile -t numbers < <(pending_numbers)
        if ((${#numbers[@]})); then
            bd_released "${numbers[@]}"
        fi
        echo "Published tickets closed: ${numbers[*]:-none}."
        ;;
    new)
        only_number=false
        [[ "${1:-}" == --number ]] && { only_number=true; shift; }
        title="${1:?Missing the title}"
        number="$(bd_new "$title" "${2:-}")"
        if [[ "$only_number" == true ]]; then echo "$number"; else echo "Created ticket #$number: $title"; fi
        ;;
    help | -h | --help)
        sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
        ;;
    *)
        sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
        exit 1
        ;;
esac
