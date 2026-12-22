#!/usr/bin/env bash
# Refreshes agflow's managed files in a project that already has it installed.
#
#   ./update.sh [--dry-run | --check] <project-path>
#
# --dry-run shows what would change, with diffs. --check writes nothing either, and exits 3 when
# something would change (0 when the project is up to date): for scripts and the agflow panel.
# Otherwise it also installs this checkout's kit on the machine (install-kit.sh).
#
# Uses the project's .agflow.json (an older .agflow.conf is converted to it) and never touches project-owned files: the conf, AGENTS.md
# outside the agflow markers, a CLAUDE.md with its own content, the extra-*.json files and
# the issue template. Running it twice changes nothing the second time. A 1.x project
# (.agents-flow/, .agents-flow.conf) is migrated to .agflow/ and .agflow.conf.
set -euo pipefail

AF_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY_RUN=false
CHECK=false
PROJECT=""
for arg in "$@"; do
    case "$arg" in
        --dry-run) DRY_RUN=true ;;
        --check) DRY_RUN=true; CHECK=true ;;
        -h | --help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        -*) echo "Unknown option $arg" >&2; exit 1 ;;
        *) PROJECT="$arg" ;;
    esac
done
[[ -n "$PROJECT" ]] || { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
PROJECT="$(cd "$PROJECT" && pwd)"
[[ -f "$PROJECT/.agflow.json" || -f "$PROJECT/.agflow.conf" || -f "$PROJECT/.agents-flow.conf" ]] \
    || { echo "No .agflow.json in $PROJECT: run install.sh first." >&2; exit 1; }

if [[ -z "${AGFLOW_BIN:-}" && -x "$AF_SRC/app/dist/agflow" ]]; then
    bin="$AF_SRC/app/dist/agflow"
else
    # shellcheck source=core/agflow-bin.sh
    source "$AF_SRC/core/agflow-bin.sh"
    bin="$(agflow_bin)"
fi
[[ -n "$bin" ]] || { echo "agflow binary not found: build it (cd $AF_SRC/app && pnpm build) or set AGFLOW_BIN." >&2; exit 1; }

if [[ "$DRY_RUN" != true ]]; then
    AGFLOW_BIN="$bin" bash "$AF_SRC/install-kit.sh" | sed '$d'
fi

args=(kit sync)
[[ "$CHECK" == true ]] && args+=(--check)
[[ "$DRY_RUN" == true && "$CHECK" != true ]] && args+=(--dry-run)
args+=("$PROJECT")

AGFLOW_SRC="$AF_SRC" exec "$bin" "${args[@]}"
