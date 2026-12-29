#!/usr/bin/env bash
# End-to-end test with ADAPTER=node and BOARD=local in a throwaway repo (needs git, node, pnpm or
# npm, python3, flock). Installs agflow, takes a ticket, breaks a test, checks that
# `crew check` and both stop hooks fail, fixes it and checks that everything passes.
#
#   bash tests/e2e-local.sh [work-dir]     (default: a new mktemp -d folder, removed at the end)
set -uo pipefail

AF_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="${1:-}"
if [[ -z "$WORK" ]]; then
    WORK="$(mktemp -d)"
    trap 'rm -rf "$WORK"' EXIT
fi
# The kit is installed per machine (2.1): keep the test's copy out of the user's.
export AGFLOW_KIT_HOME="$WORK/kit"
export AGFLOW_KIT="$WORK/kit/current"
# Since kit 2.4 the ticket commands and boards are in the agflow binary: use this checkout's build.
export AGFLOW_BIN="$AF_SRC/app/dist/agflow"
[[ -x "$AGFLOW_BIN" ]] || { echo "e2e-local: build the binary first (cd app && pnpm build)." >&2; exit 1; }
# …and the agents' user config too (2.3 installs skills and hooks there), with a hook of the user's own.
export CLAUDE_CONFIG_DIR="$WORK/home/claude"
export AGFLOW_GEMINI_CONFIG="$WORK/home/gemini/config"
mkdir -p "$CLAUDE_CONFIG_DIR" "$AGFLOW_GEMINI_CONFIG"
printf '{\n  "theme": "dark",\n  "hooks": {"PostToolUse": [{"matcher": "Edit", "hooks": [{"type": "command", "command": "mine"}]}]}\n}\n' > "$CLAUDE_CONFIG_DIR/settings.json"
printf '{"mine": {"Stop": [{"type": "command", "command": "mine"}]}}\n' > "$AGFLOW_GEMINI_CONFIG/hooks.json"
pass=0
fail=0
ok() { pass=$((pass + 1)); echo "ok    $*"; }
ko() { fail=$((fail + 1)); echo "FAIL  $*"; }
# Sets a key of a project's .agflow.json: conf_set <file> <key> <JSON value>.
conf_set() {
    python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); d[sys.argv[2]] = json.loads(sys.argv[3]); json.dump(d, open(sys.argv[1], "w"), indent=2)' "$@"
}
conf_get() { # file key
    python3 -c 'import json, sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))' "$@"
}

expect() { # description expected actual
    if [[ "$2" == "$3" ]]; then ok "$1"; else ko "$1 (expected '$2', got '$3')"; fi
}
decision() { python3 -c 'import json, sys; print(json.load(sys.stdin)["decision"])'; }

set -e
git init -q --bare -b main "$WORK/remote.git"
git init -q -b main "$WORK/demo"
cd "$WORK/demo"
git config user.email test@example.test
git config user.name Test
echo '{ "name": "demo", "private": true, "scripts": { "test": "node --test" } }' > package.json
mkdir test
echo 'module.exports = (a, b) => a + b;' > sum.js
cat > test/sum.test.js <<'EOF'
const test = require('node:test');
const assert = require('node:assert');
const sum = require('../sum');
test('sum', () => assert.strictEqual(sum(2, 3), 5));
EOF
echo node_modules/ > .gitignore
echo node_modules > .dockerignore
echo '* text=auto' > .gitattributes
git add -A && git commit -qm init
git remote add origin "$WORK/remote.git"
git push -q origin main && git push -q origin main:develop

ADAPTER=node BOARD=local REPO='' SITE_NAME=demo "$AF_SRC/install.sh" --yes . >/dev/null
git add -A && git commit -qm "install agflow"
git push -q origin main && git push -q origin main:develop
set +e

expect "install twice changes nothing" "agflow $(cat "$AF_SRC/VERSION"): everything is up to date." "$("$AF_SRC/install.sh" --yes . | tail -n 1)"
expect "git tree clean after reinstall" "" "$(git status --porcelain)"

