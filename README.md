# agents-flow

A workflow that lets several AI coding agents (Claude Code and Antigravity, one or more sessions of each) work on the same repository without stepping on each other's files, branches or data, and without publishing anything the user didn't ask for.

What it installs in a project:

- **A ticket board wrapper** (`flow ticket …`): take, release, done, publish… with race-safe ownership per session (`agent:claude-2`).
- **One disposable worktree per ticket** (`.worktrees/t<n>`), each with its own dependencies, build, local site and databases, created when a ticket is taken and removed when it's finished.
- **Branches:** ticket → branch from `develop` → PR against `develop` → the agent merges with green CI. Only when the user asks, one session opens a single `develop` → `main` release PR for every ticket marked `in-develop`.
- **A check on stop** (`flow check <n>`): tests, formatter, build and `bash -n` on what the ticket changed, run by a Stop hook in Claude Code and Antigravity, with a 3-attempt cap so an agent never loops forever.
- **Command blocks**: reading `.env`, `git reset --hard`, `git clean`, `git stash drop/clear`, force pushes and direct pushes to the protected branches (Claude Code permissions; an Antigravity PreToolUse hook).
- **A written plan per ticket**: before coding, the agent comments its plan on the ticket (approach, files, risks, verification). Tickets marked **Sensitive** wait for the user's approval of the plan.
- **Shared rules and skills**: the flow rules in `AGENTS.md`/`CLAUDE.md` (or Laravel Boost guidelines), and the `coordinate`, `plan` and `verify` skills for both agents.

Why each piece exists: [docs/design.md](docs/design.md).

## Three layers

| Layer | Owner | Content |
|---|---|---|
| 1. Flow | this repo (`core/`, `templates/`) | tickets, worktrees, PR to the integration branch, publish on request, hooks, blocks, skills |
| 2. Stack adapter | this repo, one per stack (`adapters/`) | how to install, test, format, build, serve a site, create/drop databases |
| 3. Project | each project | what it is, business rules, hard-won details, language of commits/UI |

Plus a **board adapter** (`boards/`): where tickets live, chosen per project, independent of the stack.

| Stack adapters | Boards |
|---|---|
| `laravel-phpdevforge`, `node` | `github-projects`, `github-issues`, `local` |

## Install

Requirements: bash 4+, git, python3, `flock` (util-linux); `gh` logged in for the GitHub boards; the stack's own tools (e.g. `forge` for `laravel-phpdevforge`).

Platforms: Linux. On Windows use WSL. macOS is not supported yet: it ships bash 3.2 and lacks `flock`, `sha1sum` and GNU `stat` (small fixes, not done in v1).

```bash
git clone git@github.com:zelti/agents-flow.git ~/Proyectos/agents-flow
~/Proyectos/agents-flow/install.sh --dry-run ~/path/to/project   # see what it would write
~/Proyectos/agents-flow/install.sh ~/path/to/project
```

The first run asks for the repository, board, stack adapter, site name and branches, and writes `.agents-flow.conf`. Answers can also come from the environment (`REPO`, `BOARD`, `BOARD_PROJECT`, `ADAPTER`, `SITE_NAME`, `INTEGRATION_BRANCH`, `RELEASE_BRANCH`), and `--yes` takes defaults for the rest. Then review and commit the files, to both the release and the integration branch (worktrees start from the integration branch, and hooks are read from the main folder).

Running it again is safe: an existing conf is reused and unchanged files are not touched.

## Update

```bash
cd ~/Proyectos/agents-flow && git pull
./update.sh --dry-run ~/path/to/project
./update.sh ~/path/to/project
```

`update.sh` rewrites only managed files and removes managed files a new version no longer ships (tracked in `.agents-flow/MANIFEST`).

### What belongs to whom

| Path | Owner |
|---|---|
| `.agents-flow/` (scripts, `adapter.sh`, `board.sh`, `VERSION`, `MANIFEST`) | managed: never edit by hand |
| `.claude/settings.json`, `.agents/hooks.json` | managed, generated from the template **deep-merged** with the project's `.agents-flow/extra-claude-settings.json` / `.agents-flow/extra-agents-hooks.json` (objects merge, lists concatenate, project values win). On first install an existing file is moved into the extra file |
| `.claude/skills/{coordinate,plan,verify}`, `.agents/skills/{coordinate,plan,verify}` | managed (`verify` only when the adapter has a site) |
| `AGENTS.md` | mixed: the block between `<!-- agents-flow:start vX.Y.Z -->` and `<!-- agents-flow:end -->` is managed, the rest is the project's |
| `CLAUDE.md` | written as `@AGENTS.md` only if missing or already that; otherwise the project's (install warns if it doesn't import `AGENTS.md`) |
| `.ai/guidelines/agents-flow.md` | managed, **instead of** the AGENTS.md block when `boost.json` exists. Run `php artisan boost:update` afterwards |
| `.agents-flow.conf`, `.agents-flow/extra-*.json`, `.github/ISSUE_TEMPLATE/task.yml` | the project's (created once) |
| `.gitignore` | the project's; `.worktrees/`, `.agents-flow/cache/` and `.agents-flow/board/` are appended if missing |

