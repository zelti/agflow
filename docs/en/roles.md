# Roles: coordinator, planning and skills

**English** · [Español](../es/roles.md) · [Back to README](../../README.md)

Each agent session plays a role, and skills tell it how. A **skill** is a folder with a `SKILL.md` file. The agent always sees its name and one-line description, and loads the full instructions only when the task matches or you ask for it by name. So long instructions don't travel with every message, which saves tokens.

agflow installs three skills, the same for Claude Code (`.claude/skills/`) and Antigravity (`.agents/skills/`):

| Skill | Role | When |
|---|---|---|
| `coordinate` | site manager: organizes, doesn't code | you say "coordinate", "split this work", "how's the board?", "prepare a deploy" |
| `plan` | the coding session, before it codes | right after taking a ticket |
| `verify` | the coding session, before the PR | the ticket touches screens, components or styles |

Your project can have other skills too. For example, Laravel Boost installs `laravel-best-practices` or `tailwindcss-development`. Those teach agents **to code well in a stack**; agflow's skills teach them **to work as a team**. They live side by side.

## Who plans what

```mermaid
flowchart LR
    U([You]) -->|request| C["Coordinator<br/>(coordinate)"]
    C -->|"WHAT: What / Where / Done when /<br/>Depends on / Sensitive"| T[(Ticket)]
    T --> S["Coding session<br/>(plan)"]
    S -->|"HOW: approach, files,<br/>risks, verification"| T
    T -->|sensitive?| U
    S -->|code + verify| PR[PR]
```

- **The coordinator defines *what*.** It doesn't read the code in depth, on purpose, so it stays light.
- **The coding session decides *how*.** It writes the plan on the ticket before touching code.
- **You approve** only when the ticket is sensitive.

## The coordinator (`coordinate`)

A session that **organizes instead of coding**. It runs on demand: you open a session and say "coordinate".

**1. It looks at the state** with one command, `ticket board`, and reports the warning signs:

- a ticket in progress for more than a day with no PR;
- a blocked ticket (it repeats the open question to you);
- two tickets in progress touching the same files;
- a PR with red CI.

**2. It turns your requests into tickets.** "I want to duplicate quotes and a new logo on the PDF" becomes two tickets: each one is a result you can check and publish by itself, and one session can finish it alone in one PR. Two tickets that touch the same files stay apart and are built in order. When a request has several parts, it shows you the split before creating anything. Each ticket has:

- **What:** the result you'll see;
- **Where:** likely files or screens, from a quick search;
- **Done when:** criteria that can be checked;
- **Depends on #n**, if any;
- **Sensitive**, if it touches delicate logic: then the coding session needs your approval of its plan, and a cross review before merging.

It checks no similar ticket exists, then `ticket new`. In the panel, its session then shows the tickets it created: **Plan** closes the session and opens that ticket with the model picker, and **End session** just closes it.

**3. It publishes, only if you ask:** `ticket pending` → confirms with you → `ticket publish` → waits for CI → merge → `ticket published`.

**It doesn't** code tickets, review PRs in depth or publish on its own. It answers with a short summary: in progress, blocked, ready to publish, tickets created.

**Why a skill and not a script:** splitting a request well, noticing two tasks collide or writing good acceptance criteria needs judgement. The commands are the tools; the skill tells the agent how to use them well.

| How to run it | How | Cost | Recommended |
|---|---|---|---|
| **On demand** | open a session and say "coordinate" | low | ✅ yes |
| **Periodic while you work** | in Claude Code, `/loop 30m coordinate` | medium | sometimes |
| **Unattended timer** | `claude -p` from cron | high | ❌ risky, and it must never deploy |

**From the agflow panel:** on a project's page, pick **Coordinate** and tell it what you need. It goes step by step and asks before each one:

1. It creates the ticket and asks whether to plan it.
2. It starts a planner session (`agflow plan`) and, when the plan is saved on the ticket, summarizes it and asks who should build it: its own model or another one.
3. It starts a worker with that model (`agflow run … --agent … --model …`), which builds the ticket in its own worktree and opens a PR.
4. When the worker ends its turn, agflow tells the coordinator, which tells you what happened. The conversation shows a note with a link to each session it started.

### Who plans and who builds: the suggestion

The planner ends its plan with an estimate block (size S/M/L/XL, risk, areas, files, sensitive). agflow reads it and suggests an agent and model for each role, from the ticket's level and the quota left in the three pools (Gemini in Antigravity, Claude in Antigravity, Claude Code):

- the level comes from the size; high risk, sensitive areas (database, auth, payments, security, infrastructure), more than 8 files or a sensitive ticket raise it, never lower it;
- each pool counts as the lower of its 5-hour and weekly windows: over 30% it's used, 15–30% avoided, under 15% kept in reserve (only by hand);
- Claude Code (a small Pro pool) is spared on big tickets while Antigravity's Claude has quota;
- a ticket that already has a plan is built one level lower (the plan did the hard part), except high-risk or sensitive tickets; database work alone does not stop it (the planner marks a dangerous migration as high risk);
- the planner works one level up, capped at "high".

On the project page, tapping **Plan** or **Run** on a ticket opens a confirmation with who would do it (the suggestion), its own model picker and the quota; nothing starts until you confirm. With no model picked there, the suggestion is used; a model picked there, or a manual choice on the ticket (`plan: agy:claude/claude-opus-5-5-medium` or `work: claude-code/sonnet:high` inside the block), wins. From the terminal: `agflow suggest <project> <n>`; the coordinator runs it too and offers its suggestion first.

### When the quota runs out, and the safety brake

