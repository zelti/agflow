# shellcheck shell=bash
# Claude Code. An agent adapter: what the kit does differently for each agent, in one file.
# Sourced by the kit's lib.sh and hooks/on-stop.sh, and by the installer (sync.sh), which provides
# render, merge_json, put, put_generated, note and project_file for claude_install.
#
# Contract (every agent file defines all of them, prefixed with its name; see docs/agents.md):
#   <name>_detect        succeeds when the current process runs inside this agent
#   <name>_session_id    the agent's conversation id, or nothing
#   <name>_stop          allow | continue "<reason>": answers the Stop hook in the agent's format, and exits
#   <name>_skills_dir    where the agent reads project skills
#   <name>_settings_file the project file agflow writes the agent's hooks into
#   <name>_install       writes that file (installer only)
#   <name>_global_config, <name>_global_skills_dir, <name>_global_settings_file, <name>_global_hooks_style
#                        where the agent's user config lives, for the skills and hooks installed once
#                        per user (installer/global.sh; templates/global/<name>-hooks.json)

claude_detect() { [[ "${CLAUDECODE:-}" == 1 || "${AI_AGENT:-}" == claude* ]]; }

claude_session_id() { printf '%s\n' "${CLAUDE_CODE_SESSION_ID:-}"; }

# Claude Code: exit 0 lets it stop; exit 2 with the reason on stderr keeps it working.
claude_stop() { # allow | continue reason
    if [[ "$1" == continue ]]; then
        printf '%s\n' "$2" >&2
        exit 2
    fi
    exit 0
}

claude_skills_dir() { echo .claude/skills; }

claude_global_config() { echo "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"; }
claude_global_skills_dir() { echo "$(claude_global_config)/skills"; }
claude_global_settings_file() { echo "$(claude_global_config)/settings.json"; }
claude_global_hooks_style() { echo claude; }

claude_settings_file() { echo .claude/settings.json; }

# .claude/settings.json: agflow's permission rules (and, with AGENT_SETUP=project, its Stop hook),
# merged with the project's own extra settings. A settings file with no agflow entry yet is the
# project's own: it becomes the extra file.
claude_install() {
    local extra
    if [[ -f "$PROJECT/.claude/settings.json" ]] && ! grep -qE 'hooks/on-stop.sh|git push origin' "$PROJECT/.claude/settings.json" \
        && [[ ! -f "$(project_file .agflow/extra-claude-settings.json .agents-flow/extra-claude-settings.json)" ]]; then
        put .agflow/extra-claude-settings.json "$PROJECT/.claude/settings.json"
        note "Your previous .claude/settings.json goes to .agflow/extra-claude-settings.json and is merged into the managed one. Review it: drop anything the old flow put there."
    fi
    render "$AF_SRC/templates/claude-settings.json" "$SYNC_TMP/claude.json"
    if [[ "$AGENT_SETUP" == project ]]; then
        merge_json "$SYNC_TMP/claude.json" "$AF_SRC/templates/claude-hooks.json" "$SYNC_TMP/claude-hooks.json"
        mv "$SYNC_TMP/claude-hooks.json" "$SYNC_TMP/claude.json"
    fi
    extra="$(project_file .agflow/extra-claude-settings.json .agents-flow/extra-claude-settings.json)"
    [[ "$DRY_RUN" == true && ! -f "$extra" && -f "$PROJECT/.claude/settings.json" ]] \
        && ! grep -qE 'hooks/on-stop.sh|git push origin' "$PROJECT/.claude/settings.json" && extra="$PROJECT/.claude/settings.json"
    merge_json "$SYNC_TMP/claude.json" "$extra" "$SYNC_TMP/claude-merged.json"
    put_generated .claude/settings.json "$SYNC_TMP/claude-merged.json"
}
