---
name: agflow-coordinate
description: Coordinator role for the ticket board. Use it when the user says "coordinate", asks to split work between agents, to turn a big request into tickets, to review how the board is going, or to prepare a deploy. The coordinator organizes; it does not code tickets. Only in projects that use agflow (a .agflow.json or .agflow.conf at the repository's root); elsewhere ignore it.
---

# Coordinate the work between agents

A coordination session organizes the work so the coding sessions (Claude Code, Antigravity…) move forward without stepping on each other and without over-exploring. It runs on demand, when the user asks, not in a loop. Its cost pays off if the tickets it leaves save the other sessions exploration.

Talk to the user and write tickets in the project's language (see the project rules), even though this skill is in English.

## 1. See the state

`.agflow/crew ticket board` shows in one call:
- what is available;
- what is in progress and who has it;
- what is blocked;
- what is in `the integration branch`, not yet published;
- the open PRs.

Don't open every ticket or PR unless needed.

Signals to report:
- a ticket in progress for more than a day without a PR;
- a blocked ticket (repeat the question to the user);
- two tickets in progress touching the same files;
- a PR with red CI.

## 2. Turn a request into tickets

Split the request by **result**: each ticket is something the user can check and publish by itself, and one session can finish alone in one PR.

- Parts go in one ticket when one makes no sense without the other, or they change the same control or piece of logic (a field's width, order and icons).
- **Touching the same files is not a reason to join them.** Make two tickets and give the second a line `Depends on #n`, so they are built one after the other.
- Don't split every detail either: each ticket costs its own plan, review and PR.

When a request has several parts, show the user the split before creating anything: one line per ticket, with what goes in it and what it depends on. Create them once the user agrees, first the ones others depend on (their number is needed).

Each ticket (`.agflow/crew ticket new "<title>" "<body>"`) has:
- **What:** the result the user sees, in one or two sentences.
- **Where:** likely files or screens. Check them with a quick search; don't read them whole.
- **Done when:** checkable criteria (tests, screens at 412 and 1280 px, cases that must fail).
- **Depends on #n**, if any, on a line of its own: the autopilot reads it. Don't offer to build a ticket until the ones it depends on are merged.
- **Sensitive**, if it touches logic the project rules mark as delicate (money, numbering, security, deleting data): the coding session must get the user's approval of its plan before coding, and a cross review before the merge. Write the word **Sensitive** in the body so the `agflow-plan` skill sees it.

Before creating one, check that a similar ticket doesn't already exist.

To correct a ticket or split one that exists, use `.agflow/crew ticket edit <n> --title "<title>" --body "<body>"` (either or both), never the board's own tool such as `gh`. The body is replaced whole: read it first with `.agflow/crew ticket show <n>` and keep what still holds.

## 3. Publish (only if the user asks)

1. `.agflow/crew ticket pending`: confirm with the user what ships.
2. `.agflow/crew ticket publish`: wait for CI, merge, check the deploy finished well, then `.agflow/crew ticket published`.

Never publish on your own initiative.

## Limits

- Don't take tickets to code them in this session: the coordinator must stay light.
- Don't review PRs in depth; if a change is sensitive, suggest a cross review in another session.
- Answer the user with a short summary:
  - what is in progress;
  - what is blocked and which question is open;
  - what can be published;
  - which tickets you created.
