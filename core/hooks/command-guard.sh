#!/usr/bin/env bash
# PreToolUse hook for Antigravity: thin fail-closed forwarder to `agflow hook guard antigravity`.
#
# Lives in the global kit (${XDG_DATA_HOME:-~/.local/share}/agflow/kit/current/hooks/command-guard.sh)
# so projects do not need a PR when guard logic evolves. The actual rules live in TypeScript inside
# the `agflow` binary (`app/src/hooks/guard.ts`).
#
# Fails closed: Antigravity lets a tool through when a hook crashes, exits non-zero or prints
# non-JSON, so this wrapper always emits valid `{"decision": "deny", ...}` with exit 0 whenever
# the `agflow` binary is missing, too old for `hook guard`, or returns malformed output.
set -uo pipefail

deny_json() { # reason
    printf '{"decision": "deny", "reason": "%s"}\n' "$1"
    exit 0
}

bin=""
if [[ -n "${AGFLOW_BIN:-}" ]]; then
    [[ -x "$AGFLOW_BIN" ]] && bin="$AGFLOW_BIN"
elif [[ -x "${HOME:-}/.local/bin/agflow" ]]; then
    bin="$HOME/.local/bin/agflow"
else
    bin="$(command -v agflow 2>/dev/null || true)"
fi

[[ -n "$bin" ]] || deny_json "Blocked: the agflow binary is not installed, so the command guard denies to be safe. Tell the user."

output="$("$bin" hook guard antigravity 2>/dev/null)"
status=$?

if (( status != 0 )) || [[ "$output" != \{*\"decision\"* ]]; then
    deny_json "Blocked: the agflow command guard failed (or agflow is too old for 'hook guard'), so it denies the command to be safe. Tell the user."
fi
printf '%s\n' "$output"
