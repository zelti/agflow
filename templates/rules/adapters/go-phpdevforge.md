### Stack notes: Go on PHP DevForge

- Go is **not on the host PATH**: it runs in DevForge's Go container. For a ticket, always go through its worktree: `.agflow/crew wt run <n> <cmd…>` (it runs `forge run --go -C <worktree>` for you, with `PORT` set to the worktree's own port), e.g. `.agflow/crew wt run <n> go mod tidy`.
- Tests: `.agflow/crew wt test <n> [args]` runs `go vet ./... && go test ./...`; extra args go to `go test` (e.g. `-run TestName -v`).
- Format with `.agflow/crew wt run <n> gofmt -w .` before committing: the check fails on any changed `.go` file that `gofmt -l` lists.
- The program should read its listen port from `PORT` so each worktree serves on its own port.

**Checking in the browser** (agflow-verify skill): not available yet. DevForge's Go container publishes no ports, so a running program can't be opened from the browser. Check the change with tests instead (`httptest` for handlers), and say in the PR that it was not checked in a browser.
