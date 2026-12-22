#!/usr/bin/env bash
# The agflow hooks installed once per user (kit 2.3), in the agent's own config rather than in each
# project: ~/.claude/settings.json and ~/.gemini/config/hooks.json call this file.
#
#   global.sh <agent> stop|guard      (the hook event JSON on stdin)
#
# Those hooks run in every repository the user opens, so this file first steps aside:
#   - in a repository without .agflow.json or .agflow.conf (not an agflow project): allow, without starting anything
#     else. A read-only session started by the panel (AGFLOW_READ_ONLY=1) is guarded anyway.
#   - in a project that still carries agflow's hooks in its own files (AGENT_SETUP=project, or not
#     updated since 2.2): allow, because the project's hook does the work and must not run twice.
# Otherwise it runs the kit's hook (on-stop.sh or command-guard.sh) with the same input.
set -uo pipefail

agent="${1:-}"
kind="${2:-}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
input="$(cat)"

pass() {
    case "$agent:$kind" in
        antigravity:guard) printf '{"decision":"allow"}\n' ;;
        antigravity:stop) printf '{"decision":"stop"}\n' ;;
    esac
    exit 0
}

[[ "$agent" == claude || "$agent" == antigravity ]] && [[ "$kind" == stop || "$kind" == guard ]] || exit 0

# The folder the agent works in: the event's cwd, else what the agent tells hooks, else ours.
from=""
if [[ "$input" =~ \"cwd\"[[:space:]]*:[[:space:]]*\"([^\"]+)\" ]]; then from="${BASH_REMATCH[1]}"; fi
[[ -n "$from" && -d "$from" ]] || from="${CLAUDE_PROJECT_DIR:-$PWD}"
common="$(git -C "$from" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)"
root="${common%/*}"

if [[ -z "$common" || ! ( -f "$root/.agflow.json" || -f "$root/.agflow.conf" ) ]]; then
    [[ "$kind" == guard && "${AGFLOW_READ_ONLY:-}" == 1 ]] || pass
fi

# The project's own copy of agflow's hooks (in the agent's working folder: a worktree has its own).
top="$(git -C "$from" rev-parse --show-toplevel 2>/dev/null || echo "$root")"
case "$agent" in
    claude) own="$top/.claude/settings.json" ;;
    antigravity) own="$top/.agents/hooks.json" ;;
esac
case "$kind" in
    stop) marker='hooks/on-stop.sh' ;;
    guard) marker='hooks/command-guard.sh' ;;
esac
[[ -n "$common" ]] && grep -qsF "$marker" "$own" && pass

case "$kind" in
    stop) printf '%s' "$input" | { cd "$from" && CLAUDE_PROJECT_DIR="${CLAUDE_PROJECT_DIR:-$from}" exec bash "$here/on-stop.sh" "$agent"; } ;;
    guard) printf '%s' "$input" | exec bash "$here/command-guard.sh" ;;
esac
