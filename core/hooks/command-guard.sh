#!/usr/bin/env bash
# PreToolUse hook for Antigravity: matcher run_command, plus a second entry for the file-writing
# tools (write_file|edit_file and the older IDE names).
#
# Since 2.1 it lives in the kit installed once per machine
# (${XDG_DATA_HOME:-~/.local/share}/agflow/kit/current/hooks/command-guard.sh), outside every
# project, so no agent can edit it from its room. The project's .agents/hooks.json calls it by that
# path, and answers "deny" itself when the kit is missing. The project is the git repository of
# the hook's working folder (Antigravity runs hooks in the project's .agents/ or a worktree's).
#
# Denies the same destructive or forbidden commands that .claude/settings.json blocks for Claude:
#   - reading .env with cat (except .env.example)
#   - git reset --hard
#   - git clean
#   - git stash drop / clear
#   - git push --force / -f
#   - git push straight to the release or integration branch (main / develop by default)
#
# For the file-writing tools it answers "force_ask" when the target is one of agflow's own
# files (.agflow/**, .agflow.conf, .agents/hooks.json, .claude/settings.json, and the 1.x names
# .agents-flow/** and .agents-flow.conf while their forwarding copies exist), the same
# files Claude Code's settings put under "ask": an agent can't quietly remove its hooks, also not
# the copy inside its worktree.
#
# Read-only sessions: when the agflow service starts a free-chat or planner session it sets
# AGFLOW_READ_ONLY=1 in the agent's environment. Then every file-writing tool is denied, and a
# command is allowed only when each part of it is a read-only command (ls, cat, grep, git log...).
#
# Reads the PreToolUse event JSON on stdin (toolCall.name, toolCall.args.CommandLine or .Path) and
# answers on stdout with {"decision": "allow"}, {"decision": "deny", "reason": "..."} or
# {"decision": "force_ask", "reason": "..."}, always with exit 0.
#
# Fails closed: Antigravity lets a command through when a hook crashes, times out, exits non-zero
# or prints something that isn't JSON, so this script answers "deny" itself on any internal error,
# on input it can't read, or when python3 is missing. An empty command is allowed.
set -uo pipefail

root="${AF_ROOT:-$(dirname "$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)")}"
conf="$root/.agflow.conf"
conf_value() { # key default
    local value=""
    [[ -f "$conf" ]] && value="$(sed -nE "s/^$1=[\"']?([^\"' #]*)[\"']?.*/\1/p" "$conf" | tail -n 1)"
    echo "${value:-$2}"
}

deny_json() { # reason
    printf '{"decision": "deny", "reason": "%s"}\n' "$1"
    exit 0
}

command -v python3 >/dev/null 2>&1 || deny_json "Blocked: the agflow command guard needs python3, which is not installed. Tell the user."

input="$(cat)"
output="$(printf '%s' "$input" | python3 -c '
import json
import os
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


UNREADABLE = "Blocked: the agflow command guard could not read this command, so it denies it to be safe. Tell the user (the hook input format may have changed)."

WRITE_TOOLS = {"write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content"}
FLOW_FILES = (".agflow.conf", ".agents-flow.conf", ".agents/hooks.json", ".claude/settings.json")


READ_ONLY = os.environ.get("AGFLOW_READ_ONLY") == "1"
READ_ONLY_DENY = "Blocked: this is a read-only agflow session (free chat or planning). Do not change files or run commands that change anything; describe the change in your answer instead."
READ_ONLY_COMMANDS = {"ls", "cat", "head", "tail", "wc", "grep", "rg", "find", "pwd", "tree", "stat", "file", "du", "echo", "sort", "uniq", "cut", "diff", "true"}
# Commands of the kit itself that only read the board or the worktrees (crew, and flow before 2.0).
READ_ONLY_CREW = {"ticket": {"board", "available", "mine", "show", "pending", "whoami", "help"}, "wt": {"list", "url", "help"}}
# Redirections that only drop or merge output; anything else (> file, <, here-docs) may write.
HARMLESS_REDIRECT = re.compile(r"(?:\d?>|&>)\s*(?:&\d|/dev/null)(?=\s|;|&|\||$)")
READ_ONLY_GIT = {"status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "grep", "shortlog", "describe"}
FIND_WRITES = {"-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprint0", "-fprintf", "-fls"}


def ask(reason: str) -> None:
    print(json.dumps({"decision": "force_ask", "reason": reason}, ensure_ascii=False))
    sys.exit(0)


def is_flow_file(path: str) -> bool:
    norm = "/" + path.replace("\\", "/").lstrip("/")
    return "/.agflow/" in norm or "/.agents-flow/" in norm or any(norm.endswith("/" + name) for name in FLOW_FILES)


try:
    payload = json.load(sys.stdin)
    tool_call = payload["toolCall"]
    name = tool_call.get("name") or "run_command"
    args = tool_call["args"]
except Exception:
    deny(UNREADABLE)

if name in WRITE_TOOLS and READ_ONLY:
    deny(READ_ONLY_DENY)

if name in WRITE_TOOLS:
    path = args.get("Path") or args.get("TargetFile") if isinstance(args, dict) else None
    if not isinstance(path, str) or not path.strip():
        deny("Blocked: the agflow guard could not read which file this edit targets, so it denies it to be safe. Tell the user.")
    if is_flow_file(path):
        ask(f"`{path}` belongs to agflow (its scripts, settings or hooks). Editing it needs approval from the user.")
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


def read_only_segment(tokens: list[str]) -> bool:
    if not tokens:
        return True
    cmd = tokens[0]
    if cmd == "find":
        return not any(t in FIND_WRITES for t in tokens[1:])
    if cmd in READ_ONLY_COMMANDS:
        return True
    if cmd.endswith(".agflow/crew") or cmd.endswith(".agents-flow/flow"):
        if len(tokens) >= 2 and tokens[1] in {"version", "help"}:
            return True
        return len(tokens) >= 3 and tokens[2] in READ_ONLY_CREW.get(tokens[1], set())
    if cmd == "git":
        i = 1
        while i < len(tokens) and tokens[i].startswith("-"):
            i += 2 if tokens[i] in GIT_OPTS_WITH_VALUE else 1
        return i < len(tokens) and tokens[i] in READ_ONLY_GIT
    return False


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
    if READ_ONLY:
        # Redirections and command substitution can write or run anything: not read-only. Only
        # 2>&1 and >/dev/null style redirections are let through.
        plain = HARMLESS_REDIRECT.sub(" ", command)
        if re.search(r"[<>`]|[$][(]", plain):
            deny(READ_ONLY_DENY)
        if not all(read_only_segment(segment) for segment in split_segments(plain)):
            deny(READ_ONLY_DENY)
    for segment in split_segments(command):
        reason = inspect_segment(segment)
        if reason:
            deny(reason)
except SystemExit:
    raise
except Exception as error:
    deny(f"Blocked: the agflow command guard failed ({type(error).__name__}), so it denies the command to be safe. Tell the user.")

allow()
' "$(conf_value RELEASE_BRANCH main)" "$(conf_value INTEGRATION_BRANCH develop)" 2>/dev/null)"
status=$?

if (( status != 0 )) || [[ "$output" != \{* ]]; then
    deny_json "Blocked: the agflow command guard failed, so it denies the command to be safe. Tell the user."
fi
printf '%s\n' "$output"
