#!/usr/bin/env bash
# Stop hook for Claude Code and Antigravity: checks the ticket the conversation is on before the
# agent finishes. Since kit 2.4 the hook runs in the agflow binary (`agflow hook stop <agent>`,
# app/src/hooks/stop.ts); this forwards the event to it. It lives in the kit installed once per
# machine, outside every project, so an agent can't switch off its inspector by editing a copy.
#
# Without the binary it lets the agent stop, in the agent's format.
set -uo pipefail
agent="${1:-claude}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# agflow-bin.sh is next to hooks/ in the installed kit, in core/ of a checkout.
# shellcheck disable=SC1091
source "$here/agflow-bin.sh" 2>/dev/null || source "$here/../core/agflow-bin.sh" 2>/dev/null || true
bin="$(declare -F agflow_bin >/dev/null && agflow_bin)"
if [[ -z "$bin" ]]; then
    [[ "$agent" == antigravity ]] && printf '{"decision":"stop"}\n'
    exit 0
fi
export AF_HOME="$here"
exec "$bin" hook stop "$agent"
