# shellcheck shell=bash
# Antigravity. An agent adapter: see agents/claude.sh for the contract.

antigravity_detect() { [[ "${AI_AGENT:-}" == *antigravity* ]] || env | grep -q '^ANTIGRAVITY'; }

antigravity_session_id() { printf '%s\n' "${ANTIGRAVITY_ROOT_CONVERSATION_ID:-${ANTIGRAVITY_CONVERSATION_ID:-}}"; }

# Antigravity: always exit 0; stdout {"decision":"stop"} or {"decision":"continue","reason":…}.
antigravity_stop() { # allow | continue reason
    if [[ "$1" == continue ]]; then
        python3 -c 'import json, sys; print(json.dumps({"decision": "continue", "reason": sys.argv[1]}))' "$2"
        exit 0
    fi
    printf '{"decision":"stop"}\n'
    exit 0
}

antigravity_skills_dir() { echo .agents/skills; }

antigravity_global_config() { echo "${AGFLOW_GEMINI_CONFIG:-$HOME/.gemini/config}"; }
antigravity_global_skills_dir() { echo "$(antigravity_global_config)/skills"; }
antigravity_global_settings_file() { echo "$(antigravity_global_config)/hooks.json"; }
antigravity_global_hooks_style() { echo keys; }

antigravity_settings_file() { echo .agents/hooks.json; }

# .agents/hooks.json: with AGENT_SETUP=project, the Stop hook and the command guard, merged with
# the project's own extra hooks. With the global setup (default) agflow's hooks live in the user's
# config, so the file holds only the project's extra hooks, or goes away if it has none.
antigravity_install() {
    local extra
    if [[ -f "$PROJECT/.agents/hooks.json" ]] && ! grep -q 'hooks/on-stop.sh' "$PROJECT/.agents/hooks.json" \
        && [[ ! -f "$(project_file .agflow/extra-agents-hooks.json .agents-flow/extra-agents-hooks.json)" ]]; then
        put .agflow/extra-agents-hooks.json "$PROJECT/.agents/hooks.json"
        note "Your previous .agents/hooks.json goes to .agflow/extra-agents-hooks.json and is merged into the managed one. Review it: drop anything the old flow put there."
    fi
    extra="$(project_file .agflow/extra-agents-hooks.json .agents-flow/extra-agents-hooks.json)"
    if [[ "$AGENT_SETUP" != project ]]; then
        if [[ -f "$extra" ]]; then
            put_generated .agents/hooks.json "$extra"
        elif [[ -f "$PROJECT/.agents/hooks.json" ]] && grep -q 'hooks/on-stop.sh' "$PROJECT/.agents/hooks.json"; then
            remove .agents/hooks.json
        fi
        return 0
    fi
    render "$AF_SRC/templates/agents-hooks.json" "$SYNC_TMP/agents.json"
    [[ "$DRY_RUN" == true && ! -f "$extra" && -f "$PROJECT/.agents/hooks.json" ]] \
        && ! grep -q 'hooks/on-stop.sh' "$PROJECT/.agents/hooks.json" && extra="$PROJECT/.agents/hooks.json"
    merge_json "$SYNC_TMP/agents.json" "$extra" "$SYNC_TMP/agents-merged.json"
    put_generated .agents/hooks.json "$SYNC_TMP/agents-merged.json"
}
