# Writing an agent adapter

An agent adapter tells the kit what it does differently for **one AI agent** (Claude Code, Antigravity, and later others such as Codex or Grok): how to tell it is running, how to answer its Stop hook, where it reads skills and which file holds its hooks. It is a bash file in `agents/<name>.sh`; `install-kit.sh` installs it with the rest of the kit, the kit's `lib.sh` sources the ones the project's `AGENTS` names, and the installer (`sync.sh`) uses them to write each agent's files.

Shipped adapters:

| Adapter | Agent | Hooks file | Skills |
|---|---|---|---|
| `claude` | Claude Code | `.claude/settings.json` | `.claude/skills/` |
| `antigravity` | Antigravity | `.agents/hooks.json` | `.agents/skills/` |

A project picks its agents in `.agflow.conf` (default: both):

```bash
AGENTS="claude antigravity"
```

Leaving an agent out removes agflow's hooks file for it on the next update (the project's own extra settings stay in `.agflow/extra-*.json`) and stops installing its skills.

## Contract

Every function is prefixed with the agent's name (`claude_detect`, `antigravity_stop`…). `core/lib.sh` checks all of them (`AF_AGENT_API`) right after sourcing the file and stops with a clear error if any is missing.

| Function | Does |
|---|---|
| `<name>_detect` | succeeds when the current process runs inside this agent (environment variables) |
| `<name>_session_id` | prints the agent's conversation id, or nothing; the kit names ticket sessions `<name>-<4 chars of the id>-t<n>` |
| `<name>_stop allow\|continue "<reason>"` | answers the Stop hook in the agent's format and **exits**: let it stop, or keep it working with the reason |
| `<name>_skills_dir` | prints the folder where the agent reads project skills |
| `<name>_settings_file` | prints the project file agflow writes the agent's hooks into |
| `<name>_install` | writes that file (installer only: it may use `render`, `merge_json`, `put`, `put_generated`, `note` and `project_file`); with `AGENT_SETUP=global` it writes only what must stay in the project |
| `<name>_global_config`, `<name>_global_skills_dir`, `<name>_global_settings_file`, `<name>_global_hooks_style` | optional: where the agent's user config is, for the skills and hooks installed once per user (`installer/global.sh`, template `templates/global/<name>-hooks.json`; style `claude` = entries under `hooks`, `keys` = named top-level entries) |

The command guard is not in the adapter: its rules live in the `agflow` binary (`agflow hook guard <agent>`), and each agent's answer format there is in the app's `src/shared/agents.ts`.

## Adding an agent

1. `agents/<name>.sh` with the six functions, and its hooks template in `templates/`.
2. In the app: an entry in `src/shared/agents.ts` (name, pools, models, guard answer format) and a driver in `src/daemon/agents/` (how to start it over ACP and pick its model).
3. `AGENTS="… <name>"` in the projects that use it, then `agflow kit update`.
