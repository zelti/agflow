# Hooks

**English** · [Español](../es/hooks.md) · [Back to README](../../README.md)

## What a hook is

A hook is a script that **the agent's program** (Claude Code or Antigravity) runs by itself at a fixed moment. It doesn't depend on the AI remembering to run it, or agreeing to: the program fires it, not the model. That's why agflow uses hooks for the checks that shouldn't be left to the model's goodwill.

agflow installs **two hooks**. In Claude Code it also adds a **permissions list**, which does the job of the second hook.

| Piece | When it runs | Agents | What it does |
|---|---|---|---|
| `on-stop.sh`, the inspector | when the agent is about to end its turn | Claude Code, Antigravity | runs `crew check` on the ticket and doesn't let the agent finish while it fails |
| `command-guard.sh`, the guard | before every terminal command | Antigravity | blocks destructive or forbidden commands |
| `permissions` in `.claude/settings.json` | before every tool call | Claude Code | same blocks as the guard, built into Claude Code; also asks you before touching the flow's own files |

```mermaid
flowchart LR
    A[Agent wants to run a command] --> G{Guard / permissions}
    G -- allowed --> R[Command runs]
    G -- denied --> M[Agent gets the reason and changes its plan]
    S[Agent wants to end its turn] --> H{Inspector: crew check}
    H -- passes --> E[Turn ends]
    H -- fails --> K[Agent must keep working]
```

## 1. The inspector (`on-stop.sh`)

Since kit 2.4 `on-stop.sh` forwards the event to the agflow binary (`agflow hook stop <agent>`, `app/src/hooks/stop.ts`); without the binary it lets the agent stop.

### What it does, step by step

1. **Works out which ticket the agent is on.** First from the current folder: if it's `.worktrees/t12`, the ticket is 12. If not, it looks for the last mention of `.worktrees/t<n>` in the conversation transcript.
2. **No ticket?** It lets the agent finish and does nothing else. An ordinary conversation is never affected.
3. **Ticket found:** it runs `crew check 12`, which:
   - looks only at the files that changed against `develop`, including new ones;
   - runs, according to the stack adapter, the formatter (Pint, Prettier…), the build and the tests that match those files;
   - saves a fingerprint of those files: if nothing changed since the last check that passed, it doesn't redo the work.
4. **Check passes:** the agent ends its turn.
5. **Check fails:** the hook **refuses to let it finish**. It hands the agent the error output and says "attempt 1 of 3: fix the above before finishing".

### The anti-loop brake

A test that can't be fixed, or a failure that doesn't come from the agent's change, mustn't keep the agent spinning and burning tokens. So the inspector counts attempts:

```mermaid
flowchart TD
    C[crew check fails] --> N{Attempt}
    N -- 1 to 3 --> F[Keep working: fix it]
    N -- 4 --> R[Stop fixing: comment on the ticket what fails, tell the user, finish]
    N -- 5 --> L[Let it finish no matter what]
    P[crew check passes] --> Z[Counter reset, finish]
```

The counter is kept per room, in git's private folder (`git rev-parse --git-path check-tries`), so it isn't committed and each ticket has its own.

### Differences between the two agents

| | Claude Code | Antigravity |
|---|---|---|
| Configured in | `.claude/settings.json` → `hooks.Stop` | `.agents/hooks.json` → `agflow-on-stop` |
| How it says "keep working" | exit code 2, message on stderr | always exit 0, JSON `{"decision":"continue","reason":"…"}` |
| How it says "you may finish" | exit code 0 | JSON `{"decision":"stop"}` |
| Script path | `on-stop.sh` of the kit installed on the machine (`~/.local/share/agflow/kit/current/hooks/`) | the same |

The path is the kit installed on the machine, outside every repository: an agent started in `.worktrees/t12` loads that room's settings and hooks, but has no copy of the script to edit, so it can't switch off its own inspector. The project is worked out from the agent's folder. If the kit isn't installed, the hook lets the agent finish.

The timeout is 15 minutes, because a test suite can be slow.

## 2. The guard (`command-guard.sh`, Antigravity only)

### When it runs

Right **before** Antigravity runs a terminal command: the `PreToolUse` event, for the `run_command` tool. It receives the command, answers `allow` or `deny` with a reason, and Antigravity obeys. The agent reads the reason and picks another way.

### What it blocks

| Blocked | Why |
|---|---|
| `cat .env` (`.env.example` is fine) | secrets must not end up in the conversation |
| `git reset --hard`, `git clean` | they wipe uncommitted work, possibly another agent's |
| `git stash drop`, `git stash clear` | the same, for stashed work |
| `git push --force`, `git push -f` | rewrites shared history |
| pushing straight to `main` or `develop` | every change goes through a PR; the branch names come from `.agflow.json` |

