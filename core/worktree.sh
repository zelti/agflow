#!/usr/bin/env bash
# Disposable worktrees, one per ticket, in .worktrees/ (git-ignored) of the main folder.
#
#   flow wt create <n> <branch>   create .worktrees/t<n> from <remote>/<integration branch> and set it
#                                 up with the stack adapter (deps, build, own databases, own site)
#   flow wt delete <n>            remove its site, databases, worktree and local branch
#   flow wt list                  active worktrees
#   flow wt test <n> [args]       the worktree's tests (against its own test database)
#   flow wt run <n> <cmd…>        run a command in the worktree's environment
#   flow wt url <n>               the worktree's local site, if the stack has one
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

cmd="${1:-}"
[[ $# -gt 0 ]] && shift
case "$cmd" in
    create)
        number="$(check_number "${1:-}")"
        branch="${2:?Missing the branch name}"
        dir="$(wt_path "$number")"
        if [[ -d "$dir" ]]; then
            echo "$dir already exists."
            exit 0
        fi
        if git -C "$AF_ROOT" remote get-url "$REMOTE" >/dev/null 2>&1; then
            git -C "$AF_ROOT" fetch -q "$REMOTE"
        fi
        mkdir -p "$AF_ROOT/.worktrees"
        if git -C "$AF_ROOT" show-ref -q --verify "refs/heads/$branch"; then
            git -C "$AF_ROOT" worktree add -q "$dir" "$branch"
        else
            git -C "$AF_ROOT" worktree add -q --no-track -b "$branch" "$dir" "$(base_ref)"
        fi
        if ! af_setup "$number" "$dir"; then
            warn "the worktree was created but its setup failed; fix it and run the setup steps by hand."
            exit 1
        fi
        echo "Folder:  $dir"
        echo "Branch:  $branch"
        if has_fn af_site_url; then
            echo "Site:    $(af_site_url "$number")"
        fi
        if has_fn af_describe; then
            af_describe "$number" "$dir"
        fi
        ;;
    delete)
        number="$(check_number "${1:-}")"
        dir="$(wt_path "$number")"
        branch=""
        if [[ -d "$dir" ]]; then
            if [[ -n "$(git -C "$dir" status --porcelain)" ]]; then
                die "$dir has uncommitted changes; not deleting it."
            fi
            branch="$(git -C "$dir" branch --show-current)"
        fi
        af_teardown "$number" "$dir"
        if [[ -d "$dir" ]]; then
            git -C "$AF_ROOT" worktree remove "$dir"
            if [[ -n "$branch" ]] && git -C "$AF_ROOT" branch -D "$branch" >/dev/null; then
                echo "Local branch $branch deleted (the remote one stays)."
            fi
        fi
        git -C "$AF_ROOT" worktree prune
        echo "Worktree of ticket #$number deleted."
        ;;
    list)
        git -C "$AF_ROOT" worktree list
        ;;
    test)
        number="$(check_number "${1:-}")"
        shift
        [[ -d "$(wt_path "$number")" ]] || die "No worktree for ticket #$number (create it with: flow ticket take)."
        af_test "$number" "$(wt_path "$number")" "$@"
        ;;
    run)
        number="$(check_number "${1:-}")"
        shift
        [[ -d "$(wt_path "$number")" ]] || die "No worktree for ticket #$number (create it with: flow ticket take)."
        [[ $# -gt 0 ]] || die "Missing the command to run."
        af_run "$number" "$(wt_path "$number")" "$@"
        ;;
    url)
        number="$(check_number "${1:-}")"
        has_fn af_site_url || die "The '$ADAPTER' adapter has no local site."
        af_site_url "$number"
        ;;
    help | -h | --help)
        sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
        ;;
    *)
        sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
        exit 1
        ;;
esac
