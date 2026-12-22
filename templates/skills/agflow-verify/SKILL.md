---
name: agflow-verify
description: Checks a ticket's UI change in the browser before opening the PR. Looks at the worktree's site at 412 px and 1280 px, looks for horizontal scroll and console errors, tries one case that must fail, walks the main flow end to end and leaves the evidence in the PR. Use it whenever the ticket touches views, components or styles. Only in projects that use agflow (a .agflow.json or .agflow.conf at the repository's root); elsewhere ignore it.
---

# Verify a change in the browser

Tests don't show whether the screen looks right on a phone. This check does, and its result goes into the PR so the user and the other agents don't have to repeat it.

Write the PR evidence in the project's language (see the project rules), even though this skill is in English.

## Before starting

- The worktree must be built: `.agflow/crew check <n>` builds it when the frontend changed.
- The ticket's site: `.agflow/crew wt url <n>` prints it. It has its own data, so you can create records without affecting anyone. If it prints nothing, the project has no site: skip this check.
- The project rules (AGENTS.md) say how to log in and how to start the dev server for this stack.

## What to check

Use whatever browser you have: Playwright, the Chrome extension or Antigravity's built-in browser.

1. **Mobile, 412 px wide:** open every screen that changed and take a full-page screenshot.
   - `document.documentElement.scrollWidth` must be 412: if it's larger, there is horizontal scroll.
   - Touch targets measure at least 44 px.
2. **Desktop, 1280 px:** the same screenshot; `scrollWidth` must be 1280.
3. **Console:** zero errors. Third-party warnings are noted but don't block.
4. **One case that must fail:** a form with invalid data, an empty list or a search with no results. Confirm a clear message shows, not a broken screen.
5. **The main flow end to end:** for example, create a record and see it in the list, not just open the page.

## Evidence in the PR

In the PR's "Verification" section write:
- the screens checked and the measured widths (412 and 1280);
- the console errors, or "no console errors";
- the case that must fail and what the screen showed.

Screenshots are for you: describe what you saw, don't commit images to the repository.

When done, delete any temporary user and any test files you created outside the scratchpad.