## Commands

Run from the main folder (it stays on the release branch and is never edited) or from a worktree.

```
.agents-flow/flow ticket available | mine <s> | show <n> | take <n> <s> <branch> | release <n> <s>
                         done <n> <s> | finish <n> | block <n> "<q>" | unblock <n> | comment <n> "<t>"
                         pending | board | publish | published | new "<title>" "<body>"
.agents-flow/flow wt     create <n> <branch> | delete <n> | list | test <n> [args] | run <n> <cmd…> | url <n>
.agents-flow/flow check  <n> [--force]
```

`take` creates the worktree, `finish` deletes it. Session names match `^(claude|antigravity)(-[a-z0-9]+)?$`.

## Conf keys

`.agents-flow.conf` is a bash file, sourced before and after the adapters (so it can override `af_*` functions).

| Key | Default | Meaning |
|---|---|---|
| `REPO` | — | GitHub `owner/name`: issues for the GitHub boards, PRs for `publish` and `board` |
| `BOARD` | `local` | `github-projects`, `github-issues`, `local` |
| `BOARD_PROJECT` | — | Project number (`github-projects`) |
| `BOARD_OWNER` | owner of `REPO` | Project owner (`github-projects`) |
| `BOARD_STATUS_FIELD`, `BOARD_STATUS_TODO`, `BOARD_STATUS_IN_PROGRESS` | `Status`, `Todo`, `In Progress` | Project field and option names (`github-projects`) |
| `ADAPTER` | `node` | `laravel-phpdevforge`, `node` |
| `SITE_NAME` | folder name | worktree sites are `<SITE_NAME>-t<n>` |
| `INTEGRATION_BRANCH` | `develop` | where ticket PRs go |
| `RELEASE_BRANCH` | `main` | what's published; one release PR on request |
| `REMOTE` | `origin` | remote worktrees branch from |
| `SESSION_REGEX` | `^(claude\|antigravity)(-[a-z0-9]+)?$` | valid session names |
| `LABEL_AGENT_PREFIX`, `LABEL_BLOCKED`, `LABEL_READY`, `LABEL_IN_PROGRESS` | `agent:`, `blocked`, `in-develop`, `in-progress` | board vocabulary |
| `TAKE_RECHECK_SECONDS` | `2` | wait before the take double-check (GitHub boards) |
| `PG_CONTAINER`, `FORGE_DOMAIN`, `LARAVEL_TEST_CMD` | `postgres18dev`, `phpforge.dev`, `php artisan test --compact` | `laravel-phpdevforge` |
| `NODE_BASE_PORT`, `NODE_PM`, `NODE_TEST_SCRIPT`, `NODE_BUILD_SCRIPT` | `3000`, from lockfile, `test`, `build` | `node` |

## Adapters and boards

- Stack adapter contract (`af_setup`, `af_teardown`, `af_run`, `af_test`, `af_check_plan`, optional `af_format_check`, `af_build`, `af_site_url`…): [docs/adapters.md](docs/adapters.md).
- Board adapter contract (`bd_available`, `bd_take`, `bd_done`, `bd_summary`…) and how Linear, Jira or GitLab would plug in: [docs/boards.md](docs/boards.md).

## Hooks

| Agent | File | Hook |
|---|---|---|
| Claude Code | `.claude/settings.json` | `Stop`: `bash "$CLAUDE_PROJECT_DIR/.agents-flow/hooks/on-stop.sh" claude` (timeout 900); exit 2 + stderr to keep working |
| Antigravity | `.agents/hooks.json` | `Stop`: `bash "$(git rev-parse --show-toplevel)/.agents-flow/hooks/on-stop.sh" antigravity` (timeout 900); `{"decision":"continue"\|"stop"}` |
| Antigravity | `.agents/hooks.json` | `PreToolUse`, matcher `run_command`: `command-guard.sh` answers `{"decision":"deny"\|"allow"}` |

Antigravity runs hooks with cwd = `.agents/`, hence the absolute paths: a relative path fails with exit 127 and the hook silently fails open. The stop hook finds the ticket from the cwd (`/.worktrees/t<n>`) or, failing that, the last `.worktrees/t<n>` in the last 2 MB of the transcript.

## Tests

```bash
bash tests/command-guard.sh   # 23 commands denied, 9 allowed, bad input fails open
bash tests/e2e-local.sh       # node + local board in a throwaway repo: take, failing check, hooks, fix, finish
```
