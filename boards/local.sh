#!/usr/bin/env bash
# agflow board adapter: a JSON file shared by every session on this machine.
#
# The board lives in the MAIN repo folder, .agflow/board/board.json (git-ignored), so every
# worktree sees the same file. Every change runs under flock, which makes `take` atomic: no
# double check is needed. Good for solo or offline projects; nobody else sees the tickets.
#
# States: todo → in-progress → in-develop → done. Labels: blocked.
# Sourced by the kit's lib.sh; see docs/boards.md.

_lb_dir() {
    # agflow 1.x kept the board in .agents-flow/board/: move it over the first time. (Goes away in 2.1.)
    if [[ ! -d "$AF_ROOT/.agflow/board" && -d "$AF_ROOT/.agents-flow/board" ]]; then
        mkdir -p "$AF_ROOT/.agflow" && mv "$AF_ROOT/.agents-flow/board" "$AF_ROOT/.agflow/board"
    fi
    mkdir -p "$AF_ROOT/.agflow/board" && echo "$AF_ROOT/.agflow/board"
}

# Runs one operation on the board under an exclusive lock: _lb op args…
_lb() {
    local dir
    dir="$(_lb_dir)"
    (
        flock -x 9
        python3 - "$dir/board.json" "$@" <<'PY'
import json, os, sys, time

path, op, args = sys.argv[1], sys.argv[2], sys.argv[3:]
board = {"next": 1, "tickets": {}}
if os.path.exists(path):
    with open(path) as fh:
        board = json.load(fh)
now = time.strftime("%Y-%m-%dT%H:%M:%S")
tickets = board["tickets"]


def save():
    tmp = path + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(board, fh, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


def get(n):
    if n not in tickets:
        sys.exit(f"Ticket #{n} does not exist on the local board.")
    return tickets[n]


def touch(t, comment=None):
    t["updated"] = now
    if comment:
        t["comments"].append({"at": now, "text": comment})


def line(n, t):
    return f"#{n}\t{t['title']}"


def ordered(pred):
    return [(n, t) for n, t in sorted(tickets.items(), key=lambda kv: int(kv[0])) if pred(t)]


def is_open(t):
    return t["state"] != "done"


if op == "new":
    n = str(board["next"])
    board["next"] += 1
    tickets[n] = {"title": args[0], "body": args[1], "state": "todo", "owner": "", "labels": [],
                  "created": now, "updated": now, "comments": []}
    save()
    print(n)
elif op == "available":
    for n, t in ordered(lambda t: t["state"] == "todo" and not t["owner"] and "blocked" not in t["labels"]):
        print(line(n, t))
elif op == "mine":
    for n, t in ordered(lambda t: is_open(t) and t["owner"] == args[0]):
        print(line(n, t))
elif op == "owner":
    print(get(args[0])["owner"])
elif op == "show":
    n = args[0]
    t = get(n)
    print(f"#{n} {t['title']}")
    print(f"state: {t['state']}  owner: {t['owner'] or '-'}  labels: {','.join(t['labels']) or '-'}  updated: {t['updated']}")
    print()
    print(t["body"] or "(no description)")
    for c in t["comments"]:
        print(f"\n--- {c['at']}\n{c['text']}")
elif op == "take":
    n, session, branch = args
    t = get(n)
    if t["owner"] and t["owner"] != session:
        sys.exit(f"Ticket #{n} is already taken by: {t['owner']}. Pick another one.")
    if not is_open(t):
        sys.exit(f"Ticket #{n} is closed.")
    t["owner"] = session
    t["state"] = "in-progress"
    touch(t, f"Taken by {session}. Branch: {branch}.")
    save()
elif op == "release":
    n, session = args
    t = get(n)
    t["owner"] = ""
    t["state"] = "todo"
    touch(t, f"{session} released it.")
    save()
elif op == "done":
    n, session, branch = args
    t = get(n)
    t["state"] = "in-develop"
    touch(t, f"Merged into {branch} by {session}. Published when the user asks to deploy.")
    save()
elif op == "pending":
    for n, t in ordered(lambda t: t["state"] == "in-develop"):
        print(line(n, t))
elif op == "refs":
    for n in args:
        print(f"- #{n} {get(n)['title']} (local board)")
elif op == "released":
    branch = args[0]
    for n in args[1:]:
        t = get(n)
        t["state"] = "done"
        touch(t, f"Published to {branch}.")
    save()
elif op == "comment":
    touch(get(args[0]), args[1])
    save()
elif op == "block":
    t = get(args[0])
    if "blocked" not in t["labels"]:
        t["labels"].append("blocked")
    touch(t, "Blocked, waiting for the user: " + args[1])
    save()
elif op == "unblock":
    t = get(args[0])
    t["labels"] = [label for label in t["labels"] if label != "blocked"]
    touch(t, "Unblocked.")
    save()
elif op == "summary":
    print("Available:")
    for n, t in ordered(lambda t: t["state"] == "todo" and not t["owner"] and "blocked" not in t["labels"]):
        print("  " + line(n, t))
    print("In progress:")
    for n, t in ordered(lambda t: t["state"] == "in-progress"):
        print(f"  {line(n, t)}\t[{t['owner']}] updated {t['updated'][:10]}")
    print("Blocked:")
    for n, t in ordered(lambda t: is_open(t) and "blocked" in t["labels"]):
        print("  " + line(n, t))
    print(f"In {args[0]}, not published:")
    for n, t in ordered(lambda t: t["state"] == "in-develop"):
        print("  " + line(n, t))
else:
    sys.exit("unknown local board operation: " + op)
PY
    ) 9>"$dir/board.lock"
}

bd_describe() {
    echo "local file board \`.agflow/board/board.json\` in the main folder (only this machine sees it; use \`.agflow/crew ticket show <n>\` to read a ticket)"
}

bd_available() { _lb available; }
bd_mine() { _lb mine "$1"; }
bd_owner() { _lb owner "$1"; }
bd_show() { _lb show "$1"; }
bd_take() { _lb take "$1" "$2" "$3"; }
bd_release() { _lb release "$1" "$2"; }
bd_done() { _lb done "$1" "$2" "$INTEGRATION_BRANCH"; }
bd_pending() { _lb pending; }
bd_release_refs() { _lb refs "$@"; }
bd_released() { _lb released "$RELEASE_BRANCH" "$@"; }
bd_new() { _lb new "$1" "${2:-}"; }
bd_comment() { _lb comment "$1" "$2"; }
bd_block() { _lb block "$1" "$2"; }
bd_unblock() { _lb unblock "$1"; }
bd_summary() { _lb summary "$INTEGRATION_BRANCH"; }
