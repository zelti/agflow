#!/usr/bin/env bash
# PreToolUse hook for Antigravity: matcher run_command, plus a second entry for the file-writing
# tools (write_file|edit_file and the older IDE names).
#
#   bash "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.agents-flow/hooks/command-guard.sh"
#                                                                                → .agents/hooks.json
# The path points at the main folder's copy, also when the agent works inside a worktree.
#
# Denies the same destructive or forbidden commands that .claude/settings.json blocks for Claude:
#   - reading .env with cat (except .env.example)
#   - git reset --hard
#   - git clean
#   - git stash drop / clear
#   - git push --force / -f
#   - git push straight to the release or integration branch (main / develop by default)
#
# For the file-writing tools it answers "force_ask" when the target is one of agents-flow's own
# files (.agents-flow/**, .agents-flow.conf, .agents/hooks.json, .claude/settings.json), the same
# files Claude Code's settings put under "ask": an agent can't quietly remove its hooks, also not
# the copy inside its worktree.
#
# Reads the PreToolUse event JSON on stdin (toolCall.name, toolCall.args.CommandLine or .Path) and
# answers on stdout with {"decision": "allow"}, {"decision": "deny", "reason": "..."} or
# {"decision": "force_ask", "reason": "..."}, always with exit 0.
#
# Fails closed: Antigravity lets a command through when a hook crashes, times out, exits non-zero
# or prints something that isn't JSON, so this script answers "deny" itself on any internal error,
# on input it can't read, or when python3 is missing. An empty command is allowed.
set -uo pipefail

conf="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)/.agents-flow.conf"
conf_value() { # key default
    local value=""
    [[ -f "$conf" ]] && value="$(sed -nE "s/^$1=[\"']?([^\"' #]*)[\"']?.*/\1/p" "$conf" | tail -n 1)"
    echo "${value:-$2}"
}

deny_json() { # reason
    printf '{"decision": "deny", "reason": "%s"}\n' "$1"
    exit 0
}

command -v python3 >/dev/null 2>&1 || deny_json "Blocked: the agents-flow command guard needs python3, which is not installed. Tell the user."

input="$(cat)"
output="$(printf '%s' "$input" | python3 -c '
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


UNREADABLE = "Blocked: the agents-flow command guard could not read this command, so it denies it to be safe. Tell the user (the hook input format may have changed)."

WRITE_TOOLS = {"write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content"}
FLOW_FILES = (".agents-flow.conf", ".agents/hooks.json", ".claude/settings.json")


def ask(reason: str) -> None:
    print(json.dumps({"decision": "force_ask", "reason": reason}, ensure_ascii=False))
    sys.exit(0)


def is_flow_file(path: str) -> bool:
    norm = "/" + path.replace("\\", "/").lstrip("/")
    return "/.agents-flow/" in norm or any(norm.endswith("/" + name) for name in FLOW_FILES)


try:
    payload = json.load(sys.stdin)
    tool_call = payload["toolCall"]
    name = tool_call.get("name") or "run_command"
    args = tool_call["args"]
except Exception:
    deny(UNREADABLE)

if name in WRITE_TOOLS:
    path = args.get("Path") or args.get("TargetFile") if isinstance(args, dict) else None
    if not isinstance(path, str) or not path.strip():
        deny("Blocked: the agents-flow guard could not read which file this edit targets, so it denies it to be safe. Tell the user.")
    if is_flow_file(path):
        ask(f"`{path}` belongs to agents-flow (its scripts, settings or hooks). Editing it needs approval from the user.")
    allow()

try:
    if "CommandLine" in args:
        command = args["CommandLine"]
    else:
        command = args["commandLine"]
except Exception:
    deny(UNREADABLE)
if not isinstance(command, str):
    deny(UNREADABLE)
if not command.strip():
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


try:
    for segment in split_segments(command):
        reason = inspect_segment(segment)
        if reason:
            deny(reason)
except SystemExit:
    raise
except Exception as error:
    deny(f"Blocked: the agents-flow command guard failed ({type(error).__name__}), so it denies the command to be safe. Tell the user.")

allow()
' "$(conf_value RELEASE_BRANCH main)" "$(conf_value INTEGRATION_BRANCH develop)" 2>/dev/null)"
status=$?

if (( status != 0 )) || [[ "$output" != \{* ]]; then
    deny_json "Blocked: the agents-flow command guard failed, so it denies the command to be safe. Tell the user."
fi
printf '%s\n' "$output"
