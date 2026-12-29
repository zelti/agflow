# Installation

**English** · [Español](../es/installation.md) · [Back to README](../../README.md)

## Step by step

### 1. Get agflow once

```bash
git clone https://github.com/zelti/agflow.git ~/agflow
```

This folder is the **source**. You don't work inside it: you install from it into your projects, and the first install also puts the kit's scripts on this machine (step 4).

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

The answers are saved in **`.agflow.json`**. From then on that file belongs to the project: the installer never touches it again (one exception: the 2.8 update converts an older `.agflow.conf` into this JSON, with the same values). To change an answer, edit it by hand.

The answers can also come from environment variables (`REPO`, `BOARD`, `BOARD_PROJECT`, `STACK_ADAPTER`, `SITE_NAME`, `INTEGRATION_BRANCH`, `RELEASE_BRANCH`). With `--yes`, it takes the default for everything else and asks nothing.

### 4. What it writes into the project

```
project/
├── .agflow.json          ← your answers (the project's)
├── .agflow/
│   ├── crew                   ← entry point: forwards to the kit installed on this machine
│   └── MANIFEST               ← the files agflow manages here
├── .claude/settings.json      ← blocks + stop hook for Claude Code
├── .agents/hooks.json         ← the same for Antigravity
├── .claude/skills/ and .agents/skills/   ← coordinate, plan, verify
├── AGENTS.md / CLAUDE.md      ← the flow rules for the agents
├── .gitignore                 ← adds .worktrees/ and temporary folders
└── .dockerignore / .gitattributes   ← only if the project has them: keep the agents' files out of what ships
```

The scripts themselves (`crew`, the ticket and worktree commands, the hooks, the stack and board adapters) are **not** copied into the project. `install.sh` runs `install-kit.sh`, which installs them once per machine in `~/.local/share/agflow/kit/<version>/` and points `current` at it. Every project uses `current`, so a fix to the scripts reaches all your projects when you update agflow, with no pull request in each.

Since 2.3 the same goes for agflow's skills (`agflow-coordinate`, `agflow-plan`, `agflow-verify`) and hooks (the Stop check, and Antigravity's command guard): `install-kit.sh` installs them in your user config for Claude Code (`~/.claude/`) and Antigravity (`~/.gemini/config/`). It only adds agflow's own entries and saves a copy of any settings file it changes (`<file>.agflow-backup-<date>`). The hooks do nothing in repositories without `.agflow.conf`. `./install-kit.sh --remove-global` takes them out again. To keep them inside a project instead (so they run wherever it's cloned), set `AGENT_SETUP=project` in its `.agflow.conf`.

Things worth knowing:

- **`AGENTS.md`:** the installer only writes inside a block marked `<!-- agflow:start -->` … `<!-- agflow:end -->`. Whatever you wrote outside it stays.
- **`CLAUDE.md`** becomes the single line `@AGENTS.md` (Claude Code imports it) only if it doesn't exist or already is that line.
- **Laravel Boost projects** (`boost.json`): Boost generates `AGENTS.md`, `CLAUDE.md` or `GEMINI.md` from `.ai/guidelines/`. agflow writes `.ai/guidelines/agflow.md`, and the first time it tells you to run `php artisan boost:update`. After that, every kit update also puts the new rules in agflow's section of those files, so one PR is enough.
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

`update.sh` first installs the new kit on the machine (`install-kit.sh`): that alone delivers any fix to the scripts, to every project. Then it rewrites the project's agflow files, which change only when the rules, skills or hook entries change; it keeps a list (`.agflow/MANIFEST`) so it can remove files a new version no longer uses. Run it twice in a row and the second run changes nothing. `update.sh --check` writes nothing and exits 3 when the project has changes pending (0 when it's up to date).

To update the kit alone, without touching any project: `./install-kit.sh`. To go back to an earlier kit: `ln -sfn 2.1.0 ~/.local/share/agflow/kit/current`.

**From 2.0 to 2.1.** The scripts leave the project: `update.sh` installs the kit on the machine, replaces `.agflow/crew` with the forwarder, and removes `.agflow/lib.sh`, `adapter.sh`, `board.sh`, `VERSION` and the rest. Two small forwarders stay in `.agflow/hooks/` during 2.1.x, for worktrees opened before the update (their settings still call that path). Every project needs this one last pull request; after it, only changes to rules or skills do.

