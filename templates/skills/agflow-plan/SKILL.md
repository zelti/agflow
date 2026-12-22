---
name: agflow-plan
description: Plans a ticket before coding it and writes the plan on the ticket. Use it right after taking a ticket (.agflow/crew ticket take), before editing any file. For tickets marked Sensitive it also waits for the user's approval of the plan. Only in projects that use agflow (a .agflow.json or .agflow.conf at the repository's root); elsewhere ignore it.
---

# Plan a ticket before coding

The plan goes on the ticket, not only in your chat: the user can correct it before you start, and any session that picks the ticket up later knows what was decided.

Write the plan in the project's language (see the project rules), even though this skill is in English.

## 0. Is it planned already?

If the ticket already has a plan (a comment with the plan and an `## Estimate` block, often written by a planner session agflow started), **don't plan again**: read it, check it against the code you'd touch, and follow it. Comment on the ticket only what you change in a meaningful way (another approach, more files, a new risk). A sensitive ticket still needs the user's approval of the plan before you edit anything.

## 1. Read and explore, just enough

- `.agflow/crew ticket show <n>` (or the issue on GitHub): What, Where, Done when, Depends on, Sensitive.
- If it depends on a ticket that isn't merged yet, stop: comment it and tell the user.
- Look only at the files the ticket points to and what they call. Search, don't read whole folders.

## 2. Write the plan on the ticket

```bash
.agflow/crew ticket comment <n> "**Plan**
- Approach: <one or two sentences>
- Files: <files to change or create>
- Risks: <what could break, data or migrations involved; or none>
- Verification: <tests to add or run, screens to check with the agflow-verify skill, the case that must fail>

## Estimate

\`\`\`yaml
size: M            # S | M | L | XL
risk: medium       # low | medium | high
areas: [backend, db]
files: 4
sensitive: false
\`\`\`"
```

The estimate block lets agflow suggest which agent and model should build the ticket, from its size and the quota left: keep the heading and the keys, fill in the values. Size: S is a few lines in one place, M a normal feature, L several parts or a migration, XL a big change. Raise the risk when it touches data, money, security or other systems. To fix who builds or plans it, add `work: <agent or pool>/<model>` or `plan: …` (e.g. `work: agy:gemini/gemini-4-neon-medium`).

Keep it short: it's a plan, not the code. If something in the ticket is unclear and the answer changes the plan, ask instead (`.agflow/crew ticket block <n> "<question>"` and ask the user).

## 3. Sensitive tickets: wait for approval

A ticket is **Sensitive** when its body says so, or when the plan touches something the project rules mark as delicate (money, numbering, data shared with other systems, security, deleting data). If in doubt, treat it as sensitive.

1. After commenting the plan: `.agflow/crew ticket block <n> "Plan ready, waiting for the user's approval"`.
2. Tell the user the plan in a few lines and ask them to approve or correct it. Don't edit code meanwhile.
3. When the user approves (in the chat or on the ticket): `.agflow/crew ticket unblock <n>`, then `.agflow/crew ticket comment <n> "Plan approved by the user"` (with their corrections, if any), and start coding.

For tickets that aren't sensitive, don't wait: comment the plan and start.

## 4. While coding

If the plan changes in a meaningful way (another approach, more files, a new risk), comment the change on the ticket. On a sensitive ticket, a change of approach needs approval again.
