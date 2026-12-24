### Stack notes: Go on PHP DevForge

- Go is **not on the host PATH**: it runs in DevForge's Go container. For a ticket, always go through its worktree: `.agflow/crew wt run <n> <cmd…>` (it runs `forge run --go -C <worktree>` for you, with `PORT` set to the worktree's own port), e.g. `.agflow/crew wt run <n> go mod tidy`.
- Tests: `.agflow/crew wt test <n> [args]` runs `go vet ./... && go test ./...`; extra args go to `go test` (e.g. `-run TestName -v`).
- Format with `.agflow/crew wt run <n> gofmt -w .` before committing: the check fails on any changed `.go` file that `gofmt -l` lists.
- The program must listen on the port in `PORT`.

**Checking in the browser** (agflow-verify skill):
- Each worktree's program runs as a forge app at `{{SITE_URL_PATTERN}}`, started when the worktree was made. It does not reload by itself: after changing code, run `.agflow/crew wt setup <n>` (it rebuilds and restarts the app; when the build fails the old one keeps serving and the error is printed).
- If the page does not answer, read the app's log: `forge app logs <app>`, where `<app>` is the first part of the site's host (`.agflow/crew wt url <n>`).
