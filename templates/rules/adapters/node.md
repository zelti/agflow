### Stack notes: Node.js

- Run a ticket's commands through its worktree: `.agflow/crew wt run <n> <cmd…>` (runs in `.worktrees/t<n>` with `PORT` set to the worktree's own port).
- Tests: `.agflow/crew wt test <n> [args]`. Dev server: `.agflow/crew wt run <n> <pnpm|npm> run dev`, served at `{{SITE_URL_PATTERN}}`.
