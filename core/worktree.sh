#!/usr/bin/env bash
# Disposable worktrees, one per ticket, in .worktrees/ (git-ignored) of the main folder.
#
#   crew wt create <n> <branch>   create .worktrees/t<n> from <remote>/<integration branch> and set it
#                                 up with the stack adapter (deps, build, own databases, own site)
#   crew wt setup <n>             run the adapter's setup again on an existing worktree, e.g. after
#                                 create failed half-way (Laravel: recreates its databases from main)
#   crew wt delete <n>            remove its site, databases, worktree and local branch
#   crew wt list                  active worktrees
#   crew wt test <n> [args]       the worktree's tests (against its own test database)
#   crew wt run <n> <cmd…>        run a command in the worktree's environment
#   crew wt url <n>               the worktree's local site, if the stack has one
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
            echo "$dir already exists (if its setup failed, run: .agflow/crew wt setup $number)."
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
            warn "the worktree $dir was created but its setup failed (dependencies, databases or site may be missing). Fix the cause (e.g. start the services it needs) and run: .agflow/crew wt setup $number"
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
    setup)
        number="$(check_number "${1:-}")"
        dir="$(wt_path "$number")"
        [[ -d "$dir" ]] || die "No worktree for ticket #$number (create it with: .agflow/crew ticket take)."
        af_setup "$number" "$dir" || die "The setup of $dir failed again; see the output above."
        echo "Worktree of ticket #$number set up again."
        if has_fn af_site_url; then
            echo "Site:    $(af_site_url "$number")"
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
        [[ -d "$(wt_path "$number")" ]] || die "No worktree for ticket #$number (create it with: crew ticket take)."
        af_test "$number" "$(wt_path "$number")" "$@"
        ;;
    run)
        number="$(check_number "${1:-}")"
        shift
        [[ -d "$(wt_path "$number")" ]] || die "No worktree for ticket #$number (create it with: crew ticket take)."
        [[ $# -gt 0 ]] || die "Missing the command to run."
        af_run "$number" "$(wt_path "$number")" "$@"
        ;;
    url)
        number="$(check_number "${1:-}")"
        has_fn af_site_url || die "The '$ADAPTER' adapter has no local site."
        af_site_url "$number"
        ;;
    help | -h | --help)
        sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
        ;;
    *)
        sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
        exit 1
        ;;
esac
