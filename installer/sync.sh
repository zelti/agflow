#!/usr/bin/env bash
# Shared by install.sh and update.sh: writes every managed file of agflow into a project.
# Not installed in projects. Expects: AF_SRC (this repo), PROJECT (target), DRY_RUN (true|false).
#
# Ownership:
#   managed   .agflow/** (except extra-*.json and the board/cache folders), .claude/settings.json,
#             .agents/hooks.json, .claude/skills/{coordinate,plan,verify}, .agents/skills/{…},
#             the agflow block of AGENTS.md (or .ai/guidelines/agflow.md with Boost),
#             the agflow block of .dockerignore and .gitattributes (only when the project has them)
#   project   .agflow.conf, everything in AGENTS.md outside the markers, CLAUDE.md when it is
#             not just "@AGENTS.md", .agflow/extra-claude-settings.json,
#             .agflow/extra-agents-hooks.json, everything outside the agflow blocks,
#             .github/ISSUE_TEMPLATE/task.yml (created once, and only if the project has no templates)
#
# Migration from 1.x (.agents-flow/, .agents-flow.conf, flow): the conf, the extra-*.json files,
# the local board and the cache move to the new names first; then the new files are written; then
# forwarding copies go into .agents-flow/ (flow and the two hooks: sessions and worktrees opened
# before the update still call them); only then are the old files removed. The forwarding copies
# stay for the whole 2.0.x series.

AF_VERSION="$(cat "$AF_SRC/VERSION")"
SYNC_TMP="$(mktemp -d)"
trap 'rm -rf "$SYNC_TMP"' EXIT
CHANGES=0
NOTES=()

say() { echo "$*"; }
note() { NOTES+=("$*"); }

# put <dest relative to PROJECT> <source file> [mode]: writes only if the content changed.
# Generated files (not plain copies) show a diff in dry-run mode.
put() {
    local rel="$1" src="$2" mode="${3:-}" dest="$PROJECT/$1" status
    if [[ -f "$dest" ]] && cmp -s "$src" "$dest"; then
        if [[ -n "$mode" && "$(stat -c %a "$dest")" != "$mode" ]]; then
            status="chmod"
        else
            return 0
        fi
    elif [[ -f "$dest" ]]; then
        status="update"
    else
        status="create"
    fi
    CHANGES=$((CHANGES + 1))
    if [[ "$DRY_RUN" == true ]]; then
        say "would $status  $rel"
        if [[ "${SHOW_DIFF:-}" == true && "$status" != chmod ]]; then
            if [[ -f "$dest" ]]; then
                diff -u --label "a/$rel" --label "b/$rel" "$dest" "$src" | sed 's/^/    /' | head -n 400 || true
            else
                sed 's/^/    + /' "$src" | head -n 400 || true
            fi
        fi
        return 0
    fi
    mkdir -p "$(dirname "$dest")"
    if [[ "$status" != chmod ]]; then
        cat "$src" > "$dest"
    fi
    [[ -n "$mode" ]] && chmod "$mode" "$dest"
    say "$status  $rel"
}

# Generated file: same as put, but always shows its diff in dry-run mode.
put_generated() { SHOW_DIFF=true put "$@"; }

remove() { # rel
    [[ -e "$PROJECT/$1" ]] || return 0
    CHANGES=$((CHANGES + 1))
    if [[ "$DRY_RUN" == true ]]; then
        say "would remove  $1"
    else
        rm -f "$PROJECT/$1"
        rmdir -p "$(dirname "$PROJECT/$1")" 2>/dev/null || true
        say "remove  $1"
    fi
}

move() { # from to, relative to PROJECT; a file or a folder. Skipped when the target exists.
    [[ -e "$PROJECT/$1" && ! -e "$PROJECT/$2" ]] || return 0
    CHANGES=$((CHANGES + 1))
    if [[ "$DRY_RUN" == true ]]; then
        say "would move  $1 → $2"
    else
        mkdir -p "$(dirname "$PROJECT/$2")"
        mv "$PROJECT/$1" "$PROJECT/$2"
        say "move  $1 → $2"
    fi
}

