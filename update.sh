#!/usr/bin/env bash
# Refreshes agflow's managed files in a project that already has it installed.
#
#   ./update.sh [--dry-run] <project-path>
#
# Uses the project's .agflow.conf and never touches project-owned files: the conf, AGENTS.md
# outside the agflow markers, a CLAUDE.md with its own content, the extra-*.json files and
# the issue template. Running it twice changes nothing the second time. A 1.x project
# (.agents-flow/, .agents-flow.conf) is migrated to .agflow/ and .agflow.conf.
set -euo pipefail

AF_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY_RUN=false
PROJECT=""
for arg in "$@"; do
    case "$arg" in
        --dry-run) DRY_RUN=true ;;
        -h | --help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        -*) echo "Unknown option $arg" >&2; exit 1 ;;
        *) PROJECT="$arg" ;;
    esac
done
[[ -n "$PROJECT" ]] || { sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
PROJECT="$(cd "$PROJECT" && pwd)"
conf="$PROJECT/.agflow.conf"
[[ -f "$conf" ]] || conf="$PROJECT/.agents-flow.conf" # agflow 1.x: sync_project migrates it
[[ -f "$conf" ]] || { echo "No .agflow.conf in $PROJECT: run install.sh first." >&2; exit 1; }

# shellcheck source=installer/sync.sh
source "$AF_SRC/installer/sync.sh"
sync_project "$conf"
