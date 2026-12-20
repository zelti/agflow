#!/usr/bin/env bash
# Stop hook for Claude Code and Antigravity.
#
#   bash "$(dirname "$(git -C "$CLAUDE_PROJECT_DIR" rev-parse --path-format=absolute --git-common-dir)")/.agents-flow/hooks/on-stop.sh" claude
#                                                                         → .claude/settings.json
#   bash "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.agents-flow/hooks/on-stop.sh" antigravity
#                                                                         → .agents/hooks.json
#
# Both paths point at the main folder's copy, also when the agent was started inside a worktree
# (where the agent loads the worktree's own settings and hooks): an agent can't switch off its
# inspector by editing the copy in its room. Antigravity runs hook commands with cwd = .agents/,
# so the path must be absolute (a relative path fails with exit 127 and the hook fails open).
#
# Reads the event JSON on stdin. Works out which ticket the conversation is on (from the cwd or,
# failing that, from the last mention of .worktrees/t<n> in the transcript) and runs
# `flow check <n>`. If it fails, asks the agent to keep working; after 3 attempts in a row it tells
# the agent to stop fixing and report on the ticket, and the next stop is let through so the agent
# never loops forever.
#
# Output modes:
#   claude       exit 0 to allow stopping; exit 2 with the reason on stderr to keep working
#   antigravity  always exit 0; stdout {"decision":"stop"} or {"decision":"continue","reason":…}
set -uo pipefail

agent="${1:-claude}"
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

allow_stop() {
    if [[ "$agent" == "antigravity" ]]; then
        printf '{"decision":"stop"}\n'
    fi
    exit 0
}

keep_working() {
    local message="$1"
    if [[ "$agent" == "antigravity" ]]; then
        python3 -c 'import json, sys; print(json.dumps({"decision": "continue", "reason": sys.argv[1]}))' "$message"
        exit 0
    fi
    printf '%s\n' "$message" >&2
    exit 2
}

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

af_home="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
main_root="$(dirname "$(git -C "$af_home" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)")"
dir="$main_root/.worktrees/t$number"
[[ -d "$dir" ]] || allow_stop

tries_file="$(git -C "$dir" rev-parse --path-format=absolute --git-path check-tries)"

if output="$(bash "$af_home/flow" check "$number" 2>&1)"; then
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
    keep_working "The check of ticket #$number still fails after $MAX_TRIES attempts. Stop fixing: comment on the ticket what fails (.agents-flow/flow check $number shows the details), tell the user, and finish."
fi

keep_working "$output

Attempt $tries of $MAX_TRIES: fix the above before finishing. If the failure does not come from your change, explain it on the ticket."