# The project's file under its 2.x name, or under its 1.x name before the migration ran (dry run).
project_file() { # new-rel old-rel
    if [[ -e "$PROJECT/$1" ]]; then echo "$PROJECT/$1"; else echo "$PROJECT/$2"; fi
}

# render <template> <out>: replaces {{KEY}} with the value of $KEY.
render() {
    python3 - "$1" "$2" <<'PY'
import os, re, sys
text = open(sys.argv[1]).read()
def sub(m):
    key = m.group(1)
    if key not in os.environ:
        sys.exit(f"agflow: no value for {{{{{key}}}}} in {sys.argv[1]}")
    return os.environ[key]
open(sys.argv[2], "w").write(re.sub(r"\{\{([A-Z_]+)\}\}", sub, text))
PY
}

# merge_json <base> <extra> <out>: deep merge, extra wins; lists are concatenated without duplicates.
merge_json() {
    python3 - "$1" "$2" "$3" <<'PY'
import json, sys
def merge(a, b):
    if isinstance(a, dict) and isinstance(b, dict):
        out = dict(a)
        for k, v in b.items():
            out[k] = merge(a[k], v) if k in a else v
        return out
    if isinstance(a, list) and isinstance(b, list):
        return a + [x for x in b if x not in a]
    return b
base = json.load(open(sys.argv[1]))
try:
    extra = json.load(open(sys.argv[2]))
except FileNotFoundError:
    extra = {}
with open(sys.argv[3], "w") as fh:
    json.dump(merge(base, extra), fh, indent=4, ensure_ascii=False)
    fh.write("\n")
PY
}

# put_block <file relative to PROJECT> <lines>: writes the lines between "# agflow:start" and
# "# agflow:end" in that file (also replacing a 1.x "# agents-flow:start" block); the rest of the
# file is the project's. Keeps CRLF line endings. Stops on a start marker without its end, rather
# than guess where the block ends and drop the project's lines.
put_block() {
    python3 - "$PROJECT/$1" "$2" "$SYNC_TMP/block-out" <<'PY' || exit 1
import re, sys
path, lines, out = sys.argv[1:]
raw = open(path, newline="").read()
crlf = "\r\n" in raw
text = raw.replace("\r\n", "\n")
block = ("# agflow:start (managed by agflow; write your own lines outside this block)\n"
         + open(lines).read() + "# agflow:end\n")
start = re.compile(r"^# (?:agents-flow|agflow):start\b", re.M)
whole = re.compile(r"^# (?:agents-flow|agflow):start\b.*?^# (?:agents-flow|agflow):end[ \t]*(?:\n|\Z)", re.S | re.M)
starts, blocks = len(start.findall(text)), len(whole.findall(text))
if starts != blocks or blocks > 1:
    sys.exit(f"agflow: {path} has a '# agflow:start' line without its '# agflow:end', or more than one "
             "agflow block. Fix it by hand (one start line, one end line) and run again.")
if blocks:
    text = whole.sub(lambda m: block, text, count=1)
else:
    text = (text.rstrip("\n") + "\n\n" if text.strip() else "") + block
if crlf:
    text = text.replace("\n", "\r\n")
open(out, "w", newline="").write(text)
PY
    put_generated "$1" "$SYNC_TMP/block-out"
}

