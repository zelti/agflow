#!/usr/bin/env bash
# PreToolUse hook (matcher: run_command) for Antigravity.
#
#   bash "$(git rev-parse --show-toplevel)/.agents-flow/hooks/command-guard.sh"   → .agents/hooks.json
#
# Denies the same destructive or forbidden commands that .claude/settings.json blocks for Claude:
#   - reading .env with cat (except .env.example)
#   - git reset --hard
#   - git clean
#   - git stash drop / clear
#   - git push --force / -f
#   - git push straight to the release or integration branch (main / develop by default)
#
# Reads the PreToolUse event JSON on stdin (toolCall.args.CommandLine) and answers on stdout with
# {"decision": "allow"} or {"decision": "deny", "reason": "..."}, always with exit 0. Any error
# fails open, as Antigravity does with a broken hook.
set -uo pipefail

conf="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)/.agents-flow.conf"
conf_value() { # key default
    local value=""
    [[ -f "$conf" ]] && value="$(sed -nE "s/^$1=[\"']?([^\"' #]*)[\"']?.*/\1/p" "$conf" | tail -n 1)"
    echo "${value:-$2}"
}

exec python3 -c '
import json
import re
import shlex
import sys

PROTECTED = {b for b in sys.argv[1:] if b}


def allow() -> None:
    print(json.dumps({"decision": "allow"}))
    sys.exit(0)


def deny(reason: str) -> None:
    print(json.dumps({"decision": "deny", "reason": reason}, ensure_ascii=False))
    sys.exit(0)


try:
    payload = json.load(sys.stdin)
except Exception:
    allow()

tool_call = payload.get("toolCall") or {}
args = tool_call.get("args") or {}
command = args.get("CommandLine") or args.get("commandLine") or ""
if not isinstance(command, str) or not command.strip():
    allow()


def split_segments(cmd: str) -> list[list[str]]:
    try:
        lexer = shlex.shlex(cmd, posix=True, punctuation_chars=";&|()")
        lexer.whitespace_split = True
        tokens = list(lexer)
    except ValueError:
        tokens = re.split(r"\s+", cmd.strip())

    segments: list[list[str]] = []
    current: list[str] = []
    for tok in tokens:
        if tok in {";", "&&", "||", "|", "&", "(", ")"} or "\n" in tok:
            if current:
                segments.append(current)
                current = []
        else:
            current.append(tok)
    if current:
        segments.append(current)
    return segments


GIT_OPTS_WITH_VALUE = {
    "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix",
}


def inspect_git(tokens: list[str]) -> str | None:
    i = 1
    while i < len(tokens):
        tok = tokens[i]
        if tok in GIT_OPTS_WITH_VALUE:
            i += 2
            continue
        if tok.startswith("-"):
            i += 1
            continue
        break

    if i >= len(tokens):
        return None

    subcmd = tokens[i]
    rest = tokens[i + 1 :]

    if subcmd == "reset" and any(t == "--hard" for t in rest):
        return "Blocked: `git reset --hard` is forbidden by the project rules."

    if subcmd == "clean":
        return "Blocked: `git clean` is forbidden by the project rules."

    if subcmd == "stash" and rest and rest[0] in {"drop", "clear"}:
        return f"Blocked: `git stash {rest[0]}` is forbidden by the project rules."

    if subcmd == "push":
        for t in rest:
            if t in {"--force", "-f"} or t.startswith("--force-") or t.startswith("--force="):
                return "Blocked: `git push --force` / `-f` is forbidden by the project rules."

        positionals = [t for t in rest if not t.startswith("-")]
        for refspec in positionals:
            target = refspec.split(":", 1)[-1]
            if target.startswith("refs/heads/"):
                target = target[len("refs/heads/"):]
            if target in PROTECTED:
                return f"Blocked: pushing straight to `{target}` is forbidden; open a pull request."

    return None


def inspect_segment(tokens: list[str]) -> str | None:
    idx = 0
    while idx < len(tokens) and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", tokens[idx]):
        idx += 1
    if idx >= len(tokens):
        return None
    tokens = tokens[idx:]

    cmd = tokens[0]
    if cmd == "git":
        return inspect_git(tokens)

    if cmd == "cat":
        for arg in tokens[1:]:
            if arg.startswith("-"):
                continue
            base = arg.rsplit("/", 1)[-1]
            if base == ".env.example":
                continue
            if base == ".env" or base.startswith(".env."):
                return "Blocked: reading `.env` is forbidden by the project rules."

    return None


for segment in split_segments(command):
    reason = inspect_segment(segment)
    if reason:
        deny(reason)

allow()
' "$(conf_value RELEASE_BRANCH main)" "$(conf_value INTEGRATION_BRANCH develop)"
