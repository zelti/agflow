#!/usr/bin/env bash
# agents-flow stack adapter: plain Node.js project (pnpm, npm or yarn), no database.
#
# Each worktree gets its own port, NODE_BASE_PORT + <n> (3000 + n by default), written as PORT in
# the worktree's .env (copied from the main .env if there is one). Commands run through af_run get
# PORT in their environment, so `flow wt run <n> pnpm run dev` serves the worktree on its own port.
#
# Conf keys (optional):
#   NODE_BASE_PORT=3000
#   NODE_PM=pnpm          # force a package manager; detected from the lockfile otherwise
#   NODE_TEST_SCRIPT=test
#   NODE_BUILD_SCRIPT=build
# Sourced by .agents-flow/lib.sh; see docs/adapters.md for the contract.

NODE_BASE_PORT="${NODE_BASE_PORT:-3000}"
NODE_TEST_SCRIPT="${NODE_TEST_SCRIPT:-test}"
NODE_BUILD_SCRIPT="${NODE_BUILD_SCRIPT:-build}"
AF_FORMAT_FIX="${AF_FORMAT_FIX:-npx prettier --write .}"

_node_port() { # n (the literal <n> gives a pattern for docs)
    if [[ "$1" =~ ^[0-9]+$ ]]; then echo $((NODE_BASE_PORT + $1)); else echo "<$NODE_BASE_PORT+n>"; fi
}

_node_pm() { # dir
    if [[ -n "${NODE_PM:-}" ]]; then echo "$NODE_PM"
    elif [[ -f "$1/pnpm-lock.yaml" ]]; then echo pnpm
    elif [[ -f "$1/yarn.lock" ]]; then echo yarn
    elif [[ -f "$1/package-lock.json" ]]; then echo npm
    elif command -v pnpm >/dev/null; then echo pnpm
    else echo npm
    fi
}

# True if package.json in <dir> has script <name>.
_node_has_script() { # dir name
    [[ -f "$1/package.json" ]] && python3 -c '
import json, sys
scripts = json.load(open(sys.argv[1])).get("scripts") or {}
sys.exit(0 if sys.argv[2] in scripts else 1)' "$1/package.json" "$2" 2>/dev/null
}

_node_has_dep() { # dir name
    [[ -f "$1/package.json" ]] && python3 -c '
import json, sys
data = json.load(open(sys.argv[1]))
deps = {**(data.get("dependencies") or {}), **(data.get("devDependencies") or {})}
sys.exit(0 if sys.argv[2] in deps else 1)' "$1/package.json" "$2" 2>/dev/null
}

_node_has_any_dep() { # dir
    [[ -f "$1/package.json" ]] && python3 -c '
import json, sys
data = json.load(open(sys.argv[1]))
sys.exit(0 if (data.get("dependencies") or data.get("devDependencies")) else 1)' "$1/package.json" 2>/dev/null
}

af_run() { # n dir cmd…
    local n="$1" dir="$2"
    shift 2
    [[ -d "$dir" ]] || { echo "No worktree at $dir" >&2; return 1; }
    (cd "$dir" && PORT="$(_node_port "$n")" "$@")
}

af_setup() { # n dir
    local n="$1" dir="$2" pm port
    pm="$(_node_pm "$dir")"
    port="$(_node_port "$n")"
    # Only when the project has its own (git-ignored) .env; otherwise PORT comes from af_run.
    if [[ -f "$AF_ROOT/.env" ]] && git -C "$dir" check-ignore -q .env; then
        { grep -v '^PORT=' "$AF_ROOT/.env"; echo "PORT=$port"; } > "$dir/.env"
    fi
    if _node_has_any_dep "$dir"; then
        case "$pm" in
            pnpm) af_run "$n" "$dir" pnpm install --frozen-lockfile --silent ;;
            yarn) af_run "$n" "$dir" yarn install --frozen-lockfile --silent ;;
            npm) if [[ -f "$dir/package-lock.json" ]]; then af_run "$n" "$dir" npm ci --silent; else af_run "$n" "$dir" npm install --silent; fi ;;
        esac || return 1
    fi
    if _node_has_script "$dir" "$NODE_BUILD_SCRIPT"; then
        af_build "$n" "$dir" >/dev/null || return 1
    fi
}

af_teardown() { # n dir
    : # nothing outside the worktree folder
}

af_test() { # n dir [args]
    local n="$1" dir="$2"
    shift 2
    if ! _node_has_script "$dir" "$NODE_TEST_SCRIPT"; then
        echo "No '$NODE_TEST_SCRIPT' script in package.json; nothing to test."
        return 0
    fi
    af_run "$n" "$dir" "$(_node_pm "$dir")" run "$NODE_TEST_SCRIPT" "$@"
}

af_format_check() { # n dir files…
    local n="$1" dir="$2"
    shift 2
    _node_has_dep "$dir" prettier || return 0
    af_run "$n" "$dir" npx --no-install prettier --check --ignore-unknown "$@"
}

af_build() { # n dir
    _node_has_script "$2" "$NODE_BUILD_SCRIPT" || return 0
    af_run "$1" "$2" "$(_node_pm "$2")" run "$NODE_BUILD_SCRIPT"
}

af_site_url() { # n
    echo "http://localhost:$(_node_port "$1")"
}

af_describe() { # n dir
    echo "Port:    $(_node_port "$1") (start the dev server with: .agents-flow/flow wt run $1 $(_node_pm "$2") run dev)"
}

af_check_plan() { # file
    case "$1" in
        *.sh) echo bash ;;
        package.json | pnpm-lock.yaml | package-lock.json | yarn.lock) echo test build ;;
        *.test.* | *.spec.* | test/* | tests/* | __tests__/*) echo test format ;;
        *.js | *.mjs | *.cjs | *.jsx | *.ts | *.tsx | *.vue | *.svelte) echo test build format ;;
        *.css | *.scss | *.html | public/* | vite.config.* | tsconfig*.json) echo build format ;;
        *.json | *.md | *.yml | *.yaml) echo format ;;
    esac
}