F=.agflow/crew
expect "dockerignore keeps the project's lines" node_modules "$(head -n 1 .dockerignore)"
expect "dockerignore leaves out the kit" yes "$(grep -qx '.agflow' .dockerignore && grep -qx '.worktrees' .dockerignore && echo yes)"
expect "gitattributes export-ignore" yes "$(grep -qx '/.agflow export-ignore' .gitattributes && echo yes)"
expect "git archive leaves out the kit" "" "$(git archive HEAD | tar -t | grep -E '^(\.agflow|\.claude|AGENTS\.md)' || true)"

expect "new ticket" "Created ticket #1: Sum" "$($F ticket new "Sum" "What: sum('2','3') is 5")"
expect "edit ticket" "Ticket #1: title replaced." "$($F ticket edit 1 --title "Sum strings")"
$F ticket take 1 'Bad name!' feat/1-x >/dev/null 2>&1
expect "invalid session refused" 1 $?
$F ticket take 1 claude feat/1-sum-strings >/dev/null
expect "take creates the worktree" yes "$([[ -d .worktrees/t1 ]] && echo yes)"
$F wt setup 1 >/dev/null 2>&1
expect "wt setup runs again on an existing worktree" 0 $?
$F wt setup 99 >/dev/null 2>&1
expect "wt setup without a worktree fails" 1 $?
$F ticket take 1 antigravity feat/1-other >/dev/null 2>&1
expect "another session cannot take it" 1 $?

$F ticket new "Auto name" "" >/dev/null
expect "automatic session name" "claude-abcd-t2" "$(AF_AGENT=claude AF_SESSION_ID=ABCD-1234 $F ticket whoami 2)"
AF_AGENT=claude AF_SESSION_ID=abcd1234 $F ticket take 2 feat/2-auto >/dev/null
expect "take without a session uses the automatic name" "claude-abcd-t2" "$($F ticket show 2 | sed -nE 's/.*owner: ([^ ]+).*/\1/p')"
expect "a free name is normalized" "#2	Auto name" "$($F ticket mine 'Claude-ABCD-t2')"
AF_AGENT=claude AF_SESSION_ID=abcd1234 $F ticket release 2 >/dev/null
$F ticket finish 2 >/dev/null

W="$PWD/.worktrees/t1"
echo "test('sum strings', () => assert.strictEqual(sum('2', '3'), 5));" >> "$W/test/sum.test.js"
$F check 1 >/dev/null 2>&1
expect "check fails with a broken test" 1 $?

python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1], "hook_event_name": "Stop"}))' "$W" \
    | bash .agflow/hooks/on-stop.sh claude >/dev/null 2>&1
expect "claude hook exits 2" 2 $?

# The installed hook commands run the main folder's scripts even from inside a worktree, so a
# tampered copy in the room changes nothing.
mkdir -p "$W/.agflow/hooks" && printf 'exit 0\n' > "$W/.agflow/hooks/on-stop.sh"
hook_cmd() { python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); print(eval(sys.argv[2]))' "$@"; }
claude_cmd="$(hook_cmd "$CLAUDE_CONFIG_DIR/settings.json" 'd["hooks"]["Stop"][0]["hooks"][0]["command"]')"
python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1]}))' "$W" \
    | (cd "$W" && CLAUDE_PROJECT_DIR="$W" sh -c "$claude_cmd") >/dev/null 2>&1
expect "installed claude hook, started in the worktree, uses the main folder's script" 2 $?
agy_cmd="$(hook_cmd "$AGFLOW_GEMINI_CONFIG/hooks.json" 'd["agflow-on-stop"]["Stop"][0]["command"]')"
got="$(python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1]}))' "$W" | (cd "$W" && sh -c "$agy_cmd") | decision)"
expect "installed antigravity hook, started in the worktree, uses the main folder's script" continue "$got"
guard_cmd="$(hook_cmd "$AGFLOW_GEMINI_CONFIG/hooks.json" 'd["agflow-command-guard"]["PreToolUse"][0]["hooks"][0]["command"]')"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$W" && sh -c "$guard_cmd") | decision)"
expect "installed guard runs from the worktree" deny "$got"
rm -rf "$W/.agflow"

