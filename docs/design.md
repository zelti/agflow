# Multi-agent workflow (Claude Code + Antigravity)

Designed and tested in December 2026 in a real project (Laravel on PHP DevForge). This repo (`agflow`) turns it into something installable in any project.

## Problem

Two or more AI agents (several Claude Code and Antigravity sessions) work on the same repository. We must avoid them stepping on files, branches or data, share context between them, and never publish anything without the user's approval.

## Building blocks

### 1. Shared rules, single source
- Project rules (what the business is, language and formats, business rules, hard-won technical details) are written once and end up in `AGENTS.md` (Antigravity, Codex, …) and `CLAUDE.md` (Claude Code).
- In Laravel projects, Laravel Boost (`php artisan boost:update`) builds both files from `.ai/guidelines/*.md`. A kit update writes agflow's section in them itself, exactly as Boost would, so it takes one PR and no PHP.
- Without Boost: `AGENTS.md` holds the text and `CLAUDE.md` is a single line `@AGENTS.md` (Claude Code imports it).
- Pending idea: a CI check that fails if `AGENTS.md`/`CLAUDE.md` don't match what would be generated.

### 2. Ticket board
- Originally a GitHub Project with Todo → In Progress → Done, each ticket an issue. Now pluggable: see [boards.md](boards.md).
- Labels:
  - `agent:<session>`: who took it (created on demand);
  - `blocked`: waiting for a user decision;
  - `in-develop`: merged into the integration branch, not yet published.
- A script (`ticket.sh`; since kit 2.4 `agflow crew ticket` in the binary) wraps the board: available, mine, take, release, done, pending, publish, board, new, finish. It hides the Project's internal IDs and enforces checks (e.g. never take someone else's ticket).
- Issue template "Task": what, where, done when.
- Coordination is written in tickets and PRs, not in chats: it's the only thing every agent reads and it survives closing sessions.

### 3. One disposable worktree per ticket
- All agents open in the main repo folder, which stays on the integration branch (develop), kept up to date, and gets no commits: ticket work happens in worktrees. (Until kit 2.0.3 it stayed on the release branch; that meant kit updates and merged work only reached the main folder, the local site and free conversations after a deploy.)
- `worktree.sh create <n> <branch>` (since kit 2.4 `agflow crew wt`) creates `.worktrees/t<n>` (git-ignored) from `origin/develop`, with:
  - dependencies installed and a build;
  - its own local site (Laravel on DevForge: `<project>-t<n>.phpforge.dev` via `forge link`);
  - **its own databases**: a copy of the local one (`pg_dump | psql`) and an empty test database.
- `test <n>` runs tests against the worktree's test DB. Trick: `phpunit.xml` sets the test DB only if `DB_DATABASE` isn't already in the environment, so it's passed with `env`.
- `delete <n>` removes site, worktree, local branch and databases; refuses if there are uncommitted changes.
- PHP DevForge specifics: `forge run -C` takes paths relative to the projects root; `forge link` needs an absolute path pointing to `public/`.

### 4. Branches: develop integrates, main publishes
- Ticket → branch from `origin/develop` → PR against `develop` → with green CI, the agent merges (this publishes nothing).
- After the merge the agent marks the ticket `in-develop` and does **not** ask about deploying.
- The user decides when to deploy and asks any session. That session opens **one** PR `develop` → `main` listing `Closes #n` for every `in-develop` ticket, waits for CI and merges; GitHub closes the tickets.
- Benefits: few deploys (saves free GitHub Actions minutes), nothing reaches production without the user's yes, no repeated questions when there are several sessions.
- CI tests run only on `pull_request` (not on push to develop).