agflow pauses a run (stops the agent's turn and tells you on the panel and the phone) when its pool runs out, or when one run makes more than 300 tool calls or spends more than 25% of its pool (`"brake": {"toolCalls": 300, "quotaShare": 0.25}` in config.json). It never switches agents on its own. You either wait and send a message (for example "go on") when the quota is back, or tap **Hand it over**: the session closes and another agent continues in the same worktree, with a summary (plan, `git status`, `git diff --stat`, the last message) and the same owner name on the board. From the terminal: `agflow handoff <session> --agent <a> --model <id>`.

**Review by the other company.** When a worker agflow started opens its PR, agflow has it reviewed before merge by a model from the other company (Claude reviews Gemini's work and the other way round; the balancer picks the model by quota). The reviewer only reads; agflow posts its review on the PR and, if it asks for changes, the worker makes them and the PR is reviewed again, up to 2 rounds; then you are told. While the review is on, the worker opens the PR and waits instead of merging; once the reviewer approves, it merges into the integration branch and finishes the ticket. If the rounds end with changes still asked for, nothing is merged and you decide.

**Your own look before the merge.** For design or behavior only you can judge, check **I want to look at it before the merge** on the Run confirmation (it comes checked when the ticket's plan touches screens; **Settings → PR review** sets it to always, if it touches screens, or never; `"review": {"user": "ui"}` in config.json). After the model's review, you get a notice and a card in the worker's session with the ticket's own site (each ticket runs in its own copy, so develop stays untouched) and its PR: **Approve and merge** lets the worker merge and finish; **Ask for changes** sends what you write, the worker makes the changes and the card comes back. In **Settings → PR review** you turn the automatic review off (then only the **Review PR** button on a worker's session asks for one), pick who reviews (any model, of either company) and the rounds; in config.json: `"review": {"auto": true, "rounds": 2, "agent": "agy", "model": "claude-opus-5-5-medium"}`.

**When a worker gets stuck.** A worker agflow started that ends its turn without finishing the ticket (no PR, not merged into the integration branch, and not blocked on a question for you) gets help on its own: agflow starts a planner at the high level, from the other company when its quota allows (Claude reviews Gemini's work and the other way round), with the worker's state; the revised plan is saved on the ticket and the worker goes on with it. At most twice per worker (`"escalations": 2` in config.json; `0` turns it off), then the coordinator tells you. A turn you start yourself, by writing to the worker, is never escalated.

**Permissions a worker does not have to ask for.** Antigravity asks before commands it is unsure of. For a ticket's worker, agflow answers yes on its own to the commands in `"allow": {"worker": [...]}` in config.json (`~/.config/agflow/config.json`), one rule per line, word by word: `{crew}` is the project's `.agflow/crew`, `{n}` the worker's own ticket, `{num}` any number, and a last `*` any further words. Unset, these apply: `wt test/setup/smoke/url` `check`, `pr open`, `pr checks`, `ticket done` and `ticket finish` on its ticket, `ticket show`, and `wt run` with `go version`, `go build`, `go vet`, `go test` or `gofmt`. Set, your list replaces them, so add a line (for example `"{crew} wt run {n} go mod tidy"`) or take one out. agflow reads it at each request, so a change counts at once. Commands joined with `;`, `&&` or `|`, more than one line, text the shell would change (`$`, `` ` ``), and options that run another program (`-exec`, `-toolexec`) always ask, whatever the list says.

The coordinator never writes the code itself: building always goes through a worker and a PR. In the panel there are also **Only ask** (read-only questions) and **May make changes** (a normal conversation in the main folder, for quick jobs such as a deploy). Only one session that may change files works in a folder at a time; questions and plans run beside it.

## Planning (`plan`)

Right after `ticket take`, before editing anything:

1. **Read and explore just enough:** the ticket, and only the files it points to. If it depends on an unmerged ticket, stop and tell you.
2. **Write the plan on the ticket:**

   ```
   **Plan**
   - Approach: …
   - Design: what it reuses, each new piece and the need it meets, the simpler option dropped
   - Files: …
   - Risks: …
   - Verification: tests, screens to check, the case that must fail
   ```

3. **Sensitive ticket?** That means the ticket says so, or the plan touches money, numbering, security or deleting data (when in doubt, it's sensitive). Then:
   - `ticket block 12 "Plan ready, waiting for the user's approval"`;
   - it shows you the plan and waits, without touching code;
   - when you approve: `ticket unblock 12`, a comment "Plan approved by the user", and it starts.

   Not sensitive: it comments the plan and starts right away.
4. **If the plan changes** along the way, it comments the change. On a sensitive ticket, a change of approach needs approval again.

**Simple design.** The plan starts from the simplest solution that meets the ticket, in the project's style. A pattern, a layer or a dependency goes in only for a need the ticket has now, named in the plan. The worker follows it, and the reviewer asks for changes when something is there that the ticket does not need. Your project's own rules (`AGENTS.md`) win over this.

Why it's written on the ticket: you can correct it before work starts, and any session that picks the ticket up later knows what was decided. Coordination lives in tickets and PRs, not in chats.

## Browser check (`verify`)

Installed when the stack has a local site (Laravel and Node do). Before opening the PR of a ticket that touches the UI:

1. **Mobile, 412 px:** every changed screen; no horizontal scroll; touch targets of at least 44 px.
2. **Desktop, 1280 px:** the same.
3. **Console:** zero errors.
4. **A case that must fail:** invalid form, empty list, no search results. A clear message, not a broken screen.
5. **The main flow end to end**, not just opening the page.

The evidence goes into the PR as text: screens, widths, console, the failing case. No images are committed.
