# How it works

**English** · [Español](../es/how-it-works.md) · [Back to README](../../README.md)

## The problem

You have **several AI assistants coding the same project at the same time**: say two Claude Code windows and one Antigravity. Without rules:

- two agents edit the same file and erase each other's work;
- one switches branches and the other ends up on the wrong one;
- one deletes database rows the other was testing with;
- one ships to production without you asking;
- one says "done" and leaves the tests broken.

**agflow is a set of rules and scripts installed into a project so that none of this happens.** Picture a building site with a task board, a room for each worker, an inspector at the door and a site manager.

## The pieces

### 1. The task board (tickets)

There's a list of tasks: "fix the button", "add the PDF"… Each agent **takes** one and it gets marked with its name (`agent:claude-fd71-t12`). If another agent tries to take the same one, it's refused. Even if two take it in the same second, only one wins.

The board can live in:

- **GitHub Projects**, the Todo / In Progress / Done columns;
- **GitHub Issues**, with labels only;
- **a local file**, for solo or offline work.

```mermaid
stateDiagram-v2
    [*] --> Todo: ticket new
    Todo --> InProgress: ticket take
    InProgress --> Todo: ticket release
    InProgress --> Blocked: ticket block (question for you)
    Blocked --> InProgress: ticket unblock
    InProgress --> InDevelop: PR merged into develop + ticket done
    InDevelop --> Done: you said "publish" + release merged
    Done --> [*]
```

### 2. A room for each task (worktree)

Taking ticket #12 creates a **separate copy of the project** in `.worktrees/t12`, with:

- its own git branch;
- its own database (a copy of your local one) and its own empty test database;
- its own local site, e.g. `myapp-t12.phpforge.dev`, or its own port with Node.

Each agent works in its room and never touches another's. No ticket is ever worked in the project's main folder: it stays on `develop`, up to date with everything already merged (it's what your local development site shows).

```mermaid
flowchart TB
    subgraph main["project/ (main folder, on develop, no ticket work)"]
        direction TB
        cfg[".agflow/ · AGENTS.md · .claude/ · .agents/"]
        subgraph wt[".worktrees/ (git-ignored)"]
            t12["t12 · branch feat/12-…<br/>DB myapp_t12 · site myapp-t12"]
            t13["t13 · branch fix/13-…<br/>DB myapp_t13 · site myapp-t13"]
        end
    end
```

Under the hood this is **git worktree**: several working copies, each on its own branch, sharing one repository history.

### 3. A plan before coding

Right after taking the ticket, the agent writes **its plan on the ticket**: approach, files, risks and how it will verify. If the ticket is **sensitive** (money, numbering, security, deleting data), it stops there and waits for your approval. See [roles](roles.md).

### 4. The inspector at the door (check + stop hook)

When an agent wants to say "I'm done", a **check** runs by itself on what that ticket changed: tests, code formatting, the build, and a syntax check of shell scripts.

```mermaid
sequenceDiagram
    participant A as Agent
    participant H as Stop hook
    participant C as crew check 12
    A->>H: wants to finish
    H->>C: check ticket 12
    alt something fails (attempts 1–3)
        C-->>H: what failed + last log lines
        H-->>A: keep working, fix this
    else 4th failure
        H-->>A: stop fixing, comment on the ticket, tell the user
    else everything passes
        C-->>H: OK
        H-->>A: you may finish
    end
```

The 3-attempt cap is there so an agent never gets stuck in a loop forever.

### 5. The guards (blocks)

Dangerous commands are **forbidden**: reading passwords (`.env`), throwing work away (`git reset --hard`, `git clean`, `git stash drop`), force pushes, and pushing straight to `main` or `develop`.

- In Claude Code they're blocked with the permissions in `.claude/settings.json`.
- In Antigravity, which has no repo-level permissions, a hook inspects every command before it runs.

Both hooks, step by step: [hooks](hooks.md).

### 6. Nothing ships without your yes

- Each finished task is merged into the integration branch (`develop`). That **publishes nothing**.
- When **you** say "publish", one agent bundles everything pending into **one** PR from `develop` to `main` (production), waits for CI and merges it.

Fewer deploys, no repeated "should I deploy?" questions from every session, and nothing reaches production by accident.

Before each merge the agent runs `crew wt smoke <n>`: the ticket's app has to start and its site has to answer.

Merges happen on GitHub, so your main folder falls behind `develop`. The project page says when it last asked GitHub, and **Check for changes** asks right then. If something is missing, it says so and shows the **Sync** button (`crew sync`): it brings the new commits in when that is safe, then installs, builds and, for Go, restarts the develop site. In Laravel it also runs the pending migrations on your local database, and asks you first if one deletes data. The autopilot does it by itself when a run ends.

**A ticket's page.** In the panel, a ticket's title (and **See ticket** in its session and in the autopilot's review list) opens what it asks for, its plan and its comments, where agents write down what changed from the plan. On a merged ticket, **Ask for changes** creates a new ticket with your words.

**Autopilot.** In the panel, in a project's tickets, "Pick tickets for the autopilot" lets you tick several and have agflow do them alone, one after another, in the order their "Depends on #n" lines ask for. At the start you choose whether you look at screens before each merge or all at the end, and at what quota left it pauses (25%, 15% or a line per company). Sensitive or high-risk tickets wait for your OK after their plan; a ticket that gets stuck, or waits for a permission, says so in the run's card. At the end, "Ask for changes" on a screen you looked at creates a new ticket that the same run builds. There is no time limit per ticket.

### 7. Instructions for the agents

The installer writes into `AGENTS.md` and `CLAUDE.md` (the files agents read when they start) how all of this works: which commands to use and in what order. Skills (`coordinate`, `plan`, `verify`) carry the longer instructions, loaded only when needed.

## Three layers, plus a board

| Layer | Owner | What it contains |
|---|---|---|
| 1. Flow | agflow | tickets, rooms, plan, checks, guards, publishing |
| 2. Stack adapter | agflow, one per stack | how to install, test, format, build and serve a room |
| 3. Project | each project | what it is, business rules, language of commits and UI |

Plus the **board adapter**, chosen per project and independent of the stack. Boards and stack adapters are part of the agflow binary (see [boards.md](../boards.md) and [adapters.md](../adapters.md)); every step's command (install, build, test, format) can be replaced from the project's conf. When you improve the flow you run `update.sh` in each project and only the flow parts change.

## Why a separate repository

All of this was first built inside one project, wired to its names, IDs and stack. agflow pulls it out so any project can install it with one command, keep its own rules, and update when you choose.
