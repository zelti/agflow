#!/usr/bin/env bash
# Installs agflow in a project.
#
#   ./install.sh [--dry-run] [--yes] <project-path>
#
# The first time it asks for the repository, the board, the stack adapter and the site name, and
# writes .agflow.json (owned by the project afterwards). Then it writes every managed file,
# exactly like update.sh. If the conf already exists, it is reused and nothing is asked.
#
# Answers can come from the environment instead of the prompts: REPO, BOARD, BOARD_PROJECT,
# STACK_ADAPTER, SITE_NAME, INTEGRATION_BRANCH, RELEASE_BRANCH. With --yes, missing answers take their
# default. --dry-run prints what would be written and writes nothing.
set -euo pipefail

AF_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -z "${AGFLOW_BIN:-}" && -x "$AF_SRC/app/dist/agflow" ]]; then
    bin="$AF_SRC/app/dist/agflow"
else
    # shellcheck source=core/agflow-bin.sh
    source "$AF_SRC/core/agflow-bin.sh"
    bin="$(agflow_bin)"
fi
[[ -n "$bin" ]] || { echo "agflow binary not found: build it (cd $AF_SRC/app && pnpm build) or set AGFLOW_BIN." >&2; exit 1; }

AGFLOW_SRC="$AF_SRC" AGFLOW_BIN="$bin" exec "$bin" kit init "$@"
