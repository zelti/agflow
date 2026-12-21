# Installation

**English** · [Español](../es/installation.md) · [Back to README](../../README.md)

## Step by step

### 1. Get agflow once

```bash
git clone https://github.com/zelti/agflow.git ~/agflow
```

This folder is the **source**. You don't work inside it: you install from it into your projects.

### 2. See what it would do, without touching anything

```bash
~/agflow/install.sh --dry-run ~/path/to/project
```

It lists every file it would create or change, with the differences. Review before anything is written.

### 3. Install

```bash
~/agflow/install.sh ~/path/to/project
```

The first time it asks a few questions, most with a guessed answer:

| Question | Example | How it guesses |
|---|---|---|
| GitHub repository | `acme/shop` | reads git's `origin` |
| Ticket board | `github-projects` | GitHub Projects if there's a GitHub repo, `local` otherwise |
| Project number | `4` | you give it (`gh project list --owner acme`) |
| Stack adapter | `laravel-phpdevforge` | `artisan` present → Laravel, otherwise Node |
| Site name | `shop` | the main folder's name |
| Branches | `develop` / `main` | defaults |

The answers are saved in **`.agflow.conf`**. From then on that file belongs to the project: the installer never touches it again. To change an answer, edit it by hand.

The answers can also come from environment variables (`REPO`, `BOARD`, `BOARD_PROJECT`, `ADAPTER`, `SITE_NAME`, `INTEGRATION_BRANCH`, `RELEASE_BRANCH`). With `--yes`, it takes the default for everything else and asks nothing.

### 4. What it writes into the project

```
project/
├── .agflow.conf          ← your answers (the project's)
├── .agflow/              ← copy of the scripts (never edited by hand)
│   ├── flow, ticket.sh, worktree.sh, check.sh, lib.sh
│   ├── hooks/on-stop.sh, hooks/command-guard.sh
│   ├── adapter.sh             ← the chosen stack adapter
│   └── board.sh               ← the chosen board
├── .claude/settings.json      ← blocks + stop hook for Claude Code
├── .agents/hooks.json         ← the same for Antigravity
├── .claude/skills/ and .agents/skills/   ← coordinate, plan, verify
├── AGENTS.md / CLAUDE.md      ← the flow rules for the agents
├── .gitignore                 ← adds .worktrees/ and temporary folders
└── .dockerignore / .gitattributes   ← only if the project has them: keep the agents' files out of what ships
```

Things worth knowing:

- **`AGENTS.md`:** the installer only writes inside a block marked `<!-- agflow:start -->` … `<!-- agflow:end -->`. Whatever you wrote outside it stays.
- **`CLAUDE.md`** becomes the single line `@AGENTS.md` (Claude Code imports it) only if it doesn't exist or already is that line.
- **Laravel Boost projects** (`boost.json`): it doesn't touch `AGENTS.md`/`CLAUDE.md`. It writes `.ai/guidelines/agflow.md` and tells you to run `php artisan boost:update`, because Boost generates those files.
- **If you already had your own `.claude/settings.json`**, nothing is lost: it's kept in `.agflow/extra-claude-settings.json` and merged into the managed one. Same for `.agents/hooks.json`.
- **Production:** none of these files are needed to run the app. If the project has a `.dockerignore`, the installer adds a block (`# agflow:start` … `# agflow:end`) that leaves them out of the Docker image; if it has a `.gitattributes`, the same list goes there with `export-ignore`, for deploys made with `git archive`. Your own lines outside the block stay. A deploy that does `git pull` on the server can't skip committed files; they are outside `public/`, so the web never serves them.
- **Issue template:** with a GitHub board it adds `.github/ISSUE_TEMPLATE/task.yml`, unless the project already has templates of its own.

### Installing on a ticket's branch

You can give `install.sh` or `update.sh` a worktree instead of the main folder, for example to install or update agflow through a ticket and merge it like any other change. The defaults (site name) come from the main folder; commit the files on the worktree's branch.

### 5. Commit to `develop`

On `develop`, for a concrete reason:

- **hooks are read from the main folder**, which stays on `develop`;
- **ticket rooms (worktrees) start from `develop`**, so they need the scripts too.

`main` gets it with the next publish; agflow doesn't need it there sooner.

### 6. Update later

```bash
cd ~/agflow && git pull
./update.sh --dry-run ~/path/to/project
./update.sh ~/path/to/project
```

It rewrites only agflow's files, and keeps a list (`.agflow/MANIFEST`) so it can remove files a new version no longer uses. Run it twice in a row and the second run changes nothing.

**From 1.x to 2.0.** Version 2.0 renamed the kit inside projects: `.agents-flow/` → `.agflow/`, `.agents-flow.conf` → `.agflow.conf`, and the `flow` script → `crew` (`.agflow/crew ticket take 12`). `update.sh` migrates the project on its own and in a safe order: it moves your conf, your `extra-*.json` files and the local board first, then writes the new files, then leaves small forwarding copies of `flow` and the two hooks in `.agents-flow/`, and only then removes the old files. The forwarding copies are there for sessions and worktrees opened before the update; they stay for the whole 2.0.x series and go away in 2.1. The hooks also look for the 1.x scripts when the main folder has not received 2.0 yet, so you can update through a ticket on `develop` before publishing it to `main`.

### Why copy the scripts instead of calling them from `~/agflow`?

- **The project is self-contained:** any agent, another computer or a fresh clone has everything without installing anything else.
- **Pinned version:** each project uses the version you installed. An agflow update can't break all your projects at once; you choose when to run `update.sh` in each.

## What it needs, and why

### Always

| Tool | What for | Why this one |
|---|---|---|
| **bash 4+** | all the scripts | it's on every Linux and agents run it with nothing to install |
| **git** | branches and, above all, **worktrees** | worktrees give several working copies, each on its branch, sharing one history: the basis of "one room per ticket" |
| **python3** | reading and writing JSON, filling templates, the command guard, the local board | bash is bad at JSON and at splitting command lines correctly; python ships with almost every Linux and needs no extra libraries |
| **flock** | only for the `local` board | if two agents take the same ticket in the same second, it makes one wait so only one wins |

### Depending on the board

| Board | Needs | Why |
|---|---|---|
| `github-projects` / `github-issues` | **`gh`** (GitHub CLI), logged in | creates and edits issues and labels, moves Project cards, opens PRs |
| `local` | nothing extra | it's a JSON file on your machine |

`gh` is also used for pull requests (`publish` and the board summary): in v1 the code always lives on GitHub.

### Depending on the stack adapter

| Adapter | Needs | Why |
|---|---|---|
| `laravel-phpdevforge` | **PHP DevForge (`forge`)** and **Docker** with Postgres | PHP, Composer and pnpm live inside DevForge's containers, not on your machine (`forge run`); `forge link` creates each ticket's site; the database is copied with `pg_dump \| psql` inside the Postgres container |
| `node` | **node** + **pnpm, npm or yarn** | installs, tests and builds; each ticket gets its own port (3000 + ticket number) |

### The agents

| Agent | What it uses |
|---|---|
| **Claude Code** | `.claude/settings.json`: blocks and the stop hook |
| **Antigravity** | `.agents/hooks.json`: the stop hook and the command guard (Antigravity has no repo-level blocks, so it's done with a hook) |

### Operating system

Built and tested on **Linux**. On Windows, use **WSL**. macOS isn't supported yet: it ships bash 3.2 and lacks `flock`, `sha1sum` and GNU `stat`. Those are small fixes, not done yet. See the [FAQ](faq.md).
