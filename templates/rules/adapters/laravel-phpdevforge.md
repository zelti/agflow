### Stack notes: Laravel on PHP DevForge

- PHP, Composer, pnpm and Artisan are **not on the host PATH**: they run in the container. For a ticket, always go through its worktree: `.agflow/crew wt run <n> <cmd…>` (it runs `forge run -C <worktree>` for you), e.g. `.agflow/crew wt run <n> php artisan migrate`, `.agflow/crew wt run <n> pnpm run build`, `.agflow/crew wt run <n> vendor/bin/pint --dirty --format agent`.
- In Antigravity, `forge` and `docker` also run outside the terminal sandbox (they need Docker and `~/.local/bin`), each as its own command.
- Tests: `.agflow/crew wt test <n>` (accepts `--filter=...`). It uses the worktree's own test database.
- Don't use `forge run` without `-C` or `php artisan test` directly: they would act on the main folder or on the shared test database.
- Each worktree has its own site `{{SITE_URL_PATTERN}}` and its own databases: a copy of the local one and an empty test database. Their migrations and test data don't affect anyone else. New migrations reach the main local database only after the merge: `.agflow/crew sync` runs the pending ones. If one deletes data it runs none and lists them: ask the user, and use `--allow-data-loss` only if they say yes.
- Don't run `.agflow/crew wt publish` or `unpublish` (or `forge tunnel …`) yourself: publishing a worktree's site on the internet is the user's call, from agflow's panel. Check the site at its local address.

**Checking in the browser** (agflow-verify skill):
- To log into a protected area, create a temporary user in the worktree's database and delete it when done:
  - Create: `.agflow/crew wt run <n> php artisan tinker --execute 'App\Models\User::firstOrCreate(["email"=>"qa-temp@example.test"],["name"=>"QA Temp","password"=>bcrypt("qa-temp-pass-123")]);'`
  - Delete: `.agflow/crew wt run <n> php artisan tinker --execute 'App\Models\User::where("email","qa-temp@example.test")->delete();'`
