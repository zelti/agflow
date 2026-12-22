# shellcheck shell=bash
# Finds the agflow binary for the kit's scripts that forward to it (kit 2.4+: the TypeScript
# commands). Order: $AGFLOW_BIN, ~/.local/bin/agflow, agflow on the PATH. Prints the path, or
# nothing when it is missing (the caller says what to do).
agflow_bin() {
    if [[ -n "${AGFLOW_BIN:-}" ]]; then
        [[ -x "$AGFLOW_BIN" ]] && echo "$AGFLOW_BIN"
        return 0
    fi
    if [[ -x "${HOME:-}/.local/bin/agflow" ]]; then
        echo "$HOME/.local/bin/agflow"
        return 0
    fi
    command -v agflow 2>/dev/null || true
}
