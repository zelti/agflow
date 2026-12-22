# Writing an agent adapter

An agent adapter tells the kit what it does differently for **one AI agent** (Claude Code, Antigravity, and later others such as Codex or Grok): how to tell it is running, how to answer its Stop hook, where it reads skills and which file holds its hooks. Since kit 2.7 an agent is data in the agflow binary: its entry in `app/src/shared/agents.ts` (`AGENTS`, with a `kit` part for the installer) and how its environment shows it in `app/src/kit/session.ts`.

Shipped adapters:

| Adapter | Agent | Hooks file | Skills |
|---|---|---|---|
| `claude` | Claude Code | `.claude/settings.json` | `.claude/skills/` |
| `antigravity` | Antigravity | `.agents/hooks.json` | `.agents/skills/` |

A project picks its agents in `.agflow.json` (default: both):

```json
"agents": ["claude", "antigravity"]
```

Leaving an agent out removes agflow's hooks file for it on the next update (the project's own extra settings stay in `.agflow/extra-*.json`) and stops installing its skills.

## Contract

| Where | What |
|---|---|
| `shared/agents.ts` → `kit` | where the agent reads skills and which project file holds its hooks, where its user config lives (`globalConfigEnv`, `globalSkillsSubdir`, `globalSettingsFilename`), and the hooks style: `claude` = entries under `hooks`, `keys` = named top-level entries, template `templates/global/<name>-hooks.json` |
| `shared/agents.ts` → `formatStopReply` | answers the Stop hook in the agent's format: let it stop, or keep it working with the reason |
| `shared/agents.ts` → `formatGuardReply` | answers the command guard |
| `kit/session.ts` → `AGENT_ENV` | how to tell the process runs inside the agent, and its conversation id; ticket sessions are named `<name>-<4 chars of the id>-t<n>` |

The command guard's rules live in the binary too (`agflow hook guard <agent>`).

## Adding an agent

1. An entry in `src/shared/agents.ts` (name, pools, models, kit paths, guard and stop answers), its environment in `src/kit/session.ts`, and its hooks template in `templates/global/`.
2. A driver in `src/daemon/agents/` (how to start it over ACP and pick its model).
3. `AGENTS="… <name>"` in the projects that use it, then `agflow kit update`.