### 5. Several sessions of the same kind
- Each session has its own name. First version: `claude`, `antigravity`, `claude-2`… given by the user, which didn't match the user's terminal tabs. Now: the name the user gives (typically the tab's name) or, by default, `<agent>-<4 chars of the session id>-t<ticket>` (e.g. `claude-fd71-t12`), built from the environment (`CLAUDE_CODE_SESSION_ID`; `AF_AGENT`/`AF_SESSION_ID` override). The agent can't read its own tab title, so it tells the user the name and the user can rename the tab.
- `take` adds `agent:<session>`, waits 2 s and re-checks ownership, to cover two sessions grabbing the same ticket at the same second.
- `release` only frees your own tickets.

### 6. Check on stop, blocks and skills

From the article "Rethinking Claude Code best practices": what is mandatory goes into the environment (hooks, permission blocks, CI), not into instructions.

**`check.sh <n>`** (since kit 2.4 `agflow crew check`, `app/src/kit/check.ts`)
- Checks only what the ticket changed vs. develop (merge-base, including untracked files): tests, formatter, build and `bash -n`, depending on which files changed.
- Stores a fingerprint in the worktree's gitdir (`git rev-parse --git-path check-ok`) and skips a check that already passed; `--force` overrides. Log in `--git-path check.log`; on failure prints the list and the last 40 lines to stderr and exits 1.

**`hooks/on-stop.sh <claude|antigravity>`**: one script, one output mode per agent (since kit 2.4 it forwards to `agflow hook stop`; each agent's format is `formatStopReply` in `app/src/shared/agents.ts`).
- Claude Code: in `.claude/settings.json` → `hooks.Stop`; on failure exits 2 with the message on stderr.
- Antigravity: in `.agents/hooks.json` (object keyed by hook name → `{enabled, Stop:[{type,command,timeout}]}`); always exits 0 and prints `{"decision":"continue","reason":…}` or `{"decision":"stop"}`. A hook error equals no hook (fails open).
- **Antigravity runs hook commands with cwd = `.agents/`**, not the repo root. Use `bash "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/<path>"` so it works from any cwd and always runs the main folder's copy (v1.3.0; before, `--show-toplevel` resolved to the worktree when the agent was started inside one).
- Finds the ticket from `cwd` (`/.worktrees/t<n>`). Otherwise, the last mention of `.worktrees/t<n>` in the last 2 MB of the transcript (`transcript_path` in Claude, `transcriptPath` in Antigravity). So it works even if the agent was opened in the main folder.
- Cap of 3 attempts: the 4th tells the agent to stop fixing, comment on the ticket and tell the user; the 5th lets it stop. Antigravity documents no cap, and a Google forum reports an agent stuck 6 hours on a Stop hook.
- Antigravity's default hook timeout is 30 s; raise it (900 used).

**Command blocks**
- Claude Code: in the repo's `.claude/settings.json`, `permissions.deny` and `permissions.ask`: read `.env`, `git reset --hard`, `git clean`, `git stash drop/clear`, `push --force/-f`, direct push to main/develop; ask before editing the hooks, `check.sh` and the settings files.
- Antigravity: permissions live in user settings, not the repo. Equivalent in the repo: a PreToolUse hook (matcher `run_command`) that reads `toolCall.args.CommandLine` and answers `{"decision":"deny","reason":…}` (`hooks/command-guard.sh`, 32 test cases in `tests/command-guard.sh`).

**Shared skills** (`.claude/skills` and `.agents/skills`, identical copies)
- `verify`: browser at 412 and 1280 px, console errors, 44 px touch targets, one case that must fail, the main flow end to end; evidence in the PR, no images in the repo.
- `coordinate`: on demand; starts from the board summary, turns requests into tickets (What / Where / Done when / Depends on / Sensitive), publishes only when asked, never codes tickets.

**Planning** (skill `plan`)
- The coordinator defines *what* (What / Where / Done when / Depends on / Sensitive); the coding session decides *how*.
- Right after `take`, before editing, the session comments its plan on the ticket: approach, files, risks, verification. The plan is part of the handover, like the PR, so any session can pick the ticket up.
- Sensitive tickets (money, numbering, security, deleting data, or marked so by the coordinator): after the plan, the ticket is marked blocked until the user approves it. Other tickets don't wait.
- A separate planning session was discarded: it would read the code that the coding session must read again anyway.

**Token habit:** one session per ticket, closed when done. Measure token usage per ticket (`/usage` at start and end) to compare.

## Ideas discussed, not done yet
- **Area labels** (`area:quotes`, `area:catalog`…) to avoid two tickets in the same area at once.
- **Dependencies** `Depends on #n` respected by `available`.
- **Cross review with `REVIEW.md`:** what's serious, fragile zones, max 5 nits per review. Only for sensitive changes.
- **Locked acceptance tests:** written first, approved by the user, then edit-denied. Only for critical logic.
- **Cloud sessions:** need an environment (PHP, Postgres) and don't load the repo's hooks or blocks.
- **Coordinator agent** (exists on demand as the `coordinate` skill). Not a shell script: it needs judgement. Ways to run it: on demand (cheapest, recommended); periodic with `/loop` while working; headless on a timer (`claude -p`), most expensive and risky, must never deploy.
- **Direct agent-to-agent messaging:** discarded as the main channel. Claude Code can message other local sessions, Antigravity can't, and messages get lost. The board/PRs are the common channel.

## Lessons
- `forge tunnel add` with no arguments **runs** (it replaced an existing mapping). Read the code or skill before trying a command blindly.
- GitHub issue search takes time to index new issues: filter locally with `--json` + `--jq`.
- GitHub only closes issues via `Closes #n` on merges into the default branch (`main`).
- Antigravity hooks run from `.agents/`; relative paths silently fail open (exit 127).
