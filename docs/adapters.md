# Writing a stack adapter

A stack adapter tells agflow how to set up, test, format, build and serve **one worktree** of a project built with a given stack. It is a bash file in `adapters/<name>.sh`; `install-kit.sh` installs it with the rest of the kit on the machine, and the kit's `lib.sh` sources the one the project's `.agflow.conf` names.

Shipped adapters:

| Adapter | Stack |
|---|---|
| `laravel-phpdevforge` | Laravel on PHP DevForge: per-worktree site via `forge link`, Postgres copy of the local DB + empty test DB, Pint, Vite |
| `node` | Node.js with pnpm/npm/yarn: per-worktree port (`3000 + n`), no database |

## Contract

Functions are prefixed `af_`. `n` is the ticket number, `dir` the absolute worktree path (`<main>/.worktrees/t<n>`). `core/lib.sh` validates the required functions (`AF_ADAPTER_API`) immediately after sourcing the adapter and stops with a clear error if any are missing (before `.agflow.conf` overrides are applied). A missing optional function means "skip that step".

| Function | Required | Purpose |
|---|---|---|
| `af_setup n dir` | yes | install deps, build, create databases, write `.env`, publish the site. Non-zero exit = setup failed (the worktree is kept) |
| `af_teardown n dir` | yes | drop databases, unlink the site. Called before the worktree is removed; `dir` may not exist any more |
| `af_run n dir cmd…` | yes | run a command in the worktree's environment (DevForge: `forge run -C <rel>`; Node: `cd dir && PORT=… cmd`) |
| `af_test n dir [args]` | yes | run the tests against the worktree's own test database |
| `af_check_plan file` | yes | for one changed path (relative to the repo), print the checks it triggers, space-separated: `test`, `format`, `build`, `bash` |
| `af_format_check n dir files…` | no | the formatter in check mode on the changed files only (Pint `--test`, Prettier `--check`) |
| `af_build n dir` | no | production build |
| `af_site_url n` | no | URL of the worktree's site. Its presence installs the `verify` skill. Must also accept the literal `<n>` and return a pattern, used in docs and skills |
| `af_describe n dir` | no | extra lines printed after `crew wt create` (databases, port…) |

Optional variable: `AF_FORMAT_FIX`, the command (run through `af_run`) that fixes formatting; `crew check` shows it in its failure message.

`af_test`, `af_format_check` and `af_build` run with cwd = main folder; use `af_run` to run inside the worktree.

## What the adapter can use

From the kit's `lib.sh`: `AF_ROOT` (main folder), `AF_HOME` (the installed kit), every conf key (`SITE_NAME`, `INTEGRATION_BRANCH`…), and the helpers `die`, `warn`, `has_fn`, `wt_path n`.

Rules:

- **No side effects when sourced.** `install.sh` sources the adapter to see which functions it offers and calls `af_site_url '<n>'`. Run external commands lazily, inside functions.
- **Own conf keys** go in the header between `# Conf keys` and `# Sourced by`, one per line as `#   KEY=default  # comment`; `install.sh` copies them as comments into a new `.agflow.conf`. Read them with defaults: `PG_CONTAINER="${PG_CONTAINER:-postgres18dev}"`.
- **Isolation is the point.** Everything a worktree creates (database, site, port, cache) must be named after `n` so two tickets never share state, and `af_teardown` must remove all of it.
- A project can override any function in its `.agflow.conf`, which is sourced again after the adapter: `af_test() { local n="$1" dir="$2"; shift 2; af_run "$n" "$dir" make test "$@"; }`.

Add the matching rules for agents in `templates/rules/adapters/<name>.md` (how to run commands, tests, the site; `{{SITE_URL_PATTERN}}` is replaced) and, if it has a site, verify-skill notes in `templates/skills/verify/adapters/<name>.md` (e.g. how to create a temporary user).

## Skeleton

```bash
#!/usr/bin/env bash
# agflow stack adapter: <stack>.
#
# Conf keys (optional):
#   MY_KEY=default        # what it does
# Sourced by the kit's lib.sh; see docs/adapters.md for the contract.

MY_KEY="${MY_KEY:-default}"

af_run() { local n="$1" dir="$2"; shift 2; (cd "$dir" && "$@"); }
af_setup() { af_run "$1" "$2" make deps; }
af_teardown() { :; }
af_test() { local n="$1" dir="$2"; shift 2; af_run "$n" "$dir" make test "$@"; }
af_check_plan() {
    case "$1" in
        *.sh) echo bash ;;
        src/* | tests/*) echo test ;;
    esac
}
```

Test it with `tests/e2e-local.sh` as a model: a throwaway repo, `install.sh --yes`, `crew ticket take`, a broken change, `crew check`.