# Loads the project's conf (and the adapter and board, to know what they offer) into this shell.
load_conf() { # conf file
    REPO=""
    BOARD="local"
    ADAPTER="node"
    SITE_NAME="$(basename "$(dirname "$(git -C "$PROJECT" rev-parse --path-format=absolute --git-common-dir)")")"
    INTEGRATION_BRANCH="develop"
    RELEASE_BRANCH="main"
    LABEL_AGENT_PREFIX="agent:"
    LABEL_BLOCKED="blocked"
    LABEL_READY="in-develop"
    LABEL_IN_PROGRESS="in-progress"
    AF_ROOT="$PROJECT"
    AF_HOME="$AF_SRC/core"
    # shellcheck disable=SC1090
    source "$1"
    [[ -f "$AF_SRC/adapters/$ADAPTER.sh" ]] || { echo "Unknown adapter '$ADAPTER' (see $AF_SRC/adapters)." >&2; exit 1; }
    [[ -f "$AF_SRC/boards/$BOARD.sh" ]] || { echo "Unknown board '$BOARD' (see $AF_SRC/boards)." >&2; exit 1; }
    # shellcheck disable=SC1090
    source "$AF_SRC/adapters/$ADAPTER.sh"
    # shellcheck disable=SC1090
    source "$AF_SRC/boards/$BOARD.sh"
    # shellcheck disable=SC1090
    source "$1"
    HAS_SITE=false
    declare -F af_site_url >/dev/null && HAS_SITE=true
}

# 1.x → 2.x: the project-owned files move to their new names before anything is written.
migrate_1x() {
    [[ -e "$PROJECT/.agents-flow.conf" || -e "$PROJECT/.agents-flow/extra-claude-settings.json" \
        || -e "$PROJECT/.agents-flow/extra-agents-hooks.json" || -d "$PROJECT/.agents-flow/board" ]] || return 0
    move .agents-flow.conf .agflow.conf
    move .agents-flow/extra-claude-settings.json .agflow/extra-claude-settings.json
    move .agents-flow/extra-agents-hooks.json .agflow/extra-agents-hooks.json
    move .agents-flow/board .agflow/board
    move .agents-flow/cache .agflow/cache
    note "agflow 2.0 moved the kit from .agents-flow/ to .agflow/ (flow is now .agflow/crew, the conf is .agflow.conf). .agents-flow/ keeps small forwarding copies of flow and the hooks for sessions and worktrees opened before the update; they go away in 2.1."
}

