#!/usr/bin/env bash
# Installs (or removes) agflow's skills and hooks in each agent's user config (kit 2.3+).
#
#   global.sh install <kit folder> | remove
#
# Thin wrapper forwarding to `agflow kit global` (TypeScript, zero python3).
set -euo pipefail

src="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [[ -z "${AGFLOW_BIN:-}" && -x "$src/app/dist/agflow" ]]; then
    bin="$src/app/dist/agflow"
else
    # shellcheck source=core/agflow-bin.sh
    source "$src/core/agflow-bin.sh"
    bin="$(agflow_bin)"
fi
[[ -n "$bin" ]] || { echo "agflow binary not found: build it (cd $src/app && pnpm build) or set AGFLOW_BIN." >&2; exit 1; }

AGFLOW_SRC="$src" exec "$bin" kit global "$@"
