# Reference

Technical reference for people (and agents) who maintain or extend agflow. For explanations, start with the [guide](en/how-it-works.md) ([español](es/how-it-works.md)).

## Command summary

```
.agflow/crew ticket whoami [<n>] | available | mine <s> | show <n> | take <n> [<s>] <branch>
                         release <n> [<s>] | done <n> [<s>] | finish <n> | block <n> "<q>" | unblock <n>
                         comment <n> "<t>" | pending | board | publish | published | new "<title>" "<body>"
.agflow/crew wt     create <n> <branch> | delete <n> | list | test <n> [args] | run <n> <cmd…> | url <n>
.agflow/crew check  <n> [--force]
.agflow/crew version
```

Explained one by one in [commands](en/commands.md).

## Session names

A session name marks the tickets of one agent conversation. It is the name the user gives (e.g. the terminal tab's), normalized to lowercase with spaces as `-`, or, when omitted, `<agent>-<first 4 chars of the session id>-t<n>`:

| Part | Source |
|---|---|
| agent | `AF_AGENT`, else `claude` if `CLAUDECODE=1` or `AI_AGENT=claude*`, else `antigravity` if `AI_AGENT` mentions it or an `ANTIGRAVITY*` variable exists, else the first word of `AI_AGENT` |
| session id | `AF_SESSION_ID`, else `CLAUDE_CODE_SESSION_ID`, else `ANTIGRAVITY_ROOT_CONVERSATION_ID`, else `ANTIGRAVITY_CONVERSATION_ID` (Antigravity sets these, with `ANTIGRAVITY_AGENT=1`, for every command it runs; the root id keeps subagents under the same name) |

If neither is known, commands that need a session ask for it explicitly.

## What belongs to whom

| Path | Owner |
|---|---|
| `.agflow/crew`, `.agflow/MANIFEST` | managed: `crew` forwards to the kit installed on the machine (`${XDG_DATA_HOME:-~/.local/share}/agflow/kit/current`, by `install-kit.sh`) and states the oldest kit it needs (`AGFLOW_KIT_MIN`) |
| `.agflow/hooks/{on-stop,command-guard}.sh` | managed, 2.1.x only: forwarders to the installed kit for worktrees opened before 2.1 |
| `.claude/settings.json`, `.agents/hooks.json` | managed, generated from the template **deep-merged** with the project's `.agflow/extra-claude-settings.json` / `.agflow/extra-agents-hooks.json` (objects merge, lists concatenate, project values win). On first install an existing file is moved into the extra file |
| `.claude/skills/agflow-{coordinate,plan,verify}`, `.agents/skills/agflow-…`, `.agents/hooks.json`, the Stop hook in `.claude/settings.json` | only with `AGENT_SETUP=project` (managed; `agflow-verify` only when the adapter has a site). By default (`global`) the skills and hooks live in your user config instead, installed by `install-kit.sh`, and `.claude/settings.json` holds only agflow's permission rules |
| `AGENTS.md` | mixed: the block between `<!-- agflow:start -->` and `<!-- agflow:end -->` is managed, the rest is the project's |
| `CLAUDE.md` | written as `@AGENTS.md` only if missing or already that; otherwise the project's (install warns if it doesn't import `AGENTS.md`) |
| `.ai/guidelines/agflow.md` | managed, **instead of** the AGENTS.md block when `boost.json` exists. The `=== .ai/agflow rules ===` section of the files Boost generated is updated with it; `php artisan boost:update` is needed only when a file does not have that section yet |
| `.agflow.json` (before 2.8 `.agflow.conf`), `.agflow/extra-*.json` | the project's (created once) |
| `.github/ISSUE_TEMPLATE/task.yml` | the project's: created once with a GitHub board, and only if the project has no issue templates of its own |
| `.dockerignore`, `.gitattributes` | mixed, only when the project has the file: the block between `# agflow:start` and `# agflow:end` is managed (the agents' files, so they stay out of the Docker image and of `git archive`), the rest is the project's |
| `.gitignore` | the project's; `.worktrees/`, `.agflow/cache/` and `.agflow/board/` are appended if missing |

## Conf keys

`.agflow.json` (since 2.8; `update.sh` converts an older bash-style `.agflow.conf`, which is still read, with the same values). Keys are camelCase; the kit's KEY names below are what an old `.agflow.conf` used, and what error messages may name.

```json
{
  "repo": "owner/name",
  "board": "github-projects",
  "boardProject": 4,
  "stackAdapter": "laravel-phpdevforge",
  "siteName": "shop",
  "integrationBranch": "develop",
  "releaseBranch": "main",
  "agents": ["claude", "antigravity"],
  "labels": { "agentPrefix": "agent:", "blocked": "blocked", "ready": "in-develop", "inProgress": "in-progress" },
  "commands": { "test": "php artisan test --parallel" }
}
```

| JSON key | Old KEY | Default | Meaning |
|---|---|---|---|
| `repo` | `REPO` | — | GitHub `owner/name`: issues for the GitHub boards, PRs for `publish` and `board` |
| `board` | `BOARD` | `local` | `github-projects`, `github-issues`, `local` |
| `boardProject` | `BOARD_PROJECT` | — | Project number (`github-projects`) |
| `boardOwner` | `BOARD_OWNER` | owner of `repo` | Project owner (`github-projects`) |
| `boardStatusField`, `boardStatusTodo`, `boardStatusInProgress` | `BOARD_STATUS_*` | `Status`, `Todo`, `In Progress` | Project field and option names (`github-projects`) |
| `stackAdapter` (`adapter` before 2.14, still read) | `STACK_ADAPTER` | `node` (`laravel-phpdevforge` with `artisan`, `go-phpdevforge` with `go.mod`) | `laravel-phpdevforge`, `node`, `go-phpdevforge` |
| `agents` | `AGENTS` | `["claude", "antigravity"]` | the agents the project uses (see [agents.md](agents.md)) |
| `agentSetup` | `AGENT_SETUP` | `global` | `global`: agflow's skills and hooks come from your user config (`install-kit.sh` puts them in `~/.claude/` and `~/.gemini/config/`), so kit updates need no pull request in the project, and someone who clones the repository without agflow is not affected. `project`: they are written into the project, so they run wherever it is cloned (who works on it then needs agflow installed) |
| `siteName` | `SITE_NAME` | folder name | worktree sites are `<siteName>-t<n>` |
| `integrationBranch` | `INTEGRATION_BRANCH` | `develop` | where ticket PRs go |
| `releaseBranch` | `RELEASE_BRANCH` | `main` | what's published; one release PR on request |
| `remote` | `REMOTE` | `origin` | remote worktrees branch from |
| `sessionRegex` | `SESSION_REGEX` | `^[a-z0-9][a-z0-9._-]{0,47}$` | valid session names |
| `labels.agentPrefix`, `.blocked`, `.ready`, `.inProgress` | `LABEL_*` | `agent:`, `blocked`, `in-develop`, `in-progress` | board vocabulary |
| `takeRecheckSeconds` | `TAKE_RECHECK_SECONDS` | `2` | wait before the take double-check (GitHub boards) |
| `commands.install`, `.build`, `.test`, `.formatCheck`, `.formatFix` | `*_CMD` | per stack | each step's command line; empty skips the step (see [adapters.md](adapters.md)) |
| `pgContainer`, `forgeDomain` | `PG_CONTAINER`, `FORGE_DOMAIN` | `postgres18dev`, `phpforge.dev` | `laravel-phpdevforge` (`forgeDomain` also `go-phpdevforge`) |
| `tunnelHost` | `TUNNEL_HOST` | — | `laravel-phpdevforge`: public address of a worktree's site, `<n>` is the ticket, e.g. `shop-t<n>.example.com`. Turns on `crew wt publish` and the panel's "Publish for the phone" (PHP DevForge 0.5.3+, behind the password of `forge tunnel auth set --basic`) |
| `nodeBasePort`, `nodePm`, `nodeTestScript`, `nodeBuildScript` | `NODE_*` | `3000`, from lockfile, `test`, `build` | `node` |
| `goBasePort` | `GO_BASE_PORT` | `8100` | `go-phpdevforge`: worktree `<n>` gets `PORT=8100+n` |
| `developSite` | `DEVELOP_SITE` | `true` | `go-phpdevforge`: `crew sync` keeps the main folder's code running as the forge app `<siteName>` on `goBasePort`+0 (`https://<siteName>.phpforge.dev`); `false` for a project that is not a server |
| `goMain` | `GO_MAIN` | forge's: `.`, or the only `./cmd/*` | `go-phpdevforge`: the main package each worktree's forge app runs, e.g. `./cmd/app` |

## Contracts

- Stack adapters (the `Stack` interface, and the step commands a project can replace: `INSTALL_CMD`, `BUILD_CMD`, `TEST_CMD`, `FORMAT_CHECK_CMD`, `FORMAT_FIX_CMD`): [adapters.md](adapters.md).
- Repository adapter (where the code and its PRs live): `app/src/kit/host.ts`, the only file that calls `gh` for pull requests. `openPr`, `findPr`, `prBase`, `prState`, `commentPr`, `mergePr`, `autoMergePr` and the list of open PRs; a PR is known by its URL and its CI is `none`, `pending`, `pass` or `fail`. Today GitHub is the only one, so there is no key to pick it: the second host brings its own file with the same functions, and the key.
- Board adapters (the `Board` interface: `available`, `take`, `done`, `summary`…), and how Linear, Jira or GitLab would plug in: [boards.md](boards.md).

## Hooks

A plain-language guide: [hooks](en/hooks.md) ([español](es/hooks.md)).

| Agent | File | Hook |
|---|---|---|
| Claude Code | `.claude/settings.json` | `Stop`: `${XDG_DATA_HOME:-~/.local/share}/agflow/kit/current/hooks/on-stop.sh claude`, run from `$CLAUDE_PROJECT_DIR` (timeout 900); exit 2 + stderr to keep working; nothing when the kit is missing |
| Antigravity | `.agents/hooks.json` | `Stop`: `${XDG_DATA_HOME:-~/.local/share}/agflow/kit/current/hooks/on-stop.sh antigravity` (timeout 900); `{"decision":"continue"\|"stop"}`; `stop` when the kit is missing |
| Antigravity | `.agents/hooks.json` | `PreToolUse`, matcher `write_file\|edit_file\|write_to_file\|replace_file_content\|multi_replace_file_content`: the same `command-guard.sh` answers `force_ask` for agflow's own files (`toolCall.args.Path`, or `TargetFile` in the older IDE tools), `allow` otherwise |
| Antigravity | `.agents/hooks.json` | `PreToolUse`, matcher `run_command`: `${XDG_DATA_HOME:-~/.local/share}/agflow/kit/current/hooks/command-guard.sh` answers `{"decision":"deny"\|"allow"}`; fails closed. With `AGFLOW_READ_ONLY=1` (agflow free chat and planner sessions) it denies all file writes and every command that is not read-only |

The hook scripts live in the kit installed on the machine (since 2.1), outside every repository: an agent started inside a worktree loads that worktree's settings and hooks (Antigravity checked with agy 1.6.1), but has no copy of the scripts to edit. The commands use `$HOME` (Antigravity expands it in hook commands, checked with agy under the agflow service) and find the project from their working folder through `--git-common-dir` (Antigravity runs hooks with cwd = `.agents/`). When the kit is missing, the guard's command prints a `deny` itself, written as `if [ -f … ]; then exec bash …; else printf deny; fi`: with `&& … ||` a guard that printed and exited non-zero would add a second JSON object, and Antigravity fails open on malformed output. Since 2.2 the guard's rules live in the `agflow` binary (`agflow hook guard antigravity`, TypeScript, about 25 ms instead of 65 ms with bash and python3); `hooks/command-guard.sh` only forwards to it (`$AGFLOW_BIN`, then `~/.local/bin/agflow`, then `agflow` on the PATH). It fails closed (deny on unreadable input, internal errors, a missing binary or one too old for `hook guard`) because Antigravity lets a command through on any hook failure. The stop hook finds the ticket from the cwd (`/.worktrees/t<n>`) or, failing that, the last `.worktrees/t<n>` in the last 2 MB of the transcript.

## Tests

```bash
bash tests/command-guard.sh   # 23 commands denied, 9 allowed, 7 unreadable inputs (fails closed), 7 file edits, 15 read-only session cases
bash tests/e2e-local.sh       # node + local board in a throwaway repo: take, failing check, hooks, fix, finish
```
