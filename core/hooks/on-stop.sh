#!/usr/bin/env bash
# Stop hook for Claude Code and Antigravity.
#
# Since 2.1 it lives in the kit installed once per machine
# (${XDG_DATA_HOME:-~/.local/share}/agflow/kit/current/hooks/on-stop.sh), outside every project:
# an agent can't switch off its inspector by editing a copy in its room. The projects'
# .claude/settings.json and .agents/hooks.json call it by that path, with "claude" or "antigravity"
# as the argument; when the kit is missing they let the agent stop.
#
# Reads the event JSON on stdin. Works out which ticket the conversation is on (from the cwd or,
# failing that, from the last mention of .worktrees/t<n> in the transcript) and runs
# `crew check <n>`. If it fails, asks the agent to keep working; after 3 attempts in a row it tells
# the agent to stop fixing and report on the ticket, and the next stop is let through so the agent
# never loops forever.
#
# The answer's format is the agent's: <agent>_stop in agents/<agent>.sh (claude: exit 2 with the
# reason on stderr to keep working; antigravity: JSON on stdout).
set -uo pipefail

agent="${1:-claude}"
[[ "$agent" =~ ^[a-z0-9_]+$ ]] || exit 0
# agents/ is next to hooks/ in the installed kit, and at the repository's top in a checkout.
for adapter in "$(dirname "${BASH_SOURCE[0]}")/../agents/$agent.sh" "$(dirname "${BASH_SOURCE[0]}")/../../agents/$agent.sh"; do
    # shellcheck disable=SC1090
    [[ -f "$adapter" ]] && { source "$adapter"; break; }
done
# Without the agent's adapter there is no way to answer in its format: let it stop.
declare -F "${agent}_stop" >/dev/null || exit 0
input="$(cat)"
MAX_TRIES=3

field() {
    printf '%s' "$input" | python3 -c '
import json, sys
data = json.load(sys.stdin)
for key in sys.argv[1:]:
    value = data.get(key)
    if value not in (None, ""):
        print(value)
        break
' "$@" 2>/dev/null
}

allow_stop() { "${agent}_stop" allow; }

keep_working() { "${agent}_stop" continue "$1"; }

cwd="$(field cwd)"
number=""
if [[ "$cwd" =~ /\.worktrees/t([0-9]+)(/|$) ]]; then
    number="${BASH_REMATCH[1]}"
else
    transcript="$(field transcript_path transcriptPath)"
    if [[ -n "$transcript" && -f "$transcript" ]]; then
        number="$(tail -c 2000000 "$transcript" | grep -oE '\.worktrees/t[0-9]+' | tail -n 1 | grep -oE '[0-9]+$')"
    fi
fi
[[ -z "$number" ]] && allow_stop

# The kit is installed once per machine (2.1); the project is the agent's: its folder from the
# event, or the hook's working folder (the project, or .agents/ inside it for Antigravity).
af_home="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
from="${cwd:-${CLAUDE_PROJECT_DIR:-$PWD}}"
[[ -d "$from" ]] || from="$PWD"
main_root="${AF_ROOT:-$(dirname "$(git -C "$from" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)")}"
[[ -n "$main_root" && "$main_root" != "." ]] || allow_stop
export AF_ROOT="$main_root"
dir="$main_root/.worktrees/t$number"
[[ -d "$dir" ]] || allow_stop

tries_file="$(git -C "$dir" rev-parse --path-format=absolute --git-path check-tries)"

if output="$(bash "$af_home/crew" check "$number" 2>&1)"; then
    rm -f "$tries_file"
    allow_stop
fi

tries=$(( $(cat "$tries_file" 2>/dev/null || echo 0) + 1 ))
echo "$tries" > "$tries_file"
if (( tries > MAX_TRIES + 1 )); then
    rm -f "$tries_file"
    allow_stop
fi
if (( tries > MAX_TRIES )); then
    keep_working "The check of ticket #$number still fails after $MAX_TRIES attempts. Stop fixing: comment on the ticket what fails (.agflow/crew check $number shows the details), tell the user, and finish."
fi

keep_working "$output

Attempt $tries of $MAX_TRIES: fix the above before finishing. If the failure does not come from your change, explain it on the ticket."