echo "cd .worktrees/t1 && edit" > "$WORK/transcript.jsonl"
got="$(cd .agflow && python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1], "transcriptPath": sys.argv[2]}))' "$WORK/demo" "$WORK/transcript.jsonl" \
    | bash "$(git rev-parse --show-toplevel)/.agflow/hooks/on-stop.sh" antigravity | decision)"
expect "antigravity hook from .agents/ (ticket from transcript) continues" continue "$got"

echo 'module.exports = (a, b) => Number(a) + Number(b);' > "$W/sum.js"
$F check 1 >/dev/null 2>&1
expect "check passes after the fix" 0 $?
python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1]}))' "$W" | bash .agflow/hooks/on-stop.sh claude >/dev/null 2>&1
expect "claude hook exits 0" 0 $?
got="$(cd .agflow && python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1]}))' "$W" \
    | bash "$(git rev-parse --show-toplevel)/.agflow/hooks/on-stop.sh" antigravity | decision)"
expect "antigravity hook stops" stop "$got"

(cd "$W" && git add -A && git commit -qm "feat: sum strings")
$F ticket done 1 claude >/dev/null
expect "done → pending" "#1	Sum strings" "$($F ticket pending)"
$F ticket finish 1 >/dev/null 2>&1
expect "finish keeps commits that are only here" yes "$([[ -d .worktrees/t1 ]] && echo yes || echo no)"
(cd "$W" && git push -q origin HEAD)
$F ticket finish 1 >/dev/null
expect "finish removes the worktree" no "$([[ -d .worktrees/t1 ]] && echo yes || echo no)"
$F ticket published >/dev/null
expect "published empties pending" "" "$($F ticket pending)"

# ticket new --number prints only the number.
n="$($F ticket new --number "Only the number" "")"
[[ "$n" =~ ^[0-9]+$ ]] && ok "ticket new --number" || ko "ticket new --number (got '$n')"

# Install into a worktree of a fresh repo: allowed, defaults come from the main folder.
git init -q -b main "$WORK/other"
git -C "$WORK/other" -c user.email=t@e.test -c user.name=T commit -q --allow-empty -m init
git -C "$WORK/other" worktree add -q "$WORK/other-wt" -b install-agflow
out="$(ADAPTER=node BOARD=local REPO='' "$AF_SRC/install.sh" --yes "$WORK/other-wt" 2>&1)"
expect "install into a worktree" yes "$([[ -f "$WORK/other-wt/.agflow.json" ]] && echo yes)"
expect "site name from the main folder" other "$(conf_get "$WORK/other-wt/.agflow.json" siteName)"
expect "main folder untouched" "" "$(ls -A "$WORK/other" | grep -v '^\.git$' || true)"

# A project with its own issue template does not get a second one.
mkdir -p "$WORK/other-wt/.github/ISSUE_TEMPLATE" && echo 'name: Tarea' > "$WORK/other-wt/.github/ISSUE_TEMPLATE/tarea.yml"
conf_set "$WORK/other-wt/.agflow.json" board '"github-issues"' && conf_set "$WORK/other-wt/.agflow.json" repo '"owner/other"'
out="$("$AF_SRC/update.sh" "$WORK/other-wt" 2>&1)"
expect "no duplicate issue template" no "$([[ -f "$WORK/other-wt/.github/ISSUE_TEMPLATE/task.yml" ]] && echo yes || echo no)"
expect "note about the existing template" yes "$(grep -q 'already has issue templates' <<< "$out" && echo yes)"

