#!/usr/bin/env bash
# Installs (or removes) agflow's skills and hooks in each agent's user config (kit 2.3), so that
# kit updates reach every project without a pull request in each.
#
#   global.sh install <kit folder> | remove
#
# Run by install-kit.sh. Per agent (agents/<name>.sh): the skills become symlinks to the kit's
# current version (<name>_global_skills_dir/agflow-*), and agflow's hook entries are merged into
# the agent's user settings file. Only agflow's own entries are added, replaced or removed; the
# rest of the file is the user's and is kept. Before a settings file changes, a copy is saved next
# to it as <file>.agflow-backup-<date>. An agent whose config folder does not exist (not
# installed for this user) is skipped.
#
# Where (overridable, e.g. for tests): Claude Code in ${CLAUDE_CONFIG_DIR:-~/.claude},
# Antigravity in ${AGFLOW_GEMINI_CONFIG:-~/.gemini/config}.
set -euo pipefail

src="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
action="${1:-}"
kit="${2:-}"
home="${AGFLOW_KIT_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/agflow/kit}"

# json_hooks <style> <settings file> <template> install|remove: prints "changed" when it wrote.
#   style claude: entries under "hooks": {<event>: [{matcher?, hooks: [...]}]}; agflow's are the
#                 ones whose command calls hooks/global.sh.
#   style keys:   top-level named entries (Antigravity); agflow's are the agflow-* keys.
json_hooks() {
    python3 - "$@" <<'PY'
import json, os, shutil, sys, time
style, path, template, action = sys.argv[1:]
try:
    raw = open(path).read()
    data = json.loads(raw) if raw.strip() else {}
except FileNotFoundError:
    raw, data = None, {}
before = json.dumps(data, sort_keys=True)
tpl = json.load(open(template))

def ours(entry):
    return any("hooks/global.sh" in (h.get("command") or "") for h in entry.get("hooks", []))

if style == "claude":
    hooks = data.setdefault("hooks", {})
    for event in list(hooks):
        hooks[event] = [e for e in hooks[event] if not ours(e)]
        if not hooks[event]:
            del hooks[event]
    if action == "install":
        for event, entries in tpl["hooks"].items():
            hooks.setdefault(event, []).extend(entries)
    if not hooks:
        del data["hooks"]
else:
    for key in [k for k in data if k.startswith("agflow-")]:
        del data[key]
    if action == "install":
        data.update(tpl)

if json.dumps(data, sort_keys=True) == before:
    sys.exit(0)
os.makedirs(os.path.dirname(path), exist_ok=True)
if raw is not None:
    shutil.copy2(path, f"{path}.agflow-backup-{time.strftime('%Y%m%d-%H%M%S')}")
with open(path + ".agflow-tmp", "w") as fh:
    json.dump(data, fh, indent=2, ensure_ascii=False)
    fh.write("\n")
os.replace(path + ".agflow-tmp", path)
print("changed")
PY
}

# global_skills <skills dir> install|remove: symlinks agflow-* to the kit's current version. A
# real folder with the same name is the user's: left alone, with a note.
global_skills() {
    local dir="$1" act="$2" target name link
    if [[ "$act" == remove ]]; then
        for link in "$dir"/agflow-*; do
            [[ -L "$link" && "$(readlink "$link")" == "$home/"* ]] && rm -f "$link" && echo "  removed skill $(basename "$link")"
        done
        return 0
    fi
    mkdir -p "$dir"
    for target in "$kit"/skills/agflow-*; do
        name="$(basename "$target")"
        link="$dir/$name"
        if [[ -e "$link" && ! -L "$link" ]]; then
            echo "  $link is a folder of your own: left as it is (agflow's $name not installed there)."
            continue
        fi
        [[ "$(readlink "$link" 2>/dev/null)" == "$home/current/skills/$name" ]] && continue
        ln -sfn "$home/current/skills/$name" "$link"
        echo "  skill $name"
    done
    # Skills an older kit installed and this one no longer has.
    for link in "$dir"/agflow-*; do
        [[ -L "$link" && ! -e "$kit/skills/$(basename "$link")" && "$(readlink "$link")" == "$home/"* ]] \
            && rm -f "$link" && echo "  removed skill $(basename "$link")"
    done
    return 0
}

case "$action" in
    install) [[ -d "$kit/skills" ]] || { echo "global.sh: no skills in '$kit'." >&2; exit 1; } ;;
    remove) ;;
    *) echo "usage: global.sh install <kit folder> | remove" >&2; exit 1 ;;
esac

for f in "$src"/agents/*.sh; do
    agent="$(basename "$f" .sh)"
    # shellcheck disable=SC1090
    source "$f"
    declare -F "${agent}_global_config" >/dev/null || continue
    config="$("${agent}_global_config")"
    [[ -d "$config" ]] || continue # the agent is not installed for this user
    out="$(global_skills "$("${agent}_global_skills_dir")" "$action")"
    settings="$("${agent}_global_settings_file")"
    if [[ "$(json_hooks "$("${agent}_global_hooks_style")" "$settings" "$src/templates/global/$agent-hooks.json" "$action")" == changed ]]; then
        out+="${out:+$'\n'}  hooks in $settings (previous copy: $settings.agflow-backup-*)"
    fi
    # Only what changed is printed: running it again prints nothing.
    [[ -n "$out" ]] && printf '%s (%s):\n%s\n' "$agent" "$config" "$out"
done
exit 0
