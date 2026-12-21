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
pass=0
fail=0
ok() { pass=$((pass + 1)); echo "ok    $*"; }
ko() { fail=$((fail + 1)); echo "FAIL  $*"; }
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

expect "new ticket" "Created ticket #1: Sum strings" "$($F ticket new "Sum strings" "What: sum('2','3') is 5")"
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
expect "take without a session uses the automatic name" "claude-abcd-t2" "$(bash -c 'source .agflow/lib.sh; bd_owner 2')"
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
claude_cmd="$(hook_cmd .claude/settings.json 'd["hooks"]["Stop"][0]["hooks"][0]["command"]')"
python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1]}))' "$W" \
    | (cd "$W" && CLAUDE_PROJECT_DIR="$W" sh -c "$claude_cmd") >/dev/null 2>&1
expect "installed claude hook, started in the worktree, uses the main folder's script" 2 $?
agy_cmd="$(hook_cmd .agents/hooks.json 'd["agflow-on-stop"]["Stop"][0]["command"]')"
got="$(python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1]}))' "$W" | (cd "$W" && sh -c "$agy_cmd") | decision)"
expect "installed antigravity hook, started in the worktree, uses the main folder's script" continue "$got"
guard_cmd="$(hook_cmd .agents/hooks.json 'd["agflow-command-guard"]["PreToolUse"][0]["hooks"][0]["command"]')"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$W" && sh -c "$guard_cmd") | decision)"
expect "installed guard runs from the worktree" deny "$got"
rm -rf "$W/.agflow"

echo "cd .worktrees/t1 && edit" > "$WORK/transcript.jsonl"
got="$(cd .agents && python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1], "transcriptPath": sys.argv[2]}))' "$WORK/demo" "$WORK/transcript.jsonl" \
    | bash "$(git rev-parse --show-toplevel)/.agflow/hooks/on-stop.sh" antigravity | decision)"
expect "antigravity hook from .agents/ (ticket from transcript) continues" continue "$got"

echo 'module.exports = (a, b) => Number(a) + Number(b);' > "$W/sum.js"
$F check 1 >/dev/null 2>&1
expect "check passes after the fix" 0 $?
python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1]}))' "$W" | bash .agflow/hooks/on-stop.sh claude >/dev/null 2>&1
expect "claude hook exits 0" 0 $?
got="$(cd .agents && python3 -c 'import json, sys; print(json.dumps({"cwd": sys.argv[1]}))' "$W" \
    | bash "$(git rev-parse --show-toplevel)/.agflow/hooks/on-stop.sh" antigravity | decision)"
expect "antigravity hook stops" stop "$got"

(cd "$W" && git add -A && git commit -qm "feat: sum strings")
$F ticket done 1 claude >/dev/null
expect "done → pending" "#1	Sum strings" "$($F ticket pending)"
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
expect "install into a worktree" yes "$([[ -f "$WORK/other-wt/.agflow.conf" ]] && echo yes)"
expect "site name from the main folder" "SITE_NAME=other" "$(grep '^SITE_NAME=' "$WORK/other-wt/.agflow.conf")"
expect "main folder untouched" "" "$(ls -A "$WORK/other" | grep -v '^\.git$' || true)"

# A project with its own issue template does not get a second one.
mkdir -p "$WORK/other-wt/.github/ISSUE_TEMPLATE" && echo 'name: Tarea' > "$WORK/other-wt/.github/ISSUE_TEMPLATE/tarea.yml"
sed -i 's/^BOARD=.*/BOARD=github-issues/; s#^REPO=.*#REPO=owner/other#' "$WORK/other-wt/.agflow.conf"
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

# Before the update, a 2.0 hook command (as a 2.0 worktree would have) falls back to the 1.x scripts.
new_guard="$(python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); print(d["agflow-command-guard"]["PreToolUse"][0]["hooks"][0]["command"])' "$AF_SRC/templates/agents-hooks.json")"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | (cd "$L" && sh -c "$new_guard") | decision)"
expect "2.0 hook command falls back to the 1.x guard" deny "$got"

out="$("$AF_SRC/update.sh" "$L" 2>&1)"
expect "migration: conf renamed" yes "$([[ -f "$L/.agflow.conf" && ! -e "$L/.agents-flow.conf" ]] && echo yes)"
expect "migration: crew installed" yes "$([[ -x "$L/.agflow/crew" ]] && echo yes)"
expect "migration: old scripts removed" no "$([[ -e "$L/.agents-flow/lib.sh" || -e "$L/.agents-flow/MANIFEST" ]] && echo yes || echo no)"
expect "migration: board moved" yes "$([[ -f "$L/.agflow/board/board.json" && ! -e "$L/.agents-flow/board" ]] && echo yes)"
expect "migration: ticket still there" yes "$(cd "$L" && .agflow/crew ticket show 1 2>/dev/null | grep -q 'Old ticket' && echo yes)"
expect "migration: old flow forwards to crew" 2.0 "$(cd "$L" && .agents-flow/flow version 2>/dev/null | cut -d. -f1,2)"
expect "migration: old flow says where it moved" yes "$(cd "$L" && .agents-flow/flow version 2>&1 >/dev/null | grep -q '.agflow/crew' && echo yes)"
got="$(echo '{"toolCall":{"args":{"CommandLine":"git reset --hard"}}}' | bash "$L/.agents-flow/hooks/command-guard.sh" | decision)"
expect "migration: old guard path forwards" deny "$got"
expect "migration: AGENTS.md block renamed" "1 0" "$(grep -c '<!-- agflow:start' "$L/AGENTS.md") $(grep -c '<!-- agents-flow:start' "$L/AGENTS.md")"
expect "migration: one dockerignore block, old names listed" "1 yes" "$(grep -c 'agflow:start\|agents-flow:start' "$L/.dockerignore") $(grep -qx '.agents-flow' "$L/.dockerignore" && echo yes)"
expect "migration: tells what moved" yes "$(grep -q 'moved the kit from .agents-flow/' <<< "$out" && echo yes)"
expect "migration: second update changes nothing" "agflow $(cat "$AF_SRC/VERSION"): everything is up to date." "$("$AF_SRC/update.sh" "$L" | tail -n 1)"
mkdir -p "$L/.agents-flow/cache" && echo '{}' > "$L/.agents-flow/cache/board.json"
(cd "$L" && bash -c 'source .agflow/lib.sh && af_cache_dir' >/dev/null)
expect "migration: 1.x cache dropped on first use" no "$([[ -e "$L/.agents-flow/cache" ]] && echo yes || echo no)"
expect "migration: forwarding copies kept" yes "$([[ -x "$L/.agents-flow/flow" && -f "$L/.agents-flow/hooks/on-stop.sh" ]] && echo yes)"

echo "e2e-local: $pass passed, $fail failed"
((fail == 0))
