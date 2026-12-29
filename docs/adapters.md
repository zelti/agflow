# Writing a stack adapter

A stack adapter tells agflow how to set up, test, format, build and serve **one worktree** of a project built with a given stack. Since kit 2.7 it is a TypeScript class in the agflow binary (`app/src/kit/stacks/`), picked by `stackAdapter` in the project's `.agflow.json` (plain `adapter` before 2.14) from the registry in `stacks/index.ts`.

Shipped adapters:

| Adapter | Stack |
|---|---|
| `laravel-phpdevforge` | Laravel on PHP DevForge: per-worktree site via `forge link`, Postgres copy of the local DB + empty test DB, Pint, Vite |
| `node` | Node.js with pnpm/npm/yarn: per-worktree port (`3000 + n`), no database |
| `go-phpdevforge` | Go modules in PHP DevForge's Go container (`forge run --go`, DevForge 0.6.0+): per-worktree port (`8100 + n`, as `PORT`), `go vet` + `go test`, `gofmt`, no database; each worktree's program runs as a forge app at `https://<siteName>-t<n>.phpforge.dev` (`goMain` picks the main package) |

## Commands are data

Every step is a shell command line with a default per stack, and the project can replace any of them in `.agflow.json`, e.g. `"commands": { "test": "php artisan test --parallel" }` (an empty value skips the step). The keys below are the old `.agflow.conf` names: `INSTALL_CMD` is `commands.install`, `FORMAT_CHECK_CMD` is `commands.formatCheck`, and so on. Arguments, such as extra test args or the changed files to format-check, are appended.

| Key | Step | `laravel-phpdevforge` default | `node` default |
|---|---|---|---|
| `INSTALL_CMD` | dependencies, at setup | `composer install -q --no-interaction && pnpm install --frozen-lockfile --silent` (the JS part when there is a `package.json`) | `<pm> install --frozen-lockfile --silent` (`npm ci` with npm), when there are dependencies |
| `BUILD_CMD` | production build | `<pm> run build`, when there is a `package.json` | `<pm> run build`, when that script exists |
| `TEST_CMD` | the worktree's tests | `php artisan test --compact` (run with `DB_DATABASE=<db>_t<n>_test`) | `<pm> run test`, when that script exists |
| `FORMAT_CHECK_CMD` | formatter in check mode, changed files only | `vendor/bin/pint --test` | `npx --no-install prettier --check --ignore-unknown`, when prettier is a dependency |
| `FORMAT_FIX_CMD` | shown in the check's message | `vendor/bin/pint --dirty --format agent` | `npx prettier --write .` |

`go-phpdevforge` defaults, when the worktree has a `go.mod`: install `go mod download`, build `go build ./...`, test `go vet ./... && go test ./...` (extra args go to `go test`), format check `gofmt -l` on the changed `.go` files (fails when it lists any), format fix `gofmt -w .`. Changed `.go` files trigger test, build and format; `_test.go` files test and format; `go.mod`/`go.sum` test and build; embeddable assets (`.html`, `.tmpl`, `.gohtml`, `.css`, `.js`, `.sql`) test and build.

They run inside the worktree's environment: DevForge's container (`forge run -C <path>`) for Laravel, DevForge's Go container (`forge run --go -C <path>`, with `PORT`) for Go, the worktree folder with its `PORT` for Node. Keys from before 2.7 still work: `LARAVEL_TEST_CMD`, `AF_FORMAT_FIX`, `NODE_TEST_SCRIPT`, `NODE_BUILD_SCRIPT`. A conf that still defines `af_*` bash functions is refused with a message that points to these keys.

What can't be a command line, such as databases, sites and ports, is the adapter's code.

## Contract

The `Stack` interface in `app/src/kit/stack.ts`; `stacks/base.ts` (`BaseStack`) implements the command steps, so an adapter writes:

| Method | Purpose |
|---|---|
| `defaultCommand(step, dir)` | the stack's default command for `install`, `build`, `test`, `formatCheck`, `formatFix`; undefined skips it |
| `execIn(n, dir, argv, io)` | run a command in the worktree's environment |
| `setup(n, dir)` | databases, `.env`, the install and build steps, the site. `false` = setup failed (the worktree is kept) |
| `teardown(n, dir)` | drop databases, unlink the site; `dir` may not exist any more |
| `checkPlanOf(file)` | the checks one changed path triggers: `test`, `format`, `build`, `bash` |
| `siteUrl(n)` | optional: the worktree's site; its presence installs the verify skill. Must accept the literal `<n>` and return a pattern |
| `afterSync(dir, changed, rebuild)` | optional: after `crew sync` fast-forwarded the main folder (`changed` = the files the new commits touched), or on `--rebuild`. `BaseStack` installs when a dependency file (`depFiles`) changed, then builds; `go-phpdevforge` also restarts the develop site, Steps run with `n` = `"0"` |
| `migrate(dir, allowLoss)` | optional: runs the main folder's pending migrations on its local database. `crew sync` calls it every time, even with nothing new. If one deletes data and `allowLoss` is false, it runs none and lists them. `laravel-phpdevforge` does it, and only when `.env` points at a local database |
| `describe(n, dir)` | optional: extra lines after `crew wt create` (databases, port…) |
| `publicUrl(n)`, `published(n)`, `publish(n)`, `unpublish(n)` | optional: the worktree's site on a public address, to look at it from a phone. `teardown` must unpublish it. `laravel-phpdevforge` does it with `forge tunnel add <site>-t<n> <host> --protect` (behind a password the user set in DevForge; agflow never handles it) when `tunnelHost` is set |

Rules:

- **Isolation is the point.** Everything a worktree creates (database, site, port, cache) must be named after `n` so two tickets never share state, and `teardown` must remove all of it.
- **Nothing external in the constructor**: the installer builds the adapter to read `siteUrl('<n>')`. Run commands lazily.
- **Own conf keys** are read with `conf.values.MY_KEY` (in `.agflow.json`: `myKey`); list them in the conf keys table of `docs/reference.md`.

To add one: a class in `stacks/<name>.ts`, an entry in `STACKS` and `STACK_CONF_KEYS`, the agents' rules in `templates/rules/adapters/<name>.md` (`{{SITE_URL_PATTERN}}` is replaced) and, if it has a site, verify-skill notes in `templates/skills/verify/adapters/<name>.md`. Test it with fakes of its tools on the `PATH`, as `app/test/kit-stacks.test.ts` does with `forge` and `docker`.
