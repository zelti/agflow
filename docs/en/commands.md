# Commands

**English** · [Español](../es/commands.md) · [Back to README](../../README.md)

Every command is run from the project folder (or from inside a room) and starts with `.agflow/crew`. Three groups:

- **`ticket`**: the task board;
- **`wt`**: the rooms (worktrees);
- **`check`**: the inspector.

Examples use ticket **#12**.

## Session names

Some commands need to know **who you are**, so the board can mark the ticket as yours. Two ways:

- **You give it a name**, typically the name of your terminal tab: `ticket take 12 pdf-logo feat/12-pdf-logo`. Uppercase and spaces are normalized (`PDF Logo` → `pdf-logo`).
- **You leave it out**, and it's built automatically from the agent type, part of the session id and the ticket: `claude-fd71-t12`. After `take` the agent tells you the name, so you can name your tab the same.

`ticket whoami 12` prints the automatic name. More in the [FAQ](faq.md#session-names).

## 1. `crew ticket`: the board

### To look (they change nothing)

| Command | What it does | Example output |
|---|---|---|
| `ticket available` | free tasks: no owner, not blocked, not finished | `#12  Fix button` |
| `ticket mine <session>` | tasks held by that session | `#12  Fix button` |
| `ticket show 12` | a full ticket: title, state, owner, description and comments. Mainly for the `local` board, which has no web page | |
| `ticket pending` | what's already in `develop` but **not published** | `#12  Fix button` |
| `ticket board` | everything in one call: available, in progress (with owner and date), blocked, in develop, and open PRs with their CI | |
| `ticket whoami [12]` | the automatic session name | `claude-fd71-t12` |

`board` exists so the coordinator sees the whole picture without opening tickets one by one, which saves tokens.

### To work on a task

**`ticket take 12 [session] feat/12-fix-button`** takes the task. It's the most important command:

1. works out the session name (yours, or the automatic one);
2. checks nobody else has the ticket; if someone does, it stops with an error;
3. puts the label `agent:<session>`, waits 2 seconds and **checks again**. If another session took it in the same second, the later one backs off. The local board uses `flock` instead;
4. moves the ticket to **In Progress** and comments which branch will be used;
5. **creates the room** `.worktrees/t12` (that's `wt create`, below).

**`ticket release 12 [session]`** gives it back to **Todo** and removes your label. Only works if the ticket is yours: nobody can release someone else's. It doesn't delete the room; that's `finish`.

**`ticket done 12 [session]`** is for **after** the PR is merged into `develop`. It adds the `in-develop` label and a comment. The ticket stays open until it's published to `main`.

**`ticket finish 12`** deletes the room, its site, its databases and the local branch (the branch on GitHub stays). **It refuses if there are uncommitted changes, or commits that are neither on GitHub nor merged**, so no work is lost.

### To communicate

| Command | What it does |
|---|---|
| `ticket comment 12 "text"` | comments on the ticket. The plan is written this way |
| `ticket block 12 "Prices with or without tax?"` | writes the question on the ticket and labels it `blocked`. Then the agent asks you the same thing. Other sessions see the ticket is waiting for you |
| `ticket unblock 12` | removes `blocked` once you answered |
| `ticket new "Title" "Description"` | creates a ticket in **Todo** and prints its number. Mostly used by the coordinator to turn your requests into tasks. With `--number` (before the title) it prints only the number, for scripts |
| `ticket edit <n> --title "Title" --body "Description"` | replaces a ticket's title, its description or both; what you leave out stays as it was. For example, to split a ticket in two |

### To publish (only when you ask)

**`ticket publish`** opens **one** PR from `develop` to `main`, listing every `in-develop` ticket as `Closes #12 — title`. **It doesn't merge**: the agent waits for CI and then merges. Without a GitHub repo configured, it tells you to merge by hand.

**`ticket published`** is for **after** that merge. It closes the published tickets. On GitHub they're normally closed already thanks to `Closes #12`, so it only closes any that stayed open. On the local board it marks them done.

## 2. `crew wt`: the rooms

| Command | What it does |
|---|---|
| `wt create 12 feat/12-button` | creates `.worktrees/t12` from an up-to-date `origin/develop` and sets it up through the adapter. **Laravel:** copies your database, creates an empty test database, writes its `.env`, installs Composer and pnpm, builds and publishes `https://<site>-t12.phpforge.dev`. **Node:** installs, builds and assigns port 3012. Usually not run by hand: `take` calls it |
| `wt setup 12` | runs the room's setup again (dependencies, databases, site), for when `create` failed half-way, e.g. because DevForge was down. **Laravel:** recreates the room's databases from the main one |
| `wt delete 12` | deletes the room and everything it created. `finish` uses it |
| `wt list` | which rooms exist and on which branch |
| `wt test 12` | runs the tests **of that room** against **its own** test database. Accepts extra options: `wt test 12 --filter=Invoice` |
| `wt run 12 <command>` | runs any command **in that room's environment**: `wt run 12 php artisan migrate`, `wt run 12 pnpm run build`. With Laravel it runs `forge run -C .worktrees/t12 …` for you |
| `wt url 12 [--json]` | the ticket's site address; `--json` adds its public address and whether it is published. `wt url main`: the main folder's site (develop) |
| `wt smoke 12` | before a merge: starts the ticket's app with its code and checks that its site answers without a server error (skipped for node, whose dev server the agent starts) |
| `wt publish 12` / `wt unpublish 12` | **Laravel with `tunnelHost`:** puts the ticket's site on the internet behind your DevForge password (`forge tunnel add … --protect`), to look at it from the phone, or takes it off. `finish` takes it off too. The user does it from the panel ("Publish for the phone"); agents don't |

**Why `wt test` and `wt run` exist:** if an agent runs a plain `forge run php artisan test`, it runs in the main folder against the shared database and could trample someone else's data. These commands make sure it always acts on **its own** room.

## 3. `crew check`: the inspector

**`check 12`** checks only what ticket 12 changed compared to `develop`, and decides what to run from the files touched. With Laravel:

| If it changed… | It runs |
|---|---|
| `.php` files, routes, config, migrations, tests | tests + Pint (formatting) |
| views | tests + build |
| JS, CSS, Vite | build |
| `.sh` scripts | syntax check (`bash -n`) |

- **If everything passes:** it says OK and saves a "fingerprint" of the state. Running it again with no changes finishes instantly.
- **If something fails:** it says what and shows the last 40 log lines.

**`check 12 --force`** runs it even if the fingerprint says it already passed.

Normally **nobody calls it by hand**: the stop hook runs it every time the agent tries to finish its answer.

## 4. Others

| Command | What it does |
|---|---|
| `crew pr open 12 --title '…' --body '…'` | pushes the ticket's branch and opens its PR against `develop`, with the line that ties it to the ticket (`Closes #12` on a GitHub board). If the PR is already open, it only pushes and prints its address |
| `crew pr checks 12 [--wait]` | how the PR's CI is going: `pass`, `fail`, `pending` or `none`. `--wait` waits for the end. Exits 0, 1 on fail, 8 while pending |
| `crew pr merge 12` | merges the PR into `develop` as one commit and deletes its branch on the host. It refuses while the CI runs or failed, when the PR goes into another branch, or when the worktree has commits the PR lacks |
| `crew sync [--rebuild] [--allow-data-loss]` | brings the main folder up to date with `origin/develop` after merges (fast-forward only: it refuses on another branch, with uncommitted changes or with local commits), then lets the adapter install and build. **Go:** restarts the develop site, `https://<site>.phpforge.dev`. **Laravel:** runs the pending migrations, only on a local database. If one deletes a table, a column or rows, or cannot be read, it runs none and lists them: `--allow-data-loss` runs them, and the panel asks you first. `--rebuild` does the adapter's part even with nothing new. The panel's **Sync** button runs it, and so does the autopilot when a run ends |
| `crew version` | installed version |
| `crew help`, `crew ticket help`, `crew wt help` | help |

And the installation commands, which live in `~/agflow`, not in the project:

| Command | What it does |
|---|---|
| `install.sh [--dry-run] [--yes] <project>` | installs; `--dry-run` shows what it would do without writing; `--yes` takes defaults without asking |
| `update.sh [--dry-run] <project>` | updates agflow's files in an installed project |

## A whole ticket, start to finish

```
ticket available                         what's free?
ticket take 12 feat/12-button            take it → room created, session claude-fd71-t12
ticket comment 12 "**Plan** …"           plan on the ticket (sensitive: block and wait for approval)
cd .worktrees/t12                        into the room
  …code, wt test 12, commits…
  (when finishing, the hook runs check 12 by itself)
pr open 12 --title '…' --body '…'   open the PR
  …green CI, merge into develop…
ticket done 12                           marked "in develop"
ticket finish 12                         room removed

── days later, you say "publish" ──
ticket pending                           what ships?
ticket publish                           one PR develop → main
  …green CI, merge…
ticket published                         tickets closed
```

## The phone's terminal

The panel can show your **herdr** session on the phone: the same workspaces, tabs and terminals as on the PC. It isn't a copy: what you type on the phone lands in that terminal on the PC, and what the PC shows appears on the phone.

### What it needs

| Need | Why |
|---|---|
| **herdr** installed and running on the PC (`herdr` on the PATH, its session open) | the terminals live in herdr; agflow reads their screens and types into them through herdr's command line. Without herdr running, the terminal says there are no workspaces |
| The panel opened over **HTTPS** with a fixed name (for example `tailscale serve`, as in the panel's setup) | the phone's fingerprint (a passkey) only works on HTTPS, and it is tied to that name: opened under another address it won't be recognised |
| A phone with a **fingerprint, face or PIN** lock (Android 9+ with Chrome, or iPhone with iOS 16+) | that lock is the passkey that opens the terminal |

Nothing else to install: no SSH, no keys, no open ports.

### Turning it on

It is off until you turn it on **from the PC**, so the panel's password alone never opens a terminal:

1. On the PC: `agflow terminal enable`. It opens a 15-minute window to register a phone.
2. On the phone, in the panel: Settings → Terminal → **Register this phone**, and confirm with the fingerprint.
3. Open it with the terminal icon in the top bar, and unlock it with the fingerprint.

| Command | What it does |
|---|---|
| `agflow terminal enable` | turns it on and gives you 15 minutes to register the phone |
| `agflow terminal disable [--forget]` | turns it off; `--forget` also drops the registered phones |
| `agflow terminal status` | on or off, and which phones are registered |

To add another phone, run `agflow terminal enable` again.

### Using it

- **Tabs** of the current workspace run along the top; slide them sideways when they don't fit, **+** opens a new one. **☰** (or a swipe from the left edge) lists every workspace and every agent, with herdr's status dots: yellow working, pink waiting for you, green done, a ring idle.
- **Tap the terminal and type.** At a prompt (fish waiting for a command, Claude or Antigravity waiting for a message) you type in the panel's own line, drawn where the terminal's input line is: the phone's cursor, selection and paste work in it, and Enter sends the whole line. Tab, ↑ and ↓ go to the terminal (completion, its history) and the line shows the result. While a program runs (vim, less, `sudo` asking) or an agent asks for a permission, every key goes straight to the terminal.
- **Suggestions** above the keyboard, as you type: your fish history (lines that look like they carry a password, token or key are left out, and only the few that match reach the phone) and agflow's commands; for an agent, its slash commands and the short messages you sent it from the phone.
- The bar above the keyboard has Ctrl and Alt (tap, then a letter), Esc, Tab, Inicio and Fin (start and end of the line), the arrows, Ctrl-C and Paste.
- Writing to a terminal where an agent is working asks first.

It locks itself after 20 idle minutes, and after 4 hours at most. What you type is never logged.

## Editing a project's files from the phone

A project's page has **Files**: its folders and text files, hidden ones such as `.env` included. Tap a file to edit it with the phone's own cursor and keyboard, then **Save**; **New file** makes one in the folder you are looking at. Lines are numbered.

- It opens with the terminal's fingerprint and locks with it, so it needs [the terminal turned on](#turning-it-on). What a file says is never logged, nor kept on the phone.
- If the file changed on the PC while you were editing, nothing is overwritten: you choose between saving yours over it and seeing the PC's.
- Only what is inside the project's main folder, never git's own folder (`.git`). Text files up to 512 KB. A new `.env` is readable only by your user.

## Images in a conversation

A project's question box and every conversation have a button to add images (up to 5 per message, with or without text). On a computer they can also be pasted. The panel makes them smaller before sending them (2000 px on the longest side) and drops the photo's data, such as where it was taken.

- They are kept on the PC, in `~/.local/share/agflow/images/`, never in the project. They are sent to that conversation's agent (Claude Code or Antigravity) and use quota.

## Asking two models

In the question box, with the read-only mode, tick **With a second opinion** and pick the two models (or keep the suggested ones: the second comes from the other company when its quota allows). Both answer without seeing each other, and the first one writes the final answer with the best of both and any disagreement that remains. What each one said stays folded above it.

- **Another round:** the second model reviews the final answer and, if it finds something, the first one fixes it.
- Writing while they work stops them, and the first one answers you. If one cannot answer, the other's answer stands.
- Neither changes files. It takes three turns instead of one, so it uses more quota.

**A ticket's plan:** tap **Plan** and tick **With a second opinion**. The first model writes the plan, the second reviews it against the project's files, and the first corrects it. You may say what the second one should look at.

- Only the final plan goes on the ticket. If the second model finds nothing to fix or cannot answer, or you stop the review, the first plan is saved.
- The conversation ends with a part written for you, in plain words, which does not go on the ticket: what will be done and what they did not agree on.
- If the plan needs a decision from you, it is not saved until you answer in that conversation. The phone tells you.
