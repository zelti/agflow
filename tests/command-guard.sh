#!/usr/bin/env bash
# Tests for core/hooks/command-guard.sh: 23 commands that must be denied and 9 that must pass
# (the 32 cases the original implementation was validated with), plus 7 cases of unreadable input,
# where the guard must fail closed, 7 file-edit cases and the read-only session cases. Run from any folder, also from .agents/:
#
#   bash tests/command-guard.sh
set -uo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
guard="$root/core/hooks/command-guard.sh"

# Default AGFLOW_BIN to this checkout's compiled binary (if present) or a temporary bun runner so
# tests always validate this checkout's guard rather than an older binary in ~/.local/bin.
tmp_bin=""
trap '[[ -n "$tmp_bin" ]] && rm -rf "$tmp_bin"' EXIT
if [[ -z "${AGFLOW_BIN:-}" ]]; then
    if [[ -x "$root/app/dist/agflow" ]]; then
        export AGFLOW_BIN="$root/app/dist/agflow"
    else
        tmp_bin="$(mktemp -d)"
        bun_bin="$root/app/node_modules/.bin/bun"
        [[ -x "$bun_bin" ]] || bun_bin="$(command -v bun 2>/dev/null || true)"
        printf '#!/usr/bin/env bash\nexec "%s" "%s/app/src/cli/main.ts" "$@"\n' "$bun_bin" "$root" > "$tmp_bin/agflow"
        chmod +x "$tmp_bin/agflow"
        export AGFLOW_BIN="$tmp_bin/agflow"
    fi
fi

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

# The guard fails closed: input it can't read is denied, an empty command is allowed.
raw() { # expected description json
    local got
    got="$(printf '%s' "$3" | bash "$guard" | python3 -c 'import json, sys; print(json.load(sys.stdin)["decision"])' 2>/dev/null)"
    if [[ "$got" == "$1" ]]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL: expected %-5s got %-5s  %s\n' "$1" "${got:-?}" "$2"; fi
}
raw deny  'not JSON'                'not json'
raw deny  'no toolCall'             '{}'
raw deny  'no CommandLine'          '{"toolCall":{"args":{}}}'
raw deny  'CommandLine not a string' '{"toolCall":{"args":{"CommandLine":["git","status"]}}}'
raw allow 'empty command'           '{"toolCall":{"args":{"CommandLine":"  "}}}'
raw allow 'commandLine (lowercase)' '{"toolCall":{"args":{"commandLine":"git status"}}}'

# File-writing tools: agflow's own files need the user's approval, other files pass.
raw force_ask 'edit_file on the worktree hooks'  '{"toolCall":{"name":"edit_file","args":{"Path":"/p/.worktrees/t1/.agents/hooks.json","Target":"a","Replacement":"b"}}}'
raw force_ask 'write_file on a flow script'      '{"toolCall":{"name":"write_file","args":{"Path":"/p/.agflow/hooks/on-stop.sh","Content":"exit 0"}}}'
raw force_ask 'write_file on the conf'           '{"toolCall":{"name":"write_file","args":{"Path":"/p/.agflow.conf","Content":""}}}'
raw force_ask 'write_file on a 1.x forwarding copy' '{"toolCall":{"name":"write_file","args":{"Path":"/p/.agents-flow/hooks/on-stop.sh","Content":"exit 0"}}}'
raw force_ask 'write_file on the 1.x conf'       '{"toolCall":{"name":"write_file","args":{"Path":"/p/.agents-flow.conf","Content":""}}}'
raw force_ask 'old IDE tool on claude settings'  '{"toolCall":{"name":"replace_file_content","args":{"TargetFile":"/p/.claude/settings.json"}}}'
raw allow     'write_file on app code'           '{"toolCall":{"name":"write_file","args":{"Path":"/p/.worktrees/t1/src/app.js","Content":"x"}}}'
raw allow     'edit_file on a look-alike name'   '{"toolCall":{"name":"edit_file","args":{"Path":"/p/docs/agents-flow.md"}}}'
raw deny      'write_file without a path'        '{"toolCall":{"name":"write_file","args":{"Content":"x"}}}'

# Read-only agflow sessions (AGFLOW_READ_ONLY=1): no file writes, only read-only commands.
ro_allow=("ls -la" "git status" "git -C sub log --oneline -5" "grep -rn foo src | head -20" "find . -name '*.ts'" "cat README.md && git diff --stat"
    ".agflow/crew ticket board" ".agflow/crew ticket show 12" ".agents-flow/flow ticket available" ".agflow/crew wt list" ".agflow/crew version"
    "git log --oneline -n 30; echo ---; ls -la .worktrees 2>&1 || true" "git status >/dev/null 2>&1")
ro_deny=("touch b.txt" "echo hi > b.txt" "git commit -m x" "find . -name x -delete" "rm -rf build" "ls \$(rm x)" "npm install" "sed -i s/a/b/ f"
    ".agflow/crew ticket take 12 s feat/x" ".agflow/crew ticket comment 12 hi" ".agflow/crew wt create 12 b" ".agflow/crew check 12"
    "ls 2>&1 > out.txt" "ls >/dev/nullx" "cat < /etc/passwd")
for c in "${ro_allow[@]}"; do AGFLOW_READ_ONLY=1 check allow "$c"; done
for c in "${ro_deny[@]}"; do AGFLOW_READ_ONLY=1 check deny "$c"; done
export AGFLOW_READ_ONLY=1
raw deny      'read-only: write_file'            '{"toolCall":{"name":"write_file","args":{"Path":"/p/src/app.js","Content":"x"}}}'
unset AGFLOW_READ_ONLY

# Without an agflow binary, or with an old/broken binary, every command is denied (fail closed).
nobin="$(mktemp -d)"
for tool in bash; do ln -s "$(command -v "$tool")" "$nobin/$tool"; done
got="$(printf '%s' '{"toolCall":{"args":{"CommandLine":"git status"}}}' | AGFLOW_BIN="" HOME="$nobin" PATH="$nobin" "$nobin/bash" "$guard")"
if [[ "$got" == '{"decision": "deny"'* ]]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "FAIL: without agflow binary the guard must deny (got: $got)"; fi

printf '#!/usr/bin/env bash\necho "agflow: hook is not implemented yet"\nexit 0\n' > "$nobin/old-agflow"
chmod +x "$nobin/old-agflow"
got="$(printf '%s' '{"toolCall":{"args":{"CommandLine":"git status"}}}' | AGFLOW_BIN="$nobin/old-agflow" bash "$guard")"
rm -rf "$nobin"
if [[ "$got" == '{"decision": "deny"'* ]]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "FAIL: with an old agflow binary the guard must deny (got: $got)"; fi

echo "command-guard: $pass passed, $fail failed (${#deny_cases[@]} deny + ${#allow_cases[@]} allow + 6 bad input + 9 file edits + $(( ${#ro_allow[@]} + ${#ro_deny[@]} + 1 )) read-only + 2 fail-closed)"
(( fail == 0 ))
