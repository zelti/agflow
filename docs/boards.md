# Writing a board adapter

A board adapter tells agflow where tickets live. It is a bash file in `boards/<name>.sh`; `install-kit.sh` installs every board with the rest of the kit on the machine, and the kit's `lib.sh` sources the one the project's `.agflow.conf` names (a board can load another with `source "$AF_HOME/boards/<name>.sh"`).

The board is independent of the stack, and of the **code host** (PRs, CI, merges), which is GitHub in v1 through `host_pr_create`, `host_pr_checks`, `host_pr_merge` and `host_pr_summary` in `core/lib.sh`.

Shipped boards:

| Board | Where tickets live | Atomic take |
|---|---|---|
| `github-projects` | issues of `REPO` + a GitHub Project v2 (`BOARD_PROJECT`) whose Status field holds Todo / In Progress / Done | label, wait `TAKE_RECHECK_SECONDS`, re-check |
| `github-issues` | issues of `REPO`; state from labels (`in-progress`, `in-develop`) and open/closed | same |
| `local` | `.agflow/board/board.json` in the main folder (git-ignored), one machine only | `flock` |

## Vocabulary

Same everywhere, configurable in `.agflow.conf`:

- owner: `LABEL_AGENT_PREFIX` + session (`agent:claude-fd71-t12`);
- `LABEL_BLOCKED` (`blocked`): waiting for a user decision;
- `LABEL_READY` (`in-develop`): merged into the integration branch, not yet published;
- states: Todo → In Progress → (in-develop) → Done.

## Contract

Functions are prefixed `bd_`. List functions print one ticket per line as `#<n><TAB><title>`, sorted by number. `core/lib.sh` validates all required functions (`AF_BOARD_API`) immediately after sourcing the board and stops with a clear error if any are missing; only `bd_show` is optional.

| Function | Purpose |
|---|---|
| `bd_describe` | one line for the agents' rules: what and where the board is |
| `bd_available` | open tickets nobody took and not blocked or in-develop |
| `bd_mine session` | open tickets of a session |
| `bd_owner n` | current owner(s) of a ticket, session names without prefix, comma-joined; empty if free |
| `bd_take n session branch` | mark the owner, move to In Progress, comment the branch. **Must be race-safe**: if another session takes it at the same moment, exactly one wins and the other gets a non-zero exit |
| `bd_release n session` | back to Todo, remove the owner (core already checked it's the caller's) |
| `bd_done n session` | mark in-develop + comment |
| `bd_pending` | list in-develop tickets |
| `bd_release_refs ns…` | text for the release PR body (GitHub: `Closes #n — title`; others: links) |
| `bd_released ns…` | after the release merge: close / move to Done (GitHub: closes any issue left open) |
| `bd_new title body` | create a ticket in Todo, print **only** its number |
| `bd_comment n text` | comment |
| `bd_block n text` | comment + blocked |
| `bd_unblock n` | remove blocked |
| `bd_show n` | print a ticket (optional; `local` needs it because it has no UI) |
| `bd_summary` | one-call summary: available, in progress (with owner and last update), blocked, in-develop. Core appends the open PRs |

Rules:

- **Don't hard-code internal IDs.** Discover them (`gh project view/field-list --format json`) and cache them in `$(af_cache_dir)/board.json` (`.agflow/cache/`, git-ignored), or re-query.
- **Filter locally.** GitHub's issue search takes time to index new issues: list with `--json` and filter with `--jq`.
- **No side effects when sourced**, and own conf keys documented between `# Conf keys` and `# Sourced by` like stack adapters (see `adapters.md`).
- Coordination lives in the board and the PRs: every state change should leave a comment, so any session (or the user) can follow what happened.

## Other boards (not built)

**Linear.** Map tickets to issues of one team; states to the team's workflow states (discover their IDs with the GraphQL API and cache them); owner to a label `agent:<session>` (an assignee can't express sessions). `bd_take`: add the label, re-read after `TAKE_RECHECK_SECONDS`, back off if another `agent:*` label appeared. `bd_release_refs`: Linear links (`Fixes ENG-123` if the GitHub integration is on, so merges close them; then `bd_released` can be a no-op). Ticket numbers: use the issue number part of the identifier (`ENG-123` → `123`) so `.worktrees/t<n>` stays numeric, with `BOARD_TEAM_KEY=ENG` in the conf.

**Jira.** Same shape with the REST API (`jira` CLI or `curl` with a token from the user's environment, never from the repo): transitions instead of status updates (discover transition IDs per project and cache them), labels for owner/blocked/in-develop, numeric part of the key as `n`. `bd_released` must transition to Done: Jira doesn't read `Closes #n`.

**GitLab issues.** Nearly `github-issues` with `glab issue …`; scoped labels (`state::in-progress`) make the state mutually exclusive. A GitLab board pairs naturally with a GitLab code host: replace the `host_pr_*` functions in `core/lib.sh` with `glab mr …` equivalents (that host swap is the part v1 doesn't abstract further).
