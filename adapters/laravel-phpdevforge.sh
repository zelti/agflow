#!/usr/bin/env bash
# agents-flow stack adapter: Laravel served by PHP DevForge (forge), Postgres, Vite.
#
# Each worktree .worktrees/t<n> gets:
#   - its own site https://<SITE_NAME>-t<n>.<FORGE_DOMAIN> (forge link to its public/ folder);
#   - its own database <db>_t<n>, a copy of the main local one (pg_dump | psql in the container);
#   - its own empty test database <db>_t<n>_test (tests migrate it themselves);
#   - a .env copied from the main one with DB_DATABASE and APP_URL replaced.
#
# Details that cost time to find out:
#   - PHP, Composer, pnpm and Artisan are not on the host PATH: they run in the container with
#     `forge run -C <path>`, and -C takes the path RELATIVE to forge's projects_dir
#     (`forge status --json` → projects_dir).
#   - `forge link` needs an ABSOLUTE path pointing to public/.
#   - phpunit.xml only sets the test DB_DATABASE when it isn't already in the environment, so the
#     worktree's test database is passed with `env DB_DATABASE=…`.
#
# Conf keys (optional):
#   PG_CONTAINER=postgres18dev      # Postgres container (forge status lists the services)
#   FORGE_DOMAIN=phpforge.dev       # dev domain
#   LARAVEL_TEST_CMD="php artisan test --compact"
# Sourced by .agents-flow/lib.sh; see docs/adapters.md for the contract.

PG_CONTAINER="${PG_CONTAINER:-postgres18dev}"
FORGE_DOMAIN="${FORGE_DOMAIN:-phpforge.dev}"
LARAVEL_TEST_CMD="${LARAVEL_TEST_CMD:-php artisan test --compact}"
AF_FORMAT_FIX="${AF_FORMAT_FIX:-vendor/bin/pint --dirty --format agent}"

_lf_projects_dir() {
    if [[ -z "${_LF_PROJECTS_DIR:-}" ]]; then
        _LF_PROJECTS_DIR="$(forge status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["projects_dir"])')"
    fi
    echo "$_LF_PROJECTS_DIR"
}

# Path of the worktree relative to forge's projects dir (what forge run -C expects).
_lf_rel() { # dir
    local projects
    projects="$(_lf_projects_dir)"
    case "$1" in
        "$projects"/*) echo "${1#"$projects"/}" ;;
        *) echo "agents-flow: $1 is outside forge's projects dir ($projects)" >&2; return 1 ;;
    esac
}

_lf_env() { # key → value from the main .env
    grep -E "^$1=" "$AF_ROOT/.env" 2>/dev/null | tail -n 1 | cut -d= -f2- | sed -E 's/^"(.*)"$/\1/'
}

_lf_site() { echo "$SITE_NAME-t$1"; }
_lf_db() { echo "$(_lf_env DB_DATABASE)_t$1"; }
_lf_test_db() { echo "$(_lf_env DB_DATABASE)_t$1_test"; }
_lf_pg() { docker exec "$PG_CONTAINER" "$@"; }
_lf_uses_pg() { [[ "$(_lf_env DB_CONNECTION)" == pgsql ]]; }

_lf_pm() { # dir
    if [[ -f "$1/pnpm-lock.yaml" ]]; then echo pnpm
    elif [[ -f "$1/yarn.lock" ]]; then echo yarn
    else echo npm
    fi
}

af_run() { # n dir cmd…
    local dir="$2" rel
    shift 2
    rel="$(_lf_rel "$dir")" || return 1
    forge run -C "$rel" "$@"
}

af_setup() { # n dir
    local n="$1" dir="$2" pm user main_db
    if _lf_uses_pg; then
        user="$(_lf_env DB_USERNAME)"
        main_db="$(_lf_env DB_DATABASE)"
        _lf_pg dropdb -U "$user" --if-exists "$(_lf_db "$n")"
        _lf_pg dropdb -U "$user" --if-exists "$(_lf_test_db "$n")"
        _lf_pg createdb -U "$user" "$(_lf_db "$n")"
        _lf_pg sh -c "pg_dump -U '$user' '$main_db' | psql -q -U '$user' '$(_lf_db "$n")'" >/dev/null
        _lf_pg createdb -U "$user" "$(_lf_test_db "$n")"
    else
        echo "agents-flow: DB_CONNECTION is not pgsql; the worktree shares the main database." >&2
    fi
    if [[ -f "$AF_ROOT/.env" ]]; then
        sed "s/^DB_DATABASE=.*/DB_DATABASE=$(_lf_db "$n")/; s#^APP_URL=.*#APP_URL=$(af_site_url "$n")#" \
            "$AF_ROOT/.env" > "$dir/.env"
        _lf_uses_pg || sed -i "s/^DB_DATABASE=.*/DB_DATABASE=$(_lf_env DB_DATABASE)/" "$dir/.env"
    fi
    af_run "$n" "$dir" composer install -q --no-interaction || return 1
    if [[ -f "$dir/package.json" ]]; then
        pm="$(_lf_pm "$dir")"
        case "$pm" in
            pnpm) af_run "$n" "$dir" pnpm install --frozen-lockfile --silent ;;
            yarn) af_run "$n" "$dir" yarn install --frozen-lockfile --silent ;;
            npm) af_run "$n" "$dir" npm ci --silent ;;
        esac || return 1
        af_build "$n" "$dir" >/dev/null || return 1
    fi
    forge link "$dir/public" "$(_lf_site "$n")" >/dev/null
}

af_teardown() { # n dir
    local n="$1" user
    rm -f "$(_lf_projects_dir)/sites/$(_lf_site "$n")"
    if _lf_uses_pg; then
        user="$(_lf_env DB_USERNAME)"
        _lf_pg dropdb -U "$user" --if-exists "$(_lf_db "$n")"
        _lf_pg dropdb -U "$user" --if-exists "$(_lf_test_db "$n")"
    fi
}

af_test() { # n dir [args]
    local n="$1" dir="$2"
    shift 2
    if _lf_uses_pg; then
        # shellcheck disable=SC2086
        af_run "$n" "$dir" env DB_DATABASE="$(_lf_test_db "$n")" $LARAVEL_TEST_CMD "$@"
    else
        # shellcheck disable=SC2086
        af_run "$n" "$dir" $LARAVEL_TEST_CMD "$@"
    fi
}

af_format_check() { # n dir files…
    local n="$1" dir="$2"
    shift 2
    af_run "$n" "$dir" vendor/bin/pint --test "$@"
}

af_build() { # n dir
    [[ -f "$2/package.json" ]] || return 0
    af_run "$1" "$2" "$(_lf_pm "$2")" run build
}

af_site_url() { # n
    echo "https://$(_lf_site "$1").$FORGE_DOMAIN"
}

af_describe() { # n dir
    if _lf_uses_pg; then
        echo "DBs:     $(_lf_db "$1") and $(_lf_test_db "$1") (tests)"
    fi
}

af_check_plan() { # file
    local checks=()
    case "$1" in
        *.php) checks+=(test format) ;;
    esac
    case "$1" in
        resources/views/*) checks+=(test build) ;;
        app/* | bootstrap/* | config/* | database/* | routes/* | tests/* | composer.* | phpunit.xml) checks+=(test) ;;
        resources/* | vite.config.* | package.json | pnpm-lock.yaml | package-lock.json | tailwind.config.* | postcss.config.*) checks+=(build) ;;
    esac
    [[ "$1" == *.sh ]] && checks+=(bash)
    echo "${checks[@]}"
}
