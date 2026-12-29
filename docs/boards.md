# Writing a board adapter

A board adapter tells agflow where tickets live. Since kit 2.4 boards are TypeScript classes in the agflow binary (`app/src/kit/boards/`): `crew ticket …` forwards to `agflow crew ticket …`, which loads the project's `.agflow.json` and picks the board named by `BOARD` from the registry in `boards/index.ts`. A conf that still redefines `bd_*` functions is refused with a clear message.

The board is independent of the stack, and of the **code host** (PRs, CI, merges), which has its own **repository adapter**: `app/src/kit/host.ts`, today GitHub through `gh` (see [reference.md](reference.md)).

Shipped boards:

| Board | Where tickets live | Atomic take |
|---|---|---|
| `github-projects` | issues of `REPO` + a GitHub Project v2 (`BOARD_PROJECT`) whose Status field holds Todo / In Progress / Done | label, wait `TAKE_RECHECK_SECONDS`, re-check |
| `github-issues` | issues of `REPO`; state from labels (`in-progress`, `in-develop`) and open/closed | same |
| `local` | `.agflow/board/board.json` in the main folder (git-ignored), one machine only | `flock` |

## Vocabulary

Same everywhere, configurable in `.agflow.json` (`labels`):

- owner: `LABEL_AGENT_PREFIX` + session (`agent:claude-fd71-t12`);
- `LABEL_BLOCKED` (`blocked`): waiting for a user decision;
- `LABEL_READY` (`in-develop`): merged into the integration branch, not yet published;
- states: Todo → In Progress → (in-develop) → Done.

## Contract

The `Board` interface in `app/src/kit/boards/board.ts`. List methods return one ticket per line as `#<n><TAB><title>`, sorted by number; errors are thrown as `KitError`, whose message the CLI prints as is.

| Method | Purpose |
|---|---|
| `describe()` | one line for the agents' rules: what and where the board is |
| `available()` | open tickets nobody took and not blocked or in-develop |
| `mine(session)` | open tickets of a session |
| `owner(n)` | current owner(s) of a ticket, session names without prefix, comma-joined; empty if free |
| `take(n, session, branch)` | mark the owner, move to In Progress, comment the branch. **Must be race-safe**: if another session takes it at the same moment, exactly one wins and the other throws |
| `release(n, session)` | back to Todo, remove the owner (the command already checked it's the caller's) |
| `done(n, session)` | mark in-develop + comment |
| `pending()` | list in-develop tickets |
| `releaseRefs(ns)` | lines for the release PR body (GitHub: `Closes #n — title`; others: links) |
| `released(ns)` | after the release merge: close / move to Done (GitHub: closes any issue left open) |
| `create(title, body)` | create a ticket in Todo, return its number |
| `rewrite(n, {title, body})` | replace the title, the body or both |
| `comment(n, text)` | comment |
| `block(n, text)` | comment + blocked |
| `unblock(n)` | remove blocked |
| `show(n)` | print a ticket |
| `summary()` | one-call summary: available, in progress (with owner and last update), blocked, in-develop. The command appends the open PRs |

To add a board: write a class that implements `Board`, register it in `BOARDS` (`boards/index.ts`), add it to the board question in `install.sh`, and test it with a fake `gh` (see `app/test/kit-boards.test.ts`).

Rules:

- **Don't hard-code internal IDs.** Discover them (`gh project view/field-list --format json`) and cache them in `.agflow/cache/board.json` (git-ignored), or re-query.
- **Filter locally.** GitHub's issue search takes time to index new issues: list with `--json` and filter in TypeScript.
- **Document the board's own conf keys** in its class comment, and in `install.sh`'s conf template.
- Coordination lives in the board and the PRs: every state change should leave a comment, so any session (or the user) can follow what happened.

## Other boards (not built)

**Linear.** Map tickets to issues of one team; states to the team's workflow states (discover their IDs with the GraphQL API and cache them); owner to a label `agent:<session>` (an assignee can't express sessions). `take`: add the label, re-read after `TAKE_RECHECK_SECONDS`, back off if another `agent:*` label appeared. `releaseRefs`: Linear links (`Fixes ENG-123` if the GitHub integration is on, so merges close them; then `released` can be a no-op). Ticket numbers: use the issue number part of the identifier (`ENG-123` → `123`) so `.worktrees/t<n>` stays numeric, with `BOARD_TEAM_KEY=ENG` in the conf.

**Jira.** Same shape with the REST API (`jira` CLI or `curl` with a token from the user's environment, never from the repo): transitions instead of status updates (discover transition IDs per project and cache them), labels for owner/blocked/in-develop, numeric part of the key as `n`. `released` must transition to Done: Jira doesn't read `Closes #n`.

**GitLab issues.** Nearly `github-issues` with `glab issue …`; scoped labels (`state::in-progress`) make the state mutually exclusive. A GitLab board pairs naturally with a GitLab code host: a second file with the functions of `app/src/kit/host.ts` on `glab mr …`, and a conf key to pick it.
