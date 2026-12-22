#!/usr/bin/env bash
# Installs this checkout's kit for every project on this machine.
#
#   ./install-kit.sh                  installs the kit, and agflow's skills and hooks for this user
#   ./install-kit.sh --no-global      only the kit (projects with AGENT_SETUP=project need no more)
#   ./install-kit.sh --remove-global  takes agflow's skills and hooks out of this user's config
#
# Copies the scripts (crew, lib.sh, ticket.sh, worktree.sh, check.sh, hooks/, adapters/, boards/, agents/)
# to ${AGFLOW_KIT_HOME:-${XDG_DATA_HOME:-~/.local/share}/agflow/kit}/<version>/ and points
# current at it. Projects (.agflow/crew, .claude/settings.json, .agents/hooks.json) use current,
# so a fix reaches every project without a pull request in each. To go back, point current at an
# older version: ln -sfn 2.1.0 ~/.local/share/agflow/kit/current
#
# Since 2.3 it also installs agflow's skills (agflow-coordinate, agflow-plan, agflow-verify) and its
# hooks (Stop, and Antigravity's command guard) in Claude Code's and Antigravity's user config, with
# installer/global.sh: only agflow's entries, with a backup of any settings file it changes. The
# hooks do nothing in repositories without .agflow.conf.
#
# Running it again changes nothing when the version is already installed with the same files.
# install.sh and update.sh run it for you. Prints the installed folder on its last line.
set -euo pipefail

src="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
global=install
case "${1:-}" in
    "") ;;
    --no-global) global=skip ;;
    --remove-global) exec bash "$src/installer/global.sh" remove ;;
    *) echo "usage: install-kit.sh [--no-global | --remove-global]" >&2; exit 1 ;;
esac
version="$(cat "$src/VERSION")"
home="${AGFLOW_KIT_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/agflow/kit}"
dest="$home/$version"
mkdir -p "$home"

tmp="$(mktemp -d "$home/.install-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/hooks" "$tmp/adapters" "$tmp/boards" "$tmp/agents" "$tmp/skills"
cp "$src/VERSION" "$tmp/VERSION"
for f in crew lib.sh ticket.sh worktree.sh check.sh; do cp "$src/core/$f" "$tmp/$f"; done
cp "$src"/core/hooks/*.sh "$tmp/hooks/"
cp "$src"/adapters/*.sh "$tmp/adapters/"
cp "$src"/boards/*.sh "$tmp/boards/"
cp "$src"/agents/*.sh "$tmp/agents/"
cp -R "$src"/templates/skills/agflow-* "$tmp/skills/"
chmod 755 "$tmp" "$tmp"/{crew,lib.sh,ticket.sh,worktree.sh,check.sh} "$tmp"/hooks/*.sh
chmod 755 "$tmp/hooks" "$tmp/adapters" "$tmp/boards" "$tmp/agents" "$tmp/skills" "$tmp"/skills/*
chmod 644 "$tmp"/skills/*/*
chmod 644 "$tmp"/adapters/*.sh "$tmp"/boards/*.sh "$tmp"/agents/*.sh "$tmp/VERSION"

if [[ -d "$dest" ]] && diff -rq "$tmp" "$dest" >/dev/null 2>&1; then
    : # already installed, same files
else
    # Replace in two renames, so no hook ever sees a half-copied folder.
    [[ -d "$dest" ]] && mv "$dest" "$tmp.old"
    mv "$tmp" "$dest"
    rm -rf "$tmp.old"
    echo "Installed agflow kit $version."
fi
if [[ "$(readlink "$home/current" 2>/dev/null)" != "$version" ]]; then
    ln -sfn "$version" "$home/.current-new"
    mv -T "$home/.current-new" "$home/current"
    echo "Kit current → $version."
fi
if [[ "$global" == install ]]; then
    bash "$src/installer/global.sh" install "$dest" | sed 's/^/global: /'
fi
echo "$dest"
