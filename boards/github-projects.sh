#!/usr/bin/env bash
# agents-flow board adapter: GitHub Project (v2) + issues + labels.
# requires: github-issues
#
# Same as github-issues (labels for owner, blocked and in-develop), but the state lives in the
# Project's Status field: Todo → In Progress → Done. Done is set by the Project's own workflow
# when GitHub closes the issue.
#
# The Project's internal IDs (project, Status field, options) are discovered with
# `gh project view/field-list` and cached in .agents-flow/cache/board.json (git-ignored).
# Delete that file if the Project changes.
#
# Conf keys:
#   REPO=owner/name
#   BOARD_PROJECT=4                     # Project number
#   BOARD_OWNER=owner                   # defaults to the owner part of REPO
#   BOARD_STATUS_FIELD=Status
#   BOARD_STATUS_TODO=Todo
#   BOARD_STATUS_IN_PROGRESS="In Progress"
# Sourced by .agents-flow/lib.sh; see docs/boards.md.

# shellcheck source=github-issues.sh
if [[ -f "${AF_HOME:-}/boards/github-issues.sh" ]]; then
    source "$AF_HOME/boards/github-issues.sh"
else
    source "$(dirname "${BASH_SOURCE[0]}")/github-issues.sh"
fi

BOARD_OWNER="${BOARD_OWNER:-${REPO%%/*}}"
BOARD_STATUS_FIELD="${BOARD_STATUS_FIELD:-Status}"
BOARD_STATUS_TODO="${BOARD_STATUS_TODO:-Todo}"
BOARD_STATUS_IN_PROGRESS="${BOARD_STATUS_IN_PROGRESS:-In Progress}"

bd_describe() {
    echo "GitHub Project #$BOARD_PROJECT of \`$BOARD_OWNER\` (https://github.com/users/$BOARD_OWNER/projects/$BOARD_PROJECT or the org equivalent), columns Todo → In Progress → Done; each ticket is an issue of \`$REPO\`"
}

# Prints one value of the cached Project IDs: project_id | field_id | option:<name>.
_gp_id() { # key
    local cache
    cache="$(af_cache_dir)/board.json"
    if ! python3 -c '
import json, sys
c = json.load(open(sys.argv[1]))
sys.exit(0 if c.get("project") == sys.argv[2] and c.get("owner") == sys.argv[3] else 1)' \
        "$cache" "$BOARD_PROJECT" "$BOARD_OWNER" 2>/dev/null; then
        _gp_discover > "$cache.tmp" && mv "$cache.tmp" "$cache" || { rm -f "$cache.tmp"; return 1; }
    fi
    python3 -c '
import json, sys
c = json.load(open(sys.argv[1]))
key = sys.argv[2]
value = c["options"].get(key[7:]) if key.startswith("option:") else c.get(key)
if not value:
    sys.exit("agents-flow: no " + key + " in the Project (" + sys.argv[1] + ")")
print(value)' "$cache" "$1"
}

_gp_discover() {
    [[ -n "${BOARD_PROJECT:-}" ]] || { echo "agents-flow: BOARD_PROJECT is not set in .agents-flow.conf" >&2; return 1; }
    local project fields
    project="$(gh project view "$BOARD_PROJECT" --owner "$BOARD_OWNER" --format json)" || return 1
    fields="$(gh project field-list "$BOARD_PROJECT" --owner "$BOARD_OWNER" --format json)" || return 1
    python3 -c '
import json, sys
project, fields = json.loads(sys.argv[1]), json.loads(sys.argv[2])
name = sys.argv[5]
field = next((f for f in fields["fields"] if f["name"] == name and f.get("options")), None)
if field is None:
    sys.exit("agents-flow: the Project has no single-select field named " + name)
print(json.dumps({
    "project": sys.argv[3], "owner": sys.argv[4], "project_id": project["id"],
    "field_id": field["id"], "options": {o["name"]: o["id"] for o in field["options"]},
}, indent=2))' "$project" "$fields" "$BOARD_PROJECT" "$BOARD_OWNER" "$BOARD_STATUS_FIELD"
}

_gh_set_state() { # n state
    local option item
    case "$2" in
        todo) option="$(_gp_id "option:$BOARD_STATUS_TODO")" ;;
        in-progress) option="$(_gp_id "option:$BOARD_STATUS_IN_PROGRESS")" ;;
        *) return 0 ;; # in-develop stays In Progress until the issue is closed
    esac
    [[ -n "$option" ]] || return 1
    item="$(gh project item-add "$BOARD_PROJECT" --owner "$BOARD_OWNER" \
        --url "https://github.com/$REPO/issues/$1" --format json --jq .id)"
    gh project item-edit --project-id "$(_gp_id project_id)" --id "$item" \
        --field-id "$(_gp_id field_id)" --single-select-option-id "$option" >/dev/null
}
