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
| macOS | ❌ not yet: it ships bash 3.2 and lacks `flock`, `sha1sum` and GNU `stat`. Small fixes, not done yet |

## Why bash and python instead of only python?

- **Bash** is the glue: almost every step **calls another program** (`git worktree`, `gh issue`, `forge run`, `docker exec`, `pnpm`), and agents and hooks already run shell commands.
- **Python** covers what bash is bad at: JSON (hook input, the local board, merging settings), splitting command lines correctly (the guard must understand `git -C x push origin main`, or a `"git reset --hard"` quoted inside a commit message), and filling templates.

**Would rewriting everything in Python make it portable?** Only partly. It would fix macOS, but Windows would still trip over other things:

- the hooks run `bash "…"` (Claude Code on Windows uses Git Bash);
- the stack tools (DevForge, Docker) don't depend on the language;
- the command is often `python` or `py` instead of `python3`.

The plan: stay in bash, make the small macOS fixes when needed, and use WSL on Windows.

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

## Does it work in cloud sessions?

Not fully. A cloud session needs the stack installed (PHP, Postgres…), and it doesn't load the repository's hooks and blocks the same way. It's on the list of ideas.

## How much does it cost in tokens?

The overhead is small:

- the rules block in `AGENTS.md`, read once per session;
- skills, loaded only when used;
- the board summary, one call instead of opening tickets one by one.

What saves the most is the habit of **one session per ticket**, closed when done: long conversations re-send all their context with every message.

## Can I change the labels, branches or session format?

Yes, in `.agents-flow.conf`: `LABEL_AGENT_PREFIX`, `LABEL_BLOCKED`, `LABEL_READY`, `INTEGRATION_BRANCH`, `RELEASE_BRANCH`, `SESSION_REGEX`… See the [reference](../reference.md#conf-keys).
