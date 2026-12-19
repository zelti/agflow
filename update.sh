#!/usr/bin/env bash
# Refreshes agents-flow's managed files in a project that already has it installed.
#
#   ./update.sh [--dry-run] <project-path>
#
# Uses the project's .agents-flow.conf and never touches project-owned files: the conf, AGENTS.md
# outside the agents-flow markers, a CLAUDE.md with its own content, the extra-*.json files and
# the issue template. Running it twice changes nothing the second time.
set -euo pipefail

AF_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY_RUN=false
PROJECT=""
for arg in "$@"; do
    case "$arg" in
        --dry-run) DRY_RUN=true ;;
        -h | --help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        -*) echo "Unknown option $arg" >&2; exit 1 ;;
        *) PROJECT="$arg" ;;
    esac
done
[[ -n "$PROJECT" ]] || { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
PROJECT="$(cd "$PROJECT" && pwd)"
[[ -f "$PROJECT/.agents-flow.conf" ]] || { echo "No .agents-flow.conf in $PROJECT: run install.sh first." >&2; exit 1; }

# shellcheck source=installer/sync.sh
source "$AF_SRC/installer/sync.sh"
sync_project "$PROJECT/.agents-flow.conf"