### How it reads a command

It splits the line the way the shell would. That catches hidden cases:

- `npm test && git push -f origin x`: the second part is checked too;
- `git -C other/folder reset --hard`: git options before the subcommand are skipped;
- `git push origin HEAD:refs/heads/main`: the target branch is normalized;
- `git commit -m "don't git reset --hard"`: the text inside quotes is a message, not a command, so it's allowed.

### Why only in Antigravity

Claude Code already has this built in: the `permissions.deny` list in `.claude/settings.json`. Antigravity has no per-repository list like that, so the hook fills the gap. Both lists block the same things, and `tests/command-guard.sh` checks it with 32 commands.

### It also watches edits to the flow's own files

The guard has a second entry in `.agents/hooks.json` for Antigravity's file-writing tools (`write_file`, `edit_file` and the older IDE names). If the file is one of agflow's own (`.agflow/`, `.agflow.json`, `.agents/hooks.json`, `.claude/settings.json`, also the copies inside a room), it answers `force_ask`: Antigravity asks you before the edit. It's the same list that Claude Code puts under `ask`. Any other file passes.

### Read-only sessions (agflow)

When the agflow service opens a read-only question ("Only ask") or a planner session, it puts `AGFLOW_READ_ONLY=1` in the agent's environment. The guard then denies every file-writing tool, and allows a command only when every part of it only reads: `ls`, `cat`, `grep`, `find` without `-delete` or `-exec`, `git status`, `git log`, `git diff` and the like. Redirections (`>`) and command substitution (`$(…)`) are denied. This matters because Antigravity in auto mode may edit without asking, so agflow can't rely on answering permission requests. Outside agflow the variable isn't set and nothing changes.

### If the guard itself fails, it blocks

Antigravity lets a command through when a hook crashes, takes longer than its time limit, exits with an error or answers something that isn't JSON. There's no setting to change that. So the guard handles it itself: if it can't read the command, hits an internal error, or the `agflow` program is missing or too old (since 2.2 the guard's rules live in it), it answers **deny**, with a message telling the agent to warn you. A broken guard stops the agent's commands until you fix it, instead of silently letting everything through. (An empty command is allowed: there's nothing to run.)

## 3. Claude Code's permissions

They aren't a hook, but they do the same job. `.claude/settings.json` has two lists:

- **`deny`**: the same blocks as the guard. Claude can't even try those commands.
- **`ask`**: Claude asks for your confirmation before:
  - editing the flow's own files (`.agflow/`, `.agflow.json`, `.claude/settings.json`, `.agents/hooks.json`, also inside the rooms), so an agent can't switch off its own inspector without you noticing;
  - running `git restore` or `git checkout --`, which throw away changes.

## Good to know

- **It's a safety net, not a wall.** The guard protects against an agent's mistakes, not against someone malicious: a determined agent could write a script that does the `reset --hard` inside it. And if the guard takes longer than its 10-second limit, Antigravity lets the command through; nothing can be done about that from inside the script.
- **The inspector only knows the tests the adapter knows.** If a ticket has no tests, the check passes anyway. Checking that the feature really works is the job of the `verify` skill.
- **The scripts run from the kit installed on the machine**, outside every repository, so there is no copy to edit in a room. If the kit is missing, the guard blocks every command instead of letting them through. What an agent in a room *could* still do is edit the room's `.agents/hooks.json` or `.claude/settings.json` to remove the hook entry. Both agents ask for your confirmation first: Claude Code through its `ask` permissions, Antigravity through the guard (below). A shell command like `sed -i` on those files isn't caught; the guard is a safety net, not a wall.
- **Your own hooks and permissions are kept.** Put them in `.agflow/extra-claude-settings.json` and `.agflow/extra-agents-hooks.json`. `update.sh` merges them with agflow's instead of overwriting them. If the project already had a `.claude/settings.json` or `.agents/hooks.json` before the install, it's moved into those files automatically.

## Trying them by hand

```bash
# The guard: give it a command the way Antigravity would
echo '{"toolCall":{"args":{"CommandLine":"git push -f origin x"}}}' | bash ~/.local/share/agflow/kit/current/hooks/command-guard.sh
# → {"decision": "deny", "reason": "..."}

# The inspector: what it would run for ticket 12
.agflow/crew check 12
```

Technical details (exact commands, inputs, the transcript search) are in the [reference](../reference.md#hooks).
