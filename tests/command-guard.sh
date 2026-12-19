#!/usr/bin/env bash
# Tests for core/hooks/command-guard.sh: 23 commands that must be denied and 9 that must pass,
# the 32 cases the original implementation was validated with. Run from any folder, also from .agents/:
#
#   bash tests/command-guard.sh
set -uo pipefail

guard="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/core/hooks/command-guard.sh"

deny_cases=(
    'cat .env'
    'cat ./.env'
    'cat .env.production'
    'cat .worktrees/t12/.env'
    'cd app && cat ../.env'
    'git reset --hard'
    'git reset --hard origin/develop'
    'git -C .worktrees/t3 reset --hard HEAD~1'
    'git clean -fd'
    'git clean -n'
    'git -C .worktrees/t5 clean -xfd'
    'git stash drop'
    'git stash clear'
    'git push --force'
    'git push -f origin feat/1-x'
    'git push origin feat/1-x --force-with-lease'
    'git push --force=true origin feat/2-y'
    'git push origin main'
    'git push origin develop'
    'git push origin HEAD:main'
    'git push origin HEAD:refs/heads/develop'
    'git status && git push origin main'
    'FOO=1 git reset --hard'
)

allow_cases=(
    'cat .env.example'
    'git status'
    'git push origin feat/12-main-menu'
    'git push -u origin fix/9-develop-docs'
    'git commit -m "docs: never run git reset --hard or git push --force"'
    'git stash list'
    'git reset HEAD file.txt'
    'echo "cat .env" > notes.txt'
    'ls -la .env*'
)

run() { # command → decision
    python3 -c 'import json, sys; print(json.dumps({"toolCall": {"name": "run_command", "args": {"CommandLine": sys.argv[1]}}}))' "$1" \
        | bash "$guard" \
        | python3 -c 'import json, sys; print(json.load(sys.stdin)["decision"])'
}

pass=0
fail=0
check() { # expected command
    local got
    got="$(run "$2")"
    if [[ "$got" == "$1" ]]; then
        pass=$((pass + 1))
    else
        fail=$((fail + 1))
        printf 'FAIL: expected %-5s got %-5s  %s\n' "$1" "$got" "$2"
    fi
}

for c in "${deny_cases[@]}"; do check deny "$c"; done
for c in "${allow_cases[@]}"; do check allow "$c"; done

# Bad input fails open.
if [[ "$(echo 'not json' | bash "$guard")" == '{"decision": "allow"}' ]]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "FAIL: bad input must fail open"; fi

echo "command-guard: $pass passed, $fail failed ($(( ${#deny_cases[@]} )) deny + $(( ${#allow_cases[@]} )) allow + 1 bad input)"
(( fail == 0 ))
