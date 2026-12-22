#!/usr/bin/env bash
# Installs or updates agflow on a machine in one command:
#
#   curl -fsSL https://raw.githubusercontent.com/zelti/agflow/main/bootstrap.sh | bash
#
# Clones (or fast-forwards) the repository into ${AGFLOW_SRC:-~/.local/share/agflow/src},
# builds the agflow binary, symlinks it at ~/.local/bin/agflow, and installs the kit
# (including user-level skills and hooks for installed agents). Safe to run more than once.
#
# Does not install system packages: checks for git, bun, pnpm, and gh and tells you what is missing.
set -euo pipefail

REPO_URL="${AGFLOW_REPO_URL:-https://github.com/zelti/agflow.git}"
BRANCH="${AGFLOW_BRANCH:-main}"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
SRC="${AGFLOW_SRC:-$DATA_HOME/agflow/src}"
BIN_DIR="${AGFLOW_BIN_DIR:-$HOME/.local/bin}"

say() { printf '%s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() { printf 'agflow bootstrap: %s\n' "$*" >&2; exit 1; }

# 1. Check required and recommended tools without installing anything on the system.
missing_req=()
for cmd in git pnpm; do
    command -v "$cmd" >/dev/null 2>&1 || missing_req+=("$cmd")
done
missing_opt=()
for cmd in bun gh; do
    command -v "$cmd" >/dev/null 2>&1 || missing_opt+=("$cmd")
done

if ((${#missing_req[@]} > 0)); then
    say "Missing required tool(s): ${missing_req[*]}" >&2
    ((${#missing_opt[@]} > 0)) && say "Also missing: ${missing_opt[*]}" >&2
    say "bootstrap.sh does not install system packages. Install them first and re-run." >&2
    exit 1
fi
if ! command -v bun >/dev/null 2>&1; then
    warn "bun is not on PATH; relying on pnpm's devEngines runtime (install bun if the build fails)."
fi
if ! command -v gh >/dev/null 2>&1; then
    warn "gh is not on PATH (optional; needed for GitHub boards and 'agflow kit update' PRs)."
fi

# 2. Clone or update the repository.
if [[ -d "$SRC/.git" ]]; then
    if [[ -n "$(git -C "$SRC" status --porcelain)" ]]; then
        warn "$SRC has uncommitted changes; skipping git pull and building what is there."
    else
        say "Updating $SRC ($BRANCH)..."
        git -C "$SRC" fetch --quiet origin "$BRANCH"
        git -C "$SRC" pull --ff-only --quiet origin "$BRANCH"
    fi
elif [[ -e "$SRC" ]] && [[ -n "$(ls -A "$SRC" 2>/dev/null)" ]]; then
    die "$SRC already exists and is not a git repository (set AGFLOW_SRC to use another folder)."
else
    say "Cloning $REPO_URL into $SRC..."
    mkdir -p "$(dirname "$SRC")"
    git clone --branch "$BRANCH" "$REPO_URL" "$SRC"
fi

# 3. Install dependencies and compile the agflow binary.
say "Building agflow binary..."
(
    cd "$SRC/app"
    if ! pnpm install --frozen-lockfile --offline >/dev/null 2>&1; then
        pnpm install --frozen-lockfile
    fi
    pnpm -s build
)

built_bin="$SRC/app/dist/agflow"
[[ -x "$built_bin" ]] || die "expected compiled binary at $built_bin"

# 4. Symlink into ~/.local/bin/agflow.
mkdir -p "$BIN_DIR"
ln -sfn "$built_bin" "$BIN_DIR/agflow"
say "Linked $BIN_DIR/agflow -> $built_bin"

# 5. Install the machine-wide kit and user-level agent skills/hooks.
say "Installing agflow kit..."
AGFLOW_BIN="$BIN_DIR/agflow" bash "$SRC/install-kit.sh"

# 6. Next steps.
say ""
say "agflow is installed."
if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
    say "  Note: $BIN_DIR is not in your PATH. Add this to your shell profile:"
    say "    export PATH=\"$BIN_DIR:\$PATH\""
    say ""
fi
say "Next steps:"
say "  1. Set the web panel password:"
say "       agflow password"
say "  2. Enable the systemd user service (add --tailscale for HTTPS access from your phone):"
say "       agflow install-service"
say "       # or: agflow install-service --tailscale"
say "  3. Add a project:"
say "       agflow init /path/to/project && agflow project add /path/to/project"
