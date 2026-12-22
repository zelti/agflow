#!/usr/bin/env bash
# crew ticket: tickets on the board. Since kit 2.4 the commands and the boards (local,
# github-issues, github-projects) are in the agflow binary (app/src/kit/); this forwards to it.
# `crew ticket help` lists the commands.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=agflow-bin.sh
source "$here/agflow-bin.sh"
bin="$(agflow_bin)"
if [[ -z "$bin" ]]; then
    echo "agflow: the agflow binary is not installed, and since kit 2.4 the ticket commands run in it. Install agflow (see its README) or set AGFLOW_BIN." >&2
    exit 1
fi
export AF_HOME="$here"
exec "$bin" crew ticket "$@"