sync_project() { # conf file
    local conf="$1" f rel manifest_old manifest_new req skill extra legacy=false
    if [[ -f "$PROJECT/.agents-flow/MANIFEST" ]] \
        || { [[ -f "$PROJECT/.agflow/MANIFEST" ]] && grep -qxF .agents-flow/flow "$PROJECT/.agflow/MANIFEST"; }; then
        legacy=true
    fi
    migrate_1x
    [[ "$conf" == "$PROJECT/.agents-flow.conf" && -f "$PROJECT/.agflow.conf" ]] && conf="$PROJECT/.agflow.conf"
    load_conf "$conf"

    export AF_VERSION INTEGRATION_BRANCH RELEASE_BRANCH LABEL_AGENT_PREFIX LABEL_BLOCKED LABEL_READY
    export BOARD_DESCRIPTION SITE_URL_PATTERN VERIFY_NOTES
    BOARD_DESCRIPTION="$(bd_describe)"
    SITE_URL_PATTERN=""
    [[ "$HAS_SITE" == true ]] && SITE_URL_PATTERN="$(af_site_url '<n>')"
    VERIFY_NOTES=""
    [[ -f "$AF_SRC/templates/skills/verify/adapters/$ADAPTER.md" ]] && VERIFY_NOTES="$(cat "$AF_SRC/templates/skills/verify/adapters/$ADAPTER.md")"$'\n'

    # 1. Scripts, adapter and board in .agflow/.
    manifest_new="$SYNC_TMP/MANIFEST"
    : > "$manifest_new"
    managed() { echo "$1" >> "$manifest_new"; }

    printf '%s\n' "$AF_VERSION" > "$SYNC_TMP/VERSION"
    put .agflow/VERSION "$SYNC_TMP/VERSION"; managed .agflow/VERSION
    for f in crew lib.sh ticket.sh worktree.sh check.sh hooks/on-stop.sh hooks/command-guard.sh; do
        put ".agflow/$f" "$AF_SRC/core/$f" 755; managed ".agflow/$f"
    done
    put .agflow/adapter.sh "$AF_SRC/adapters/$ADAPTER.sh" 644; managed .agflow/adapter.sh
    put .agflow/board.sh "$AF_SRC/boards/$BOARD.sh" 644; managed .agflow/board.sh
    for req in $(sed -nE 's/^# requires: *//p' "$AF_SRC/boards/$BOARD.sh"); do
        put ".agflow/boards/$req.sh" "$AF_SRC/boards/$req.sh" 644; managed ".agflow/boards/$req.sh"
    done

    # 2. Claude Code settings (+ the project's extra settings) and Antigravity hooks. A settings
    #    file that has no agflow hook yet is the project's own: it becomes the extra file.
    if [[ -f "$PROJECT/.claude/settings.json" ]] && ! grep -q 'hooks/on-stop.sh' "$PROJECT/.claude/settings.json" \
        && [[ ! -f "$(project_file .agflow/extra-claude-settings.json .agents-flow/extra-claude-settings.json)" ]]; then
        put .agflow/extra-claude-settings.json "$PROJECT/.claude/settings.json"
        note "Your previous .claude/settings.json goes to .agflow/extra-claude-settings.json and is merged into the managed one. Review it: drop anything the old flow put there."
    fi
    render "$AF_SRC/templates/claude-settings.json" "$SYNC_TMP/claude.json"
    extra="$(project_file .agflow/extra-claude-settings.json .agents-flow/extra-claude-settings.json)"
    [[ "$DRY_RUN" == true && ! -f "$extra" && -f "$PROJECT/.claude/settings.json" ]] \
        && ! grep -q 'hooks/on-stop.sh' "$PROJECT/.claude/settings.json" && extra="$PROJECT/.claude/settings.json"
    merge_json "$SYNC_TMP/claude.json" "$extra" "$SYNC_TMP/claude-merged.json"
    put_generated .claude/settings.json "$SYNC_TMP/claude-merged.json"

    if [[ -f "$PROJECT/.agents/hooks.json" ]] && ! grep -q 'hooks/on-stop.sh' "$PROJECT/.agents/hooks.json" \
        && [[ ! -f "$(project_file .agflow/extra-agents-hooks.json .agents-flow/extra-agents-hooks.json)" ]]; then
        put .agflow/extra-agents-hooks.json "$PROJECT/.agents/hooks.json"
        note "Your previous .agents/hooks.json goes to .agflow/extra-agents-hooks.json and is merged into the managed one. Review it: drop anything the old flow put there."
    fi
    render "$AF_SRC/templates/agents-hooks.json" "$SYNC_TMP/agents.json"
    extra="$(project_file .agflow/extra-agents-hooks.json .agents-flow/extra-agents-hooks.json)"
    [[ "$DRY_RUN" == true && ! -f "$extra" && -f "$PROJECT/.agents/hooks.json" ]] \
        && ! grep -q 'hooks/on-stop.sh' "$PROJECT/.agents/hooks.json" && extra="$PROJECT/.agents/hooks.json"
    merge_json "$SYNC_TMP/agents.json" "$extra" "$SYNC_TMP/agents-merged.json"
    put_generated .agents/hooks.json "$SYNC_TMP/agents-merged.json"

    # 3. Skills, identical for Claude Code and Antigravity. verify only when the stack has a site.
    for skill in coordinate plan verify; do
        [[ "$skill" == verify && "$HAS_SITE" != true ]] && continue
        render "$AF_SRC/templates/skills/$skill/SKILL.md" "$SYNC_TMP/$skill.md"
        for f in .claude .agents; do
            put "$f/skills/$skill/SKILL.md" "$SYNC_TMP/$skill.md" 644; managed "$f/skills/$skill/SKILL.md"
        done
    done

    # Forwarding copies under the 1.x names, for projects that had 1.x (the whole 2.0.x series).
    if [[ "$legacy" == true ]]; then
        put .agents-flow/flow "$AF_SRC/installer/legacy/flow" 755; managed .agents-flow/flow
        for f in on-stop.sh command-guard.sh; do
            put ".agents-flow/hooks/$f" "$AF_SRC/installer/legacy/$f" 755; managed ".agents-flow/hooks/$f"
        done
    fi

    # Files managed by the previous version that this one no longer writes (read before removing:
    # the 1.x manifest lists itself).
    managed .agflow/MANIFEST
    manifest_old="$(project_file .agflow/MANIFEST .agents-flow/MANIFEST)"
    if [[ -f "$manifest_old" ]]; then
        cp "$manifest_old" "$SYNC_TMP/MANIFEST.old"
        while IFS= read -r rel; do
            [[ -n "$rel" ]] && ! grep -qxF "$rel" "$manifest_new" && remove "$rel"
        done < "$SYNC_TMP/MANIFEST.old"
    fi
    put .agflow/MANIFEST "$manifest_new"

    # 4. Rules.
    render "$AF_SRC/templates/rules/flow.md" "$SYNC_TMP/rules.md"
    if [[ -f "$AF_SRC/templates/rules/adapters/$ADAPTER.md" ]]; then
        render "$AF_SRC/templates/rules/adapters/$ADAPTER.md" "$SYNC_TMP/rules-adapter.md"
        { echo; cat "$SYNC_TMP/rules-adapter.md"; } >> "$SYNC_TMP/rules.md"
    fi
    if [[ -f "$PROJECT/boost.json" ]]; then
        local before="$CHANGES"
        put_generated .ai/guidelines/agflow.md "$SYNC_TMP/rules.md"
        remove .ai/guidelines/agents-flow.md
        if [[ "$CHANGES" -gt "$before" ]]; then
            note "Laravel Boost project: regenerate AGENTS.md and CLAUDE.md with 'php artisan boost:update' (DevForge: forge run php artisan boost:update --no-interaction)."
        fi
    else
        python3 - "$PROJECT/AGENTS.md" "$SYNC_TMP/rules.md" "$AF_VERSION" "$SYNC_TMP/AGENTS.md" <<'PY' || exit 1
import os, re, sys
path, rules, version, out = sys.argv[1:]
block = f"<!-- agflow:start v{version} -->\n" + open(rules).read().rstrip("\n") + "\n<!-- agflow:end -->\n"
if os.path.exists(path):
    text = open(path).read()
else:
    text = ("# AGENTS.md\n\nWrite this project's own rules here: what it is, language of commits and UI, "
            "business rules, hard-won technical details. The block below is managed by agflow.\n")
start = re.compile(r"<!-- (?:agents-flow|agflow):start")
whole = re.compile(r"<!-- (?:agents-flow|agflow):start[^>]*-->.*?<!-- (?:agents-flow|agflow):end -->\n?", re.S)
starts, blocks = len(start.findall(text)), len(whole.findall(text))
if starts != blocks or blocks > 1:
    sys.exit(f"agflow: {path} has an agflow:start marker without its agflow:end, or more than one agflow "
             "block. Fix it by hand (one start, one end) and run again.")
if blocks:
    text = whole.sub(lambda m: block, text, count=1)
else:
    text = text.rstrip("\n") + "\n\n" + block
open(out, "w").write(text)
PY
        put_generated AGENTS.md "$SYNC_TMP/AGENTS.md"
        printf '@AGENTS.md\n' > "$SYNC_TMP/CLAUDE.md"
        if [[ ! -f "$PROJECT/CLAUDE.md" ]] || [[ "$(tr -d '[:space:]' < "$PROJECT/CLAUDE.md")" == "@AGENTS.md" ]]; then
            put_generated CLAUDE.md "$SYNC_TMP/CLAUDE.md"
        elif ! grep -qx '@AGENTS.md' "$PROJECT/CLAUDE.md"; then
            note "CLAUDE.md has its own content and does not import AGENTS.md: add a line '@AGENTS.md' to it, or Claude Code won't see the flow rules."
        fi
    fi

    # 5. .gitignore.
    touch "$SYNC_TMP/gitignore"
    [[ -f "$PROJECT/.gitignore" ]] && cat "$PROJECT/.gitignore" > "$SYNC_TMP/gitignore"
    local missing=()
    for f in .worktrees/ .agflow/cache/ .agflow/board/; do
        sed -E 's#^/##; s#/$##' "$SYNC_TMP/gitignore" | grep -qxF "${f%/}" || missing+=("$f")
    done
    if ((${#missing[@]})); then
        { [[ -s "$SYNC_TMP/gitignore" && "$(tail -c 1 "$SYNC_TMP/gitignore")" != "" ]] && echo
          [[ -s "$SYNC_TMP/gitignore" ]] && echo
          echo "# agflow"
          printf '%s\n' "${missing[@]}"; } >> "$SYNC_TMP/gitignore"
        put_generated .gitignore "$SYNC_TMP/gitignore"
    fi

    # 6. Keep the agents' files out of what ships: an agflow block in .dockerignore (Docker builds)
    #    and in .gitattributes (export-ignore, for git archive), when the project has those files.
    #    The 1.x names stay in the list while their forwarding copies exist.
    local shipped=(.agflow .agflow.conf .agents-flow .agents-flow.conf .worktrees .agents .claude AGENTS.md CLAUDE.md GEMINI.md)
    [[ -f "$PROJECT/boost.json" ]] && shipped+=(.ai/guidelines/agflow.md)
    if [[ -f "$PROJECT/.dockerignore" ]]; then
        printf '%s\n' "${shipped[@]}" > "$SYNC_TMP/block"
        put_block .dockerignore "$SYNC_TMP/block"
    fi
    if [[ -f "$PROJECT/.gitattributes" ]]; then
        printf '/%s export-ignore\n' "${shipped[@]}" > "$SYNC_TMP/block"
        put_block .gitattributes "$SYNC_TMP/block"
    fi

    # 7. GitHub issue template: project-owned, created once, and only if the project has none of its own.
    if [[ "$BOARD" == github-* && ! -f "$PROJECT/.github/ISSUE_TEMPLATE/task.yml" ]]; then
        local own=()
        for f in "$PROJECT"/.github/ISSUE_TEMPLATE/*.{yml,yaml,md} "$PROJECT"/{.github/,docs/,}ISSUE_TEMPLATE.md; do
            [[ -f "$f" ]] || continue
            [[ "$(basename "$f")" == config.yml || "$(basename "$f")" == config.yaml ]] && continue
            own+=("${f#"$PROJECT/"}")
        done
        if ((${#own[@]})); then
            note "The project already has issue templates (${own[*]}), so agflow's task.yml was not added. Its fields are in $AF_SRC/templates/github/ISSUE_TEMPLATE/task.yml if you want them."
        else
            put .github/ISSUE_TEMPLATE/task.yml "$AF_SRC/templates/github/ISSUE_TEMPLATE/task.yml"
        fi
    fi

    if [[ "$DRY_RUN" == true ]]; then
        say "Dry run: $CHANGES change(s) would be made. Nothing was written."
    elif [[ "$CHANGES" -eq 0 ]]; then
        say "agflow $AF_VERSION: everything is up to date."
    else
        say "agflow $AF_VERSION: $CHANGES change(s) made. Review and commit them."
    fi
    if ((${#NOTES[@]})); then
        echo
        printf 'Note: %s\n' "${NOTES[@]}"
    fi
}
