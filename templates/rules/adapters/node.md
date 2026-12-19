### Stack notes: Node.js

- Run a ticket's commands through its worktree: `.agents-flow/flow wt run <n> <cmd…>` (runs in `.worktrees/t<n>` with `PORT` set to the worktree's own port).
- Tests: `.agents-flow/flow wt test <n> [args]`. Dev server: `.agents-flow/flow wt run <n> <pnpm|npm> run dev`, served at `{{SITE_URL_PATTERN}}`.
