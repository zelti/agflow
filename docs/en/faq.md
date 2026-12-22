# FAQ

**English** · [Español](../es/faq.md) · [Back to README](../../README.md)

## Session names

**What is a session name for?** It marks on the board which conversation holds a ticket (`agent:<name>`), so no one else takes it and you can tell who's doing what.

**Where does it come from?** An agent can't read the title of your terminal tab or the name you gave it with `/rename`. So:

1. **If you give it a name**, that's used. Typically your tab's name: "you're `pdf-logo`".
2. **If you don't**, it's built automatically: `<agent>-<4 chars of the session id>-t<ticket>`, e.g. `claude-fd71-t12`.
   - The agent comes from the environment: Claude Code sets `CLAUDECODE=1` and `AI_AGENT`.
   - The session id comes from `CLAUDE_CODE_SESSION_ID`, which is stable for the whole conversation.
3. After `take`, the agent tells you its name so you can rename your tab to match.

**Why include the ticket?** There's one session per ticket, so `claude-fd71-t12` tells you at a glance which tab is working on what.

**And Antigravity?** It works the same way: Antigravity sets `ANTIGRAVITY_AGENT=1` and `ANTIGRAVITY_CONVERSATION_ID` for every command it runs (checked with `agy` 1.6.1), so its names look like `antigravity-8d12-t12`. You can still override them with `AF_AGENT` and `AF_SESSION_ID`.

## Platforms: Linux, macOS, Windows

| System | Status |
|---|---|
| Linux | ✅ built and tested there |
| Windows | ✅ through **WSL** |
| macOS | ❌ not tried yet: the kit's logic is in the agflow binary (TypeScript on Bun, which runs on macOS); what's left in bash is a few short forwarders |

## Why TypeScript, and why is there still some bash?

Since kit 2.7 the kit's logic (tickets, boards, worktrees, the check, the hooks, the stack adapters and the installer) is TypeScript in the same `agflow` binary as the panel: one typed program, tested with `bun test`, with no python3 and no jq. What stays in bash is on purpose: the few lines in each project (`.agflow/crew`) and in the kit's hooks that find the binary and forward to it, because agents and hooks run shell commands anyway.

## Does it work with other agents (Codex, Cursor…)?

Partly:

- `AGENTS.md` is read by many agents, so they'd get the rules, and the `flow` commands work for anyone.
- The **automatic enforcement** (stop hook, blocks) is only wired for Claude Code and Antigravity.
- Session names accept any agent type (`AF_AGENT=codex`).

## What if an agent ignores the rules?

That's why the important parts aren't just instructions:

- the check on stop runs whether the agent wants it or not;
- the dangerous commands are blocked;
- tickets can't be taken twice.

What remains instruction-only (working inside its room, writing the plan) is reinforced by the hook, which finds the ticket from the room's folder.

## Antigravity says it cannot see the repository, the kit or the network

In auto mode (the one agflow's workers use) Antigravity runs commands in a sandbox that sees only the workspace and has no network, Docker or `~/.local/bin`. agflow adds the main checkout and the kit to the workspace (`--add-dir`), and the kit's rules (2.9+) tell the agent to run `.agflow/crew`, `gh`, `git fetch/pull/push` and the stack's host tools (`forge`, `docker`) outside the sandbox, each on its own. The command guard applies the same inside and outside. If a worker in a project with an older kit stops for this, update the project's kit.

## Does it work in cloud sessions?

Not fully. A cloud session needs the stack installed (PHP, Postgres…), and it doesn't load the repository's hooks and blocks the same way. It's on the list of ideas.

## How much does it cost in tokens?

The overhead is small:

- the rules block in `AGENTS.md`, read once per session;
- skills, loaded only when used;
- the board summary, one call instead of opening tickets one by one.

What saves the most is the habit of **one session per ticket**, closed when done: long conversations re-send all their context with every message.

## Can I change the labels, branches or session format?

Yes, in `.agflow.json`: `labels`, `integrationBranch`, `releaseBranch`, `sessionRegex`… See the [reference](../reference.md#conf-keys).
