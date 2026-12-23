### Stack notes: Go

- Run a ticket's commands through its worktree: `.agflow/crew wt run <n> <cmd…>` (runs in `.worktrees/t<n>` with `PORT` set to the worktree's own port).
- Tests: `.agflow/crew wt test <n> [args]` runs `go vet ./... && go test ./...`; extra args go to `go test` (e.g. `-run TestName -v`).
- Format with `gofmt -w .` before committing: the check fails on any changed `.go` file that `gofmt -l` lists.
- The program should read its listen port from `PORT` so each worktree serves on its own port, at `{{SITE_URL_PATTERN}}`.

**Checking in the browser** (agflow-verify skill):
- Start the worktree's program on its own port: `.agflow/crew wt run <n> go run ./cmd/<app>` (the port is in `PORT`; `.agflow/crew wt url <n>` prints the URL). Stop it when done.