# put_block edge cases: a start line without its end stops the install and keeps the file; an end
# line with trailing spaces is still found; CRLF files keep CRLF.
git init -q -b main "$WORK/blocks"
git -C "$WORK/blocks" -c user.email=t@e.test -c user.name=T commit -q --allow-empty -m init
printf 'vendor\n# agflow:start\n.agflow\nmine\n' > "$WORK/blocks/.dockerignore"
before="$(cat "$WORK/blocks/.dockerignore")"
out="$(ADAPTER=node BOARD=local REPO='' "$AF_SRC/install.sh" --yes "$WORK/blocks" 2>&1)"
expect "unclosed block stops the install" 1 $?
expect "unclosed block: clear message" yes "$(grep -q "without its '# agflow:end'" <<< "$out" && echo yes)"
expect "unclosed block: file untouched" "$before" "$(cat "$WORK/blocks/.dockerignore")"
printf 'vendor\n# agflow:start\n.old\n# agflow:end   \nmine\n' > "$WORK/blocks/.dockerignore"
"$AF_SRC/update.sh" "$WORK/blocks" >/dev/null 2>&1
expect "end marker with trailing spaces: one block" 1 "$(grep -c '^# agflow:start' "$WORK/blocks/.dockerignore")"
expect "end marker with trailing spaces: project lines kept" "vendor mine" "$(grep -xE 'vendor|mine' "$WORK/blocks/.dockerignore" | xargs)"
printf 'dist\r\n' > "$WORK/blocks/.gitattributes"
"$AF_SRC/update.sh" "$WORK/blocks" >/dev/null 2>&1
expect "CRLF kept" "$(grep -c '' "$WORK/blocks/.gitattributes")" "$(grep -c $'\r$' "$WORK/blocks/.gitattributes")"

# Migration from 1.x: install agflow 1.6.0 (the last 1.x), take a ticket on the local board, then
# update with this version.
OLD_KIT="$WORK/kit-1.6"
mkdir -p "$OLD_KIT" && git -C "$AF_SRC" archive b0d3a0c | tar -x -C "$OLD_KIT"
git init -q -b main "$WORK/legacy"
L="$WORK/legacy"
git -C "$L" config user.email t@e.test && git -C "$L" config user.name T
echo node_modules > "$L/.dockerignore"
git -C "$L" add -A && git -C "$L" commit -qm init
ADAPTER=node BOARD=local REPO='' "$OLD_KIT/install.sh" --yes "$L" >/dev/null
git -C "$L" add -A && git -C "$L" commit -qm "agflow 1.6"
(cd "$L" && .agents-flow/flow ticket new "Old ticket" "" >/dev/null)

# The 2.1 hook command runs the installed kit's guard, whatever the project has.
new_guard="$(python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); print(d["agflow-command-guard"]["PreToolUse"][0]["hooks"][0]["command"])' "$AF_SRC/templates/agents-hooks.json")"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$L" && sh -c "$new_guard") | decision)"
expect "2.1 hook command runs the installed guard" deny "$got"
got="$(echo '{"toolCall":{"args":{"CommandLine":"ls"}}}' | (cd "$L" && AGFLOW_KIT="$WORK/no-kit" sh -c "$new_guard") | decision)"
expect "no kit installed: the hook command denies" deny "$got"
new_stop="$(python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); print(d["agflow-on-stop"]["Stop"][0]["command"])' "$AF_SRC/templates/agents-hooks.json")"
expect "no kit installed: the stop hook lets the agent stop" stop "$(echo '{}' | (cd "$L" && AGFLOW_KIT="$WORK/no-kit" sh -c "$new_stop") | decision)"
claude_stop="$(python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); print(d["hooks"]["Stop"][0]["hooks"][0]["command"])' "$AF_SRC/templates/claude-hooks.json")"
got="$(echo '{}' | (cd "$L" && AGFLOW_KIT="$WORK/no-kit" CLAUDE_PROJECT_DIR="$L" sh -c "$claude_stop"); echo " exit $?")"
expect "no kit installed: Claude's stop hook warns and lets it stop" yes "$([[ "$got" == *'"systemMessage"'*'kit is not installed'*' exit 0' ]] && echo yes)"

