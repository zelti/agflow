### Stack notes: Laravel on PHP DevForge

- PHP, Composer, pnpm and Artisan are **not on the host PATH**: they run in the container. For a ticket, always go through its worktree: `.agents-flow/flow wt run <n> <cmd…>` (it runs `forge run -C <worktree>` for you), e.g. `.agents-flow/flow wt run <n> php artisan migrate`, `.agents-flow/flow wt run <n> pnpm run build`, `.agents-flow/flow wt run <n> vendor/bin/pint --dirty --format agent`.
- Tests: `.agents-flow/flow wt test <n>` (accepts `--filter=...`). It uses the worktree's own test database.
- Don't use `forge run` without `-C` or `php artisan test` directly: they would act on the main folder or on the shared test database.
- Each worktree has its own site `{{SITE_URL_PATTERN}}` and its own databases: a copy of the local one and an empty test database. Their migrations and test data don't affect anyone else. New migrations reach the main local database only after the merge.