**From 1.x.** `update.sh` also migrates a 1.x project (`.agents-flow/`, `.agents-flow.conf`, `flow`) straight to the current layout: your conf, `extra-*.json` files and local board move to the new names first. Worktrees opened under 1.x should be finished or recreated.

### Why install the scripts per machine instead of copying them into each project?

- **One update for every project:** a fix to `crew`, the guard or an adapter needs no pull request per project.
- **Safer:** the scripts live outside every repository, so an agent can't edit the guard or the stop hook from its room.
- **The cost:** the project needs agflow installed on the machine. Without it, `.agflow/crew` says so, and the guard blocks every command rather than let them through. Each project states the oldest kit it works with (`AGFLOW_KIT_MIN` in `.agflow/crew`), so an old kit on another machine fails with a clear message.

## What it needs, and why

### Always

| Tool | What for | Why this one |
|---|---|---|
| **bash 4+** | all the scripts | it's on every Linux and agents run it with nothing to install |
| **git** | branches and, above all, **worktrees** | worktrees give several working copies, each on its branch, sharing one history: the basis of "one room per ticket" |
| **agflow** (the panel's program, `~/.local/bin/agflow`) | the whole kit: command guard, tickets, boards, worktrees, the check, the stop hook, stack adapters and installer (since 2.7) | one typed program instead of bash with python3; `.agflow/crew` forwards to it. Without it the guard denies every command and `crew` says to install it |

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
| `go-phpdevforge` | **PHP DevForge 0.6.0+** with Go turned on (`forge go on <folder>`), and the project inside that folder | Go lives inside DevForge's Go container, not on your machine (`forge run --go`); `go vet` + `go test`, `gofmt` and `go build`; each ticket gets its own port, as `PORT` (8100 + ticket number). each ticket's program runs at its own address, `https://<project>-t<n>.phpforge.dev` |

### The agents

| Agent | What it uses |
|---|---|
| **Claude Code** | `.claude/settings.json`: blocks and the stop hook |
| **Antigravity** | `.agents/hooks.json`: the stop hook and the command guard (Antigravity has no repo-level blocks, so it's done with a hook) |

### Optional: the phone's terminal

**herdr**, and the panel on HTTPS. See [the phone's terminal](commands.md#the-phones-terminal).

### Optional: the panel under your own domain

Besides Tailscale, the panel can sit behind your own HTTPS reverse proxy. List the names it may answer to in `~/.config/agflow/config.json` and restart the service:

```json
{ "web": { "hosts": ["agflow.phpforge.dev"] } }
```

The panel then also listens on `~/.local/share/agflow/web/web.sock`, with the same login. Share that folder with the proxy, **never the one above it**: `agflow.sock` lives there and asks for no password. The proxy must keep `Host`, set `X-Forwarded-Proto`, and add the client's address at the end of `X-Forwarded-For`.

**With PHP DevForge**, whose Apache only talks to its own containers, a small container passes the traffic on. Add it to DevForge's `docker-compose.local.yml`:

```yaml
services:
  agflowdev:
    image: alpine/socat:latest
    container_name: agflowdev
    user: "1000:1000"   # yours: id -u, id -g
    command: TCP-LISTEN:7777,fork,reuseaddr UNIX-CONNECT:/run/agflow/web.sock
    volumes:
      - type: bind
        source: ${HOME}/.local/share/agflow/web
        target: /run/agflow
        bind:
          create_host_path: false
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    restart: unless-stopped
```

Then, with agflow already restarted (it creates the shared folder), from DevForge's folder: `docker compose up -d --no-deps agflowdev` and `echo agflowdev:7777 > custom/proxy/agflow`. The panel opens at `https://agflow.<your dev domain>`; the phone must resolve that name to this PC and trust DevForge's certificate. It is a new address, so sign in, install the app, and register notifications and the fingerprint again there.

### Operating system

Built and tested on **Linux**. On Windows, use **WSL**. macOS isn't supported yet: it ships bash 3.2 and lacks `flock`, `sha1sum` and GNU `stat`. Those are small fixes, not done yet. See the [FAQ](faq.md).