out="$("$AF_SRC/update.sh" "$L" 2>&1)"
expect "migration: conf renamed, then converted to JSON" yes "$([[ -f "$L/.agflow.json" && ! -e "$L/.agflow.conf" && ! -e "$L/.agents-flow.conf" ]] && echo yes)"
expect "migration: crew installed" yes "$([[ -x "$L/.agflow/crew" ]] && echo yes)"
expect "migration: old scripts removed" no "$([[ -e "$L/.agents-flow/lib.sh" || -e "$L/.agents-flow/MANIFEST" ]] && echo yes || echo no)"
expect "migration: board moved" yes "$([[ -f "$L/.agflow/board/board.json" && ! -e "$L/.agents-flow/board" ]] && echo yes)"
expect "migration: ticket still there" yes "$(cd "$L" && .agflow/crew ticket show 1 2>/dev/null | grep -q 'Old ticket' && echo yes)"
expect "migration: no 1.x folder left" no "$([[ -e "$L/.agents-flow" ]] && echo yes || echo no)"
expect "migration: AGENTS.md block renamed" "1 0" "$(grep -c '<!-- agflow:start' "$L/AGENTS.md") $(grep -c '<!-- agents-flow:start' "$L/AGENTS.md")"
expect "migration: one dockerignore block" 1 "$(grep -c 'agflow:start\|agents-flow:start' "$L/.dockerignore")"
expect "migration: tells what moved" yes "$(grep -q 'moved the kit from .agents-flow/' <<< "$out" && echo yes)"
expect "migration: second update changes nothing" "agflow $(cat "$AF_SRC/VERSION"): everything is up to date." "$("$AF_SRC/update.sh" "$L" | tail -n 1)"

# Migration from 2.0: install 2.0.4 (scripts in the project), open a worktree, then update to this
# version. The scripts leave the project; the worktree opened before still has its hooks working.
KIT20="$WORK/kit-2.0"
mkdir -p "$KIT20" && git -C "$AF_SRC" archive eefe718 | tar -x -C "$KIT20"
git init -q -b main "$WORK/v20"
V="$WORK/v20"
git -C "$V" config user.email t@e.test && git -C "$V" config user.name T
git -C "$V" commit -q --allow-empty -m init
ADAPTER=node BOARD=local REPO='' "$KIT20/install.sh" --yes "$V" >/dev/null
git -C "$V" add -A && git -C "$V" commit -qm "agflow 2.0.4"
git -C "$V" worktree add -q "$V/.worktrees/t9" -b feat/9-old >/dev/null 2>&1
old_guard="$(python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); print(d["agflow-command-guard"]["PreToolUse"][0]["hooks"][0]["command"])' "$V/.worktrees/t9/.agents/hooks.json")"
"$AF_SRC/update.sh" "$V" >/dev/null 2>&1
expect "2.0 → 2.1: scripts leave the project" no "$([[ -e "$V/.agflow/lib.sh" || -e "$V/.agflow/VERSION" || -e "$V/.agflow/adapter.sh" ]] && echo yes || echo no)"
expect "2.0 → 2.1: crew forwards to the kit" "$(cat "$AF_SRC/VERSION")" "$(cd "$V" && .agflow/crew version)"
expect "2.0 → 2.1: crew minimum version" "AGFLOW_KIT_MIN=$(cat "$AF_SRC/installer/KIT_MIN")" "$(grep -x 'AGFLOW_KIT_MIN=.*' "$V/.agflow/crew")"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$V/.worktrees/t9/.agents" && sh -c "$old_guard") | decision)"
expect "2.0 → 2.1: a worktree opened before still has its guard" deny "$got"
got="$(echo '{"toolCall":{"args":{"CommandLine":"ls"}}}' | (cd "$V/.worktrees/t9/.agents" && AGFLOW_KIT="$WORK/no-kit" sh -c "$old_guard") | decision)"
expect "2.0 → 2.1: that guard denies when the kit is missing" deny "$got"
expect "2.0 → 2.1: check says up to date" 0 "$("$AF_SRC/update.sh" --check "$V" >/dev/null 2>&1; echo $?)"
echo "# local note" >> "$V/.agflow/crew"
expect "check exits 3 when a managed file differs" 3 "$("$AF_SRC/update.sh" --check "$V" >/dev/null 2>&1; echo $?)"
expect "check writes nothing" yes "$(grep -q '# local note' "$V/.agflow/crew" && echo yes)"
expect "2.2 → 2.3: the project's skills and Antigravity hooks leave" no "$([[ -e "$V/.agents/skills/plan" || -e "$V/.claude/skills/plan" || -e "$V/.agents/hooks.json" ]] && echo yes || echo no)"
expect "2.2 → 2.3: Claude's permission rules stay, without the hook" "yes no" "$(grep -q 'git push origin main' "$V/.claude/settings.json" && echo yes) $(grep -q 'on-stop' "$V/.claude/settings.json" && echo yes || echo no)"

