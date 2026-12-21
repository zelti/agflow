#!/usr/bin/env bash
# agflow 1.x path of the command guard, kept during 2.0.x for sessions and worktrees that were set
# up before the update: forwards to .agflow/hooks/command-guard.sh. Fails closed like the guard
# itself when the new copy is missing. Removed in 2.1.
guard="$(dirname "${BASH_SOURCE[0]}")/../../.agflow/hooks/command-guard.sh"
[[ -f "$guard" ]] || { printf '{"decision": "deny", "reason": "%s"}\n' "Blocked: the agflow command guard is missing (.agflow/hooks/command-guard.sh). Tell the user."; exit 0; }
exec bash "$guard" "$@"
