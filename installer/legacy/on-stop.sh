#!/usr/bin/env bash
# agflow 1.x path of the stop hook, kept during 2.0.x for sessions and worktrees that were set up
# before the update: forwards to .agflow/hooks/on-stop.sh. Silent, so it does not change the hook's
# output. Removed in 2.1.
exec bash "$(dirname "${BASH_SOURCE[0]}")/../../.agflow/hooks/on-stop.sh" "$@"