# A kit older than the project's minimum stops crew with a clear message.
OLDKIT="$WORK/old-kit" && mkdir -p "$OLDKIT" && cp -r "$AGFLOW_KIT/." "$OLDKIT/" && echo 2.0.9 > "$OLDKIT/VERSION"
msg="$(cd "$V" && AGFLOW_KIT="$OLDKIT" .agflow/crew version 2>&1)"
expect "kit older than the project's minimum" yes "$(grep -q 'needs kit .* this machine has 2.0.9' <<< "$msg" && echo yes)"

# The project's crew forwards every command to the binary.
expect "crew pr reaches the binary" yes "$(cd "$V" && .agflow/crew pr help 2>&1 | grep -q 'crew pr merge <n>' && echo yes)"
expect "crew sync reaches the binary" yes "$(cd "$V" && .agflow/crew sync --help 2>&1 | grep -q -- '--rebuild' && echo yes)"

# Unknown boards and adapters, and confs still redefining their functions, fail clearly.
printf 'ADAPTER=node\nBOARD=broken\n' > "$WORK/bad-board.conf"
msg="$(cd "$V" && AF_CONF="$WORK/bad-board.conf" .agflow/crew ticket available 2>&1)"
expect "unknown board fails" 1 $?
expect "unknown board: clear message" yes "$(grep -q "agflow: board 'broken' not found (boards: local, github-issues, github-projects)" <<< "$msg" && echo yes)"
printf 'ADAPTER=node\nBOARD=local\nbd_available() { echo mine; }\n' > "$WORK/bd-override.conf"
msg="$(cd "$V" && AF_CONF="$WORK/bd-override.conf" .agflow/crew ticket available 2>&1)"
expect "a conf redefining board functions is refused" yes "$(grep -q "redefines board functions (bd_available)" <<< "$msg" && echo yes)"
printf 'ADAPTER=broken\nBOARD=local\n' > "$WORK/bad-adapter.conf"
msg="$(cd "$V" && AF_CONF="$WORK/bad-adapter.conf" .agflow/crew wt url 1 2>&1)"
expect "unknown adapter fails" 1 $?
expect "unknown adapter: clear message" yes "$(grep -q "agflow: adapter 'broken' not found (adapters: laravel-phpdevforge, node, go-phpdevforge)" <<< "$msg" && echo yes)"
printf 'ADAPTER=node\nBOARD=local\naf_test() { make test; }\n' > "$WORK/af-override.conf"
msg="$(cd "$V" && AF_CONF="$WORK/af-override.conf" .agflow/crew wt url 1 2>&1)"
expect "a conf redefining adapter functions is told to use TEST_CMD…" yes "$(grep -q "redefines adapter functions (af_test).*TEST_CMD" <<< "$msg" && echo yes)"
printf 'ADAPTER=laravel-phpdevforge\nBOARD=local\nSITE_NAME=shop\n' > "$WORK/laravel.conf"
expect "laravel-phpdevforge: the worktree's site" "https://shop-t7.phpforge.dev" "$(cd "$V" && AF_CONF="$WORK/laravel.conf" .agflow/crew wt url 7 2>&1)"

