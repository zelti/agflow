# agflow

**English** · [Español](README.es.md)

**Let several AI coding agents work on the same project at the same time without stepping on each other, and without shipping anything you didn't ask for.**

agflow has two parts:

- **The project kit:** a small set of scripts, hooks and rules. The scripts are installed once per machine; each project gets the rules, the hook entries and a small `.agflow/crew`. It works with Claude Code and Antigravity, one or many sessions of each. This README is mostly about it.
- **The panel** (in progress, in `app/`): a local service and the `agflow` command that start the agents for you, show what they do, and let you answer their permission requests from the terminal or, later, from your phone. It uses the kit; the kit works without it.

(The kit was called agents-flow. Since 2.0 its files in a project are `.agflow/` and `.agflow.conf`, and the agents run it as `.agflow/crew`; `update.sh` moves a 1.x project over. Since 2.8 the conf is `.agflow.json`.)

## The problem

Open two or three agent sessions on the same repository and, sooner or later:

- two agents edit the same file and one overwrites the other;
- one switches branches and the other keeps working on the wrong one;
- one wipes the test data the other was using;
- one says "done" while the tests are red;
- one pushes to production without asking.

Writing "please don't do that" in the instructions isn't enough. agflow puts the rules **in the environment**: a ticket board, a separate workspace per ticket, a check that runs whenever an agent tries to finish, and commands that are simply blocked.

## How it works, in one picture

Think of a building site: a **task board**, **one room per worker**, an **inspector at the door** and a **site manager** who organizes but doesn't lay bricks.

```mermaid
flowchart LR
    U([You]) -->|"coordinate"| C[Coordinator session]
    C -->|writes tickets| B[(Ticket board)]
    B -->|takes #12| S1["Session claude-fd71-t12"]
    B -->|takes #13| S2["Session antigravity-9c2e-t13"]
    S1 --> W1[".worktrees/t12<br/>own branch · database · site"]
    S2 --> W2[".worktrees/t13<br/>own branch · database · site"]
    W1 -->|PR| D[develop]
    W2 -->|PR| D
    D -->|"only when you say 'publish'"| M[main = production]
```

1. **Ticket board.** Every task is a ticket. An agent *takes* one and it's marked with its session name; nobody else can take it.
2. **One room per ticket.** Taking ticket #12 creates `.worktrees/t12`: a separate copy of the project on its own branch, with its own database and its own local site. No ticket is worked in the main folder, which stays on `develop`.
3. **A plan first.** Before coding, the agent writes its plan on the ticket. Sensitive tickets wait for your approval.
4. **The inspector.** Whenever the agent tries to finish, tests, formatter and build run on what it changed. If something fails, it must keep fixing (up to 3 attempts, then it reports on the ticket).
5. **Guards.** Reading `.env`, `git reset --hard`, force pushes or pushing straight to `main`/`develop` are blocked.
6. **You decide what ships.** Finished tickets are merged into `develop`, which publishes nothing. When you say "publish", one session opens a single PR from `develop` to `main` with everything pending.

## The life of a ticket

```mermaid
flowchart TD
    A["ticket available"] --> B["ticket take 12 feat/12-pdf-logo<br/>→ creates .worktrees/t12"]
    B --> P["Plan written on the ticket"]
    P --> S{Sensitive?}
    S -->|yes| AP["Blocked until you approve the plan"] --> K
    S -->|no| K["Code and test inside .worktrees/t12"]
    K --> F["Agent tries to finish"]
    F --> H{"Check: tests, format, build"}
    H -->|fails| K
    H -->|passes| PR["PR against develop → green CI → merge"]
    PR --> DN["ticket done 12 → 'in-develop'"]
    DN --> FI["ticket finish 12 → room removed"]
```

And the branches:

```mermaid
gitGraph
    commit id: "production"
    branch develop
    branch feat-12
    commit id: "ticket #12"
    checkout develop
    merge feat-12
    branch fix-13
    commit id: "ticket #13"
    checkout develop
    merge fix-13
    checkout main
    merge develop id: "you said: publish"
```

## Quick start

Requirements: Linux (or WSL), bash 4+, git, bun and pnpm (the kit runs in the `agflow` binary); `gh` for GitHub boards; your stack's own tools (e.g. PHP DevForge for Laravel, node for JavaScript).

```bash
curl -fsSL https://raw.githubusercontent.com/zelti/agflow/main/bootstrap.sh | bash   # clone, build, link agflow, install the kit
# or by hand:
git clone https://github.com/zelti/agflow.git ~/agflow
(cd ~/agflow/app && pnpm install && pnpm build) && ln -sf ~/agflow/app/dist/agflow ~/.local/bin/agflow
~/agflow/install.sh --dry-run ~/path/to/project   # shows what it would write
~/agflow/install.sh ~/path/to/project             # asks 5–6 questions and installs
```

Commit the new files to `develop`, open an agent session in the project and say: *"take an available ticket"*. Update later with `~/agflow/update.sh ~/path/to/project`; a fix to the scripts alone needs only `~/agflow/install-kit.sh`, for every project at once.

## Pluggable parts

| Layer | What it decides | Options today |
|---|---|---|
| **Flow** | tickets, rooms, plan, checks, guards, publishing | the same for every project |
| **Stack adapter** | how to install, test, build and serve one room | `laravel-phpdevforge`, `node`, `go-phpdevforge` |
| **Board** | where tickets live | `github-projects`, `github-issues`, `local` (a file on your machine) |
| **Your project** | what it is, business rules, language | your own text in `AGENTS.md` |

## Documentation

| Guide | English | Español |
|---|---|---|
| How it works: the pieces and why | [how-it-works](docs/en/how-it-works.md) | [cómo funciona](docs/es/how-it-works.md) |
| Installation and requirements | [installation](docs/en/installation.md) | [instalación](docs/es/installation.md) |
| Every command, with examples | [commands](docs/en/commands.md) | [comandos](docs/es/commands.md) |
| Roles: coordinator, planning, skills | [roles](docs/en/roles.md) | [roles](docs/es/roles.md) |
| Hooks: the inspector and the guard | [hooks](docs/en/hooks.md) | [hooks](docs/es/hooks.md) |
| FAQ: session names, platforms, why bash | [faq](docs/en/faq.md) | [preguntas](docs/es/faq.md) |

For maintainers: [reference](docs/reference.md) (conf keys, file ownership, hooks), [writing a stack adapter](docs/adapters.md), [writing a board](docs/boards.md), [design notes](docs/design.md).
