#!/usr/bin/env bash
# Shared by install.sh and update.sh: writes every managed file of agflow into a project.
# Not installed in projects. Expects: AF_SRC (this repo), PROJECT (target), DRY_RUN (true|false).
#
# Ownership:
#   managed   .agents-flow/** (except extra-*.json), .claude/settings.json, .agents/hooks.json,
#             .claude/skills/{coordinate,plan,verify}, .agents/skills/{coordinate,plan,verify},
#             the agflow block of AGENTS.md (or .ai/guidelines/agents-flow.md with Boost),
#             the agflow block of .dockerignore and .gitattributes (only when the project has them)
#   project   .agents-flow.conf, everything in AGENTS.md outside the markers, CLAUDE.md when it is
#             not just "@AGENTS.md", .agents-flow/extra-claude-settings.json,
#             .agents-flow/extra-agents-hooks.json, everything outside the agflow blocks,
#             .github/ISSUE_TEMPLATE/task.yml (created once, and only if the project has no templates)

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

# render <template> <out>: replaces {{KEY}} with the value of $KEY.
render() {
    python3 - "$1" "$2" <<'PY'
import os, re, sys
text = open(sys.argv[1]).read()
def sub(m):
    key = m.group(1)
    if key not in os.environ:
        sys.exit(f"agents-flow: no value for {{{{{key}}}}} in {sys.argv[1]}")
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

# put_block <file relative to PROJECT> <lines>: writes the lines between "# agents-flow:start" and
# "# agents-flow:end" in that file, replacing an earlier block; the rest of the file is the project's.
put_block() {
    python3 - "$PROJECT/$1" "$2" "$SYNC_TMP/block-out" <<'PY'
import re, sys
path, lines, out = sys.argv[1:]
block = ("# agents-flow:start (managed by agflow; write your own lines outside this block)\n"
         + open(lines).read() + "# agents-flow:end\n")
text = open(path).read()
pattern = re.compile(r"^# agents-flow:start.*?^# agents-flow:end\n?", re.S | re.M)
if pattern.search(text):
    text = pattern.sub(lambda m: block, text, count=1)
else:
    text = (text.rstrip("\n") + "\n\n" if text.strip() else "") + block
open(out, "w").write(text)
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

sync_project() { # conf file
    local conf="$1" f rel manifest_old manifest_new req skill extra
    load_conf "$conf"

    export AF_VERSION INTEGRATION_BRANCH RELEASE_BRANCH LABEL_AGENT_PREFIX LABEL_BLOCKED LABEL_READY
    export BOARD_DESCRIPTION SITE_URL_PATTERN VERIFY_NOTES
    BOARD_DESCRIPTION="$(bd_describe)"
    SITE_URL_PATTERN=""
    [[ "$HAS_SITE" == true ]] && SITE_URL_PATTERN="$(af_site_url '<n>')"
    VERIFY_NOTES=""
    [[ -f "$AF_SRC/templates/skills/verify/adapters/$ADAPTER.md" ]] && VERIFY_NOTES="$(cat "$AF_SRC/templates/skills/verify/adapters/$ADAPTER.md")"$'\n'

    # 1. Scripts, adapter and board in .agents-flow/.
    manifest_new="$SYNC_TMP/MANIFEST"
    : > "$manifest_new"
    managed() { echo "$1" >> "$manifest_new"; }

    printf '%s\n' "$AF_VERSION" > "$SYNC_TMP/VERSION"
    put .agents-flow/VERSION "$SYNC_TMP/VERSION"; managed .agents-flow/VERSION
    for f in flow lib.sh ticket.sh worktree.sh check.sh hooks/on-stop.sh hooks/command-guard.sh; do
        put ".agents-flow/$f" "$AF_SRC/core/$f" 755; managed ".agents-flow/$f"
    done
    put .agents-flow/adapter.sh "$AF_SRC/adapters/$ADAPTER.sh" 644; managed .agents-flow/adapter.sh
    put .agents-flow/board.sh "$AF_SRC/boards/$BOARD.sh" 644; managed .agents-flow/board.sh
    for req in $(sed -nE 's/^# requires: *//p' "$AF_SRC/boards/$BOARD.sh"); do
        put ".agents-flow/boards/$req.sh" "$AF_SRC/boards/$req.sh" 644; managed ".agents-flow/boards/$req.sh"
    done

    # 2. Claude Code settings (+ the project's extra settings) and Antigravity hooks.
    if [[ -f "$PROJECT/.claude/settings.json" ]] && ! grep -q '.agents-flow/hooks/on-stop.sh' "$PROJECT/.claude/settings.json" \
        && [[ ! -f "$PROJECT/.agents-flow/extra-claude-settings.json" ]]; then
        put .agents-flow/extra-claude-settings.json "$PROJECT/.claude/settings.json"
        note "Your previous .claude/settings.json goes to .agents-flow/extra-claude-settings.json and is merged into the managed one. Review it: drop anything the old flow put there."
    fi
    render "$AF_SRC/templates/claude-settings.json" "$SYNC_TMP/claude.json"
    extra="$PROJECT/.agents-flow/extra-claude-settings.json"
    [[ "$DRY_RUN" == true && ! -f "$extra" && -f "$PROJECT/.claude/settings.json" ]] \
        && ! grep -q '.agents-flow/hooks/on-stop.sh' "$PROJECT/.claude/settings.json" && extra="$PROJECT/.claude/settings.json"
    merge_json "$SYNC_TMP/claude.json" "$extra" "$SYNC_TMP/claude-merged.json"
    put_generated .claude/settings.json "$SYNC_TMP/claude-merged.json"

    if [[ -f "$PROJECT/.agents/hooks.json" ]] && ! grep -q '.agents-flow/hooks/on-stop.sh' "$PROJECT/.agents/hooks.json" \
        && [[ ! -f "$PROJECT/.agents-flow/extra-agents-hooks.json" ]]; then
        put .agents-flow/extra-agents-hooks.json "$PROJECT/.agents/hooks.json"
        note "Your previous .agents/hooks.json goes to .agents-flow/extra-agents-hooks.json and is merged into the managed one. Review it: drop anything the old flow put there."
    fi
    render "$AF_SRC/templates/agents-hooks.json" "$SYNC_TMP/agents.json"
    extra="$PROJECT/.agents-flow/extra-agents-hooks.json"
    [[ "$DRY_RUN" == true && ! -f "$extra" && -f "$PROJECT/.agents/hooks.json" ]] \
        && ! grep -q '.agents-flow/hooks/on-stop.sh' "$PROJECT/.agents/hooks.json" && extra="$PROJECT/.agents/hooks.json"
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

    # Files managed by the previous version that this one no longer writes.
    managed .agents-flow/MANIFEST
    manifest_old="$PROJECT/.agents-flow/MANIFEST"
    if [[ -f "$manifest_old" ]]; then
        while IFS= read -r rel; do
            [[ -n "$rel" ]] && ! grep -qxF "$rel" "$manifest_new" && remove "$rel"
        done < "$manifest_old"
    fi
    put .agents-flow/MANIFEST "$manifest_new"

    # 4. Rules.
    render "$AF_SRC/templates/rules/flow.md" "$SYNC_TMP/rules.md"
    if [[ -f "$AF_SRC/templates/rules/adapters/$ADAPTER.md" ]]; then
        render "$AF_SRC/templates/rules/adapters/$ADAPTER.md" "$SYNC_TMP/rules-adapter.md"
        { echo; cat "$SYNC_TMP/rules-adapter.md"; } >> "$SYNC_TMP/rules.md"
    fi
    if [[ -f "$PROJECT/boost.json" ]]; then
        local before="$CHANGES"
        put_generated .ai/guidelines/agents-flow.md "$SYNC_TMP/rules.md"
        if [[ "$CHANGES" -gt "$before" ]]; then
            note "Laravel Boost project: regenerate AGENTS.md and CLAUDE.md with 'php artisan boost:update' (DevForge: forge run php artisan boost:update --no-interaction)."
        fi
    else
        python3 - "$PROJECT/AGENTS.md" "$SYNC_TMP/rules.md" "$AF_VERSION" "$SYNC_TMP/AGENTS.md" <<'PY'
import os, re, sys
path, rules, version, out = sys.argv[1:]
block = f"<!-- agents-flow:start v{version} -->\n" + open(rules).read().rstrip("\n") + "\n<!-- agents-flow:end -->\n"
if os.path.exists(path):
    text = open(path).read()
else:
    text = ("# AGENTS.md\n\nWrite this project's own rules here: what it is, language of commits and UI, "
            "business rules, hard-won technical details. The block below is managed by agflow.\n")
pattern = re.compile(r"<!-- agents-flow:start[^>]*-->.*?<!-- agents-flow:end -->\n?", re.S)
if pattern.search(text):
    text = pattern.sub(lambda m: block, text, count=1)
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
    for f in .worktrees/ .agents-flow/cache/ .agents-flow/board/; do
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
    local shipped=(.agents-flow .agents-flow.conf .worktrees .agents .claude AGENTS.md CLAUDE.md)
    [[ -f "$PROJECT/boost.json" ]] && shipped+=(.ai/guidelines/agents-flow.md)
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
        for f in "$PROJECT"/.github/ISSUE_TEMPLATE/*.{yml,yaml,md}; do
            [[ -f "$f" && "$(basename "$f")" != config.yml ]] && own+=("${f#"$PROJECT/"}")
        done
        if ((${#own[@]})); then
            note "The project already has issue templates (${own[*]}), so agflow's task.yml was not added. Its fields are in $AF_SRC/templates/github/ISSUE_TEMPLATE/task.yml if you want them."
        else
            put .github/ISSUE_TEMPLATE/task.yml "$AF_SRC/templates/github/ISSUE_TEMPLATE/task.yml"
        fi
    fi

    if [[ "$DRY_RUN" == true ]]; then
        say "Dry run: $CHANGES file(s) would change. Nothing was written."
    elif [[ "$CHANGES" -eq 0 ]]; then
        say "agflow $AF_VERSION: everything is up to date."
    else
        say "agflow $AF_VERSION: $CHANGES file(s) written. Review and commit them."
    fi
    if ((${#NOTES[@]})); then
        echo
        printf 'Note: %s\n' "${NOTES[@]}"
    fi
}