# A project can install only the agents it uses; the session kind comes from the agent's environment.
expect "session kind comes from the agent's environment" "antigravity-ab12-t<n> claude-cd34-t<n>" "$(cd "$V" && env -u CLAUDECODE -u AI_AGENT -u AF_AGENT -u AF_SESSION_ID -u CLAUDE_CODE_SESSION_ID bash -c 'echo "$(AI_AGENT=antigravity ANTIGRAVITY_CONVERSATION_ID=ab12 .agflow/crew ticket whoami) $(CLAUDECODE=1 CLAUDE_CODE_SESSION_ID=cd34 .agflow/crew ticket whoami)"')"
git init -q -b main "$WORK/only-claude"
O="$WORK/only-claude"
git -C "$O" config user.email t@e.test && git -C "$O" config user.name T
git -C "$O" commit -q --allow-empty -m init
ADAPTER=node BOARD=local REPO='' "$AF_SRC/install.sh" --yes "$O" >/dev/null 2>&1
conf_set "$O/.agflow.json" agents '["claude"]'
"$AF_SRC/update.sh" "$O" >/dev/null 2>&1
expect "AGENTS=claude: no Antigravity files" no "$([[ -e "$O/.agents/hooks.json" || -e "$O/.agents/skills" ]] && echo yes || echo no)"
expect "AGENTS=claude: Claude files stay" yes "$([[ -f "$O/.claude/settings.json" ]] && echo yes)"

# 2.8: a bash-style .agflow.conf becomes .agflow.json with the same values (one update, as a PR).
git init -q -b main "$WORK/old-conf"
C="$WORK/old-conf"
git -C "$C" commit -q --allow-empty -m init -c user.email=t@e.test 2>/dev/null || git -C "$C" -c user.email=t@e.test -c user.name=T commit -q --allow-empty -m init
ADAPTER=node BOARD=local REPO='' "$AF_SRC/install.sh" --yes "$C" >/dev/null 2>&1
rm "$C/.agflow.json"
printf 'REPO=owner/shop\nBOARD=github-projects\nBOARD_PROJECT=4\nADAPTER=laravel-phpdevforge\nLABEL_BLOCKED=bloqueado\nLARAVEL_TEST_CMD="php artisan test --parallel"\n' > "$C/.agflow.conf"
expect "2.8: update --check sees the conversion pending" 3 "$("$AF_SRC/update.sh" --check "$C" >/dev/null 2>&1; echo $?)"
"$AF_SRC/update.sh" "$C" >/dev/null 2>&1
expect "2.8: .agflow.conf converted to .agflow.json" "yes no" "$([[ -f "$C/.agflow.json" ]] && echo yes) $([[ -e "$C/.agflow.conf" ]] && echo yes || echo no)"
expect "2.8: same values, in JSON" "owner/shop 4 bloqueado php artisan test --parallel" "$(python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); print(d["repo"], d["boardProject"], d["labels"]["blocked"], d["commands"]["test"])' "$C/.agflow.json")"
expect "2.8: the kit reads the JSON conf" "https://old-conf-t3.phpforge.dev" "$(cd "$C" && .agflow/crew wt url 3 2>&1)"
printf 'ADAPTER=node\naf_test() { make test; }\n' > "$C/.agflow.conf" && rm "$C/.agflow.json"
out="$("$AF_SRC/update.sh" "$C" 2>&1)"
expect "2.8: a conf with functions is not converted, and says why" "yes no" "$(grep -q 'redefines adapter functions (af_test).*"commands"' <<< "$out" && echo yes) $([[ -e "$C/.agflow.json" ]] && echo yes || echo no)"

