#!/usr/bin/env bash
# Checks a ticket before it is considered finished. Used by the on-stop hooks of Claude Code and
# Antigravity, and runnable by hand:
#
#   flow check <n>            check .worktrees/t<n>
#   flow check <n> --force    check even if nothing changed since the last passing check
#
# Only what the ticket changed against the integration branch is checked (merge-base, untracked
# files included). For each changed file the stack adapter's af_check_plan says what it triggers:
#   test     the worktree's tests (af_test)
#   format   the formatter in check mode, on the changed files only (af_format_check)
#   build    the production build (af_build)
#   bash     bash -n on the file
# Exits 0 if everything passes (or there is nothing to check) and 1 if something fails; details go
# to stderr. A fingerprint of the passing state is kept so the same state is not checked twice.
set -uo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

force=false
args=()
for arg in "$@"; do
    case "$arg" in
        --force) force=true ;;
        *) args+=("$arg") ;;
    esac
done
number="$(check_number "${args[0]:-}")" || exit 1

dir="$(wt_path "$number")"
[[ -d "$dir" ]] || exit 0

state_file="$(git -C "$dir" rev-parse --path-format=absolute --git-path check-ok)"
log_file="$(git -C "$dir" rev-parse --path-format=absolute --git-path check.log)"

base="$(git -C "$dir" merge-base HEAD "$(base_ref)" 2>/dev/null || git -C "$dir" rev-parse HEAD)"
changed="$( { git -C "$dir" diff --name-only "$base"; git -C "$dir" ls-files --others --exclude-standard; } | sort -u)"
[[ -z "$changed" ]] && exit 0

# Fingerprint of the current state: if it passed before, don't check it again.
fingerprint="$( {
    git -C "$dir" rev-parse HEAD
    git -C "$dir" diff "$base"
    git -C "$dir" ls-files --others --exclude-standard -z | xargs -0 -r -I{} sh -c 'cd "$1" && sha1sum "$2"' _ "$dir" {}
} | sha1sum | cut -d' ' -f1)"
if [[ "$force" == false && -f "$state_file" && "$(cat "$state_file")" == "$fingerprint" ]]; then
    exit 0
fi

needs_tests=false
needs_build=false
format_files=()
bash_files=()
while IFS= read -r file; do
    [[ -z "$file" || ! -e "$dir/$file" ]] && continue
    for check in $(af_check_plan "$file"); do
        case "$check" in
            test) needs_tests=true ;;
            build) needs_build=true ;;
            format) format_files+=("$file") ;;
            bash) bash_files+=("$file") ;;
        esac
    done
done <<< "$changed"

flow=".agents-flow/flow"
failures=()
: > "$log_file"

for file in "${bash_files[@]}"; do
    if ! bash -n "$dir/$file" >>"$log_file" 2>&1; then
        failures+=("Syntax error in $file (bash -n)")
    fi
done

if ((${#format_files[@]})) && has_fn af_format_check; then
    if ! (cd "$AF_ROOT" && af_format_check "$number" "$dir" "${format_files[@]}") >>"$log_file" 2>&1; then
        hint="${AF_FORMAT_FIX:+ Fix it with: $flow wt run $number $AF_FORMAT_FIX}"
        failures+=("Formatting is off.$hint")
    fi
fi

if [[ "$needs_build" == true ]] && has_fn af_build; then
    if ! (cd "$AF_ROOT" && af_build "$number" "$dir") >>"$log_file" 2>&1; then
        failures+=("The build failed")
    fi
fi

if [[ "$needs_tests" == true ]]; then
    if ! (cd "$AF_ROOT" && af_test "$number" "$dir") >>"$log_file" 2>&1; then
        failures+=("Tests are failing ($flow wt test $number)")
    fi
fi

if ((${#failures[@]})); then
    {
        echo "Check of ticket #$number: FAILED"
        printf -- '- %s\n' "${failures[@]}"
        echo "Last lines of the log ($log_file):"
        tail -n 40 "$log_file" | sed 's/\x1b\[[0-9;]*m//g'
    } >&2
    exit 1
fi

echo "$fingerprint" > "$state_file"
echo "Check of ticket #$number: OK" >&2
exit 0