# 2.3: skills and hooks in the user's config, the user's own entries kept.
expect "global: skills for both agents" "yes yes" "$(grep -q 'name: agflow-plan' "$CLAUDE_CONFIG_DIR/skills/agflow-plan/SKILL.md" && echo yes) $(grep -q 'name: agflow-verify' "$AGFLOW_GEMINI_CONFIG/skills/agflow-verify/SKILL.md" && echo yes)"
expect "global: the user's own settings stay" "dark mine mine" "$(python3 -c 'import json, sys; c = json.load(open(sys.argv[1])); g = json.load(open(sys.argv[2])); print(c["theme"], c["hooks"]["PostToolUse"][0]["hooks"][0]["command"], g["mine"]["Stop"][0]["command"])' "$CLAUDE_CONFIG_DIR/settings.json" "$AGFLOW_GEMINI_CONFIG/hooks.json")"
expect "global: a backup of each changed settings file" "1 1" "$(ls "$CLAUDE_CONFIG_DIR"/settings.json.agflow-backup-* | wc -l) $(ls "$AGFLOW_GEMINI_CONFIG"/hooks.json.agflow-backup-* | wc -l)"
git init -q -b main "$WORK/other"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$WORK/other" && sh -c "$guard_cmd") | decision)"
expect "global guard: a repository without agflow is left alone" allow "$got"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$WORK/other" && AGFLOW_READ_ONLY=1 sh -c "$guard_cmd") | decision)"
expect "global guard: a read-only panel session is guarded anywhere" deny "$got"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$WORK/other" && AGFLOW_KIT="$WORK/no-kit" sh -c "$guard_cmd") | decision)"
expect "global guard without the kit: still allows outside agflow" allow "$got"
got="$(echo '{"toolCall":{"args":{"CommandLine":"ls"}}}' | (cd "$O" && AGFLOW_KIT="$WORK/no-kit" sh -c "$guard_cmd") | decision)"
expect "global guard without the kit: denies in an agflow project" deny "$got"
got="$(echo '{}' | (cd "$WORK/other" && CLAUDE_PROJECT_DIR="$WORK/other" sh -c "$claude_cmd"); echo "exit $?")"
expect "global Claude stop: silent outside agflow" "exit 0" "$got"

# AGENT_SETUP=project: the skills and hooks go into the project, and the global hooks step aside.
conf_set "$O/.agflow.json" agents '["claude", "antigravity"]' && conf_set "$O/.agflow.json" agentSetup '"project"'
"$AF_SRC/update.sh" "$O" >/dev/null 2>&1
expect "project setup: skills and hooks in the project" "yes yes yes" "$([[ -f "$O/.claude/skills/agflow-plan/SKILL.md" ]] && echo yes) $(grep -q 'hooks/on-stop.sh' "$O/.claude/settings.json" && echo yes) $(grep -q 'hooks/command-guard.sh' "$O/.agents/hooks.json" && echo yes)"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$O" && sh -c "$guard_cmd") | decision)"
expect "project setup: the global guard steps aside" allow "$got"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$O" && sh -c "$(hook_cmd "$O/.agents/hooks.json" 'd["agflow-command-guard"]["PreToolUse"][0]["hooks"][0]["command"]')") | decision)"
expect "project setup: the project's guard denies" deny "$got"
expect "AGENT_SETUP must be global or project" 1 "$(conf_set "$O/.agflow.json" agentSetup '"both"'; "$AF_SRC/update.sh" "$O" >/dev/null 2>&1; echo $?)"

# install-kit.sh: same files twice is a no-op; current points at this version.
expect "install-kit twice changes nothing" "$AGFLOW_KIT_HOME/$(cat "$AF_SRC/VERSION")" "$("$AF_SRC/install-kit.sh")"
expect "kit current points at this version" "$(cat "$AF_SRC/VERSION")" "$(readlink "$AGFLOW_KIT_HOME/current")"
expect "install-kit twice: no new backup" "1 1" "$(ls "$CLAUDE_CONFIG_DIR"/settings.json.agflow-backup-* | wc -l) $(ls "$AGFLOW_GEMINI_CONFIG"/hooks.json.agflow-backup-* | wc -l)"
"$AF_SRC/install-kit.sh" --remove-global >/dev/null
expect "remove-global: agflow's skills and hooks leave, the user's stay" "no no mine mine" "$([[ -e "$CLAUDE_CONFIG_DIR/skills/agflow-plan" ]] && echo yes || echo no) $(grep -q 'agflow' "$AGFLOW_GEMINI_CONFIG/hooks.json" && echo yes || echo no) $(python3 -c 'import json, sys; c = json.load(open(sys.argv[1])); g = json.load(open(sys.argv[2])); print(c["hooks"]["PostToolUse"][0]["hooks"][0]["command"], g["mine"]["Stop"][0]["command"])' "$CLAUDE_CONFIG_DIR/settings.json" "$AGFLOW_GEMINI_CONFIG/hooks.json")"

echo "e2e-local: $pass passed, $fail failed"
((fail == 0))
