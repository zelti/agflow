// Laravel served by PHP DevForge (forge), Postgres, Vite. Each worktree .worktrees/t<n> gets:
//   - its own site https://<SITE_NAME>-t<n>.<FORGE_DOMAIN> (forge link to its public/ folder);
//   - its own database <db>_t<n>, a copy of the main local one (pg_dump | psql in the container);
//   - its own empty test database <db>_t<n>_test (tests migrate it themselves);
//   - a .env copied from the main one with DB_DATABASE and APP_URL replaced.
//
// Details that cost time to find out:
//   - PHP, Composer, pnpm and Artisan are not on the host PATH: they run in the container with
//     `forge run -C <path>`, and -C takes the path RELATIVE to forge's projects_dir
//     (`forge status --json` → projects_dir).
//   - `forge link` needs an ABSOLUTE path pointing to public/.
//   - phpunit.xml only sets the test DB_DATABASE when it isn't already in the environment, so the
//     worktree's test database is passed with `env DB_DATABASE=…`.
//
// Conf keys: PG_CONTAINER=postgres18dev, FORGE_DOMAIN=phpforge.dev, TUNNEL_HOST (see below), and the step
// commands (base.ts; LARAVEL_TEST_CMD from before 2.7 still sets the test command).
//
// Public preview (kit 2.10, PHP DevForge 0.5.3+): with TUNNEL_HOST set, e.g. "drhidraulica-t<n>.example.com",
// `crew wt publish <n>` runs `forge tunnel add <site> <host> --protect`: the worktree's site behind the password
// the user set once with `forge tunnel auth set --basic <user>` (agflow never sees it). Without that password
// forge refuses and nothing is published open. teardown takes it off the tunnel with `forge tunnel rm <site>`,
// which also deletes its DNS record. The tunnel is named after the linked site (<site>-t<n>), not the folder
// (t<n>), so two projects' t72 never meet.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { CheckKind } from "../stack.ts";
import type { AfterSync, Migrated } from "../../shared/sync.ts";
import { BaseStack, exec, type Io, type Step } from "./base.ts";

/**
 * Whether a migration deletes a table, a column or rows when it runs. Read from its code, without down():
 * dropping an index or a key loses nothing.
 */
export function deletesData(php: string): boolean {
  const code = php.replace(/\/\*[\s\S]*?\*\/|^\s*(?:\/\/|#(?!\[)).*$/gm, "");
  const down = /\bfunction\s+down\s*\(/.exec(code);
  let up = code;
  if (down) {
    // Up to the next method, if there is one: helpers may sit below down().
    const rest = code.slice(down.index + down[0].length);
    const next = /\bfunction\s+\w+\s*\(/.exec(rest);
    up = code.slice(0, down.index) + (next ? rest.slice(next.index) : "");
  }
  return (
    /(?:->|::)(?:drop|dropIfExists|dropAllTables|dropColumns?|dropColumnIfExists|removeColumn|dropConstrainedForeignId\w*|dropSoftDeletes\w*|dropTimestamps\w*|dropMorphs|dropRememberToken|dropDatabaseIfExists|delete|deleteQuietly|forceDelete|destroy|truncate)\s*\(/i.test(up) ||
    /\bdrop\s+(?:table|column|schema|database)\b|\bdelete\s+from\b|\btruncate\b|\balter\s+table\b[^;]*\bdrop\s+(?!constraint|index|key|foreign|primary|default|not\b|identity|expression)/i.test(up)
  );
}

export class LaravelDevForgeStack extends BaseStack {
  readonly name = "laravel-phpdevforge";
  protected readonly depFiles = /(^|\/)(composer\.(json|lock)|package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;
  private projectsDirCache?: string;

  private get pgContainer(): string {
    return this.conf.values.PG_CONTAINER || "postgres18dev";
  }

  private get domain(): string {
    return this.conf.values.FORGE_DOMAIN || "phpforge.dev";
  }

  private site(n: string): string {
    return `${this.conf.values.SITE_NAME || basename(this.conf.root)}-t${n}`;
  }

  /** A key of the main .env (quotes removed), or "". */
  private mainEnv(key: string): string {
    try {
      const lines = readFileSync(join(this.conf.root, ".env"), "utf8").split("\n").filter((l) => l.startsWith(`${key}=`));
      return (lines.at(-1)?.slice(key.length + 1) ?? "").replace(/^"(.*)"$/, "$1");
    } catch {
      return "";
    }
  }

  private usesPg(): boolean {
    return this.mainEnv("DB_CONNECTION") === "pgsql";
  }

  private db(n: string): string {
    return `${this.mainEnv("DB_DATABASE")}_t${n}`;
  }

  private testDb(n: string): string {
    return `${this.mainEnv("DB_DATABASE")}_t${n}_test`;
  }

  private projectsDir(): string | undefined {
    if (this.projectsDirCache) return this.projectsDirCache;
    const res = spawnSync("forge", ["status", "--json"], { encoding: "utf8", env: this.env });
    try {
      this.projectsDirCache = (JSON.parse(res.stdout) as { projects_dir: string }).projects_dir;
    } catch {
      process.stderr.write(`agflow: could not read forge's projects_dir (forge status --json)${res.stderr ? `: ${res.stderr.trim()}` : ""}\n`);
    }
    return this.projectsDirCache;
  }

  private pg(args: string[], io: Io = "inherit"): number {
    return exec(["docker", "exec", this.pgContainer, ...args], { cwd: this.conf.root, env: this.env, io });
  }

  private pm(dir: string): string {
    if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
    if (existsSync(join(dir, "yarn.lock"))) return "yarn";
    return "npm";
  }

  protected defaultCommand(step: Step, dir: string): string | undefined {
    const hasPackage = existsSync(join(dir, "package.json"));
    const pm = this.pm(dir);
    switch (step) {
      case "install": {
        const js = pm === "npm" ? "npm ci --silent" : `${pm} install --frozen-lockfile --silent`;
        return `composer install -q --no-interaction${hasPackage ? ` && ${js}` : ""}`;
      }
      case "build":
        return hasPackage ? `${pm} run build` : undefined;
      case "test":
        return this.conf.values.LARAVEL_TEST_CMD || "php artisan test --compact";
      case "formatCheck":
        return "vendor/bin/pint --test";
      case "formatFix":
        return this.conf.values.AF_FORMAT_FIX || "vendor/bin/pint --dirty --format agent";
    }
  }

  protected execIn(_n: string, dir: string, argv: string[], io: Io): number {
    const projects = this.projectsDir();
    if (!projects) return 1;
    if (!dir.startsWith(`${projects}/`)) {
      process.stderr.write(`agflow: ${dir} is outside forge's projects dir (${projects})\n`);
      return 1;
    }
    return exec(["forge", "run", "-C", dir.slice(projects.length + 1), ...argv], { cwd: this.conf.root, env: this.env, io });
  }

  override test(n: string, dir: string, args: string[], out: Io = "inherit"): number {
    return this.step("test", n, dir, args, out, this.usesPg() ? { DB_DATABASE: this.testDb(n) } : {});
  }

  setup(n: string, dir: string): boolean {
    if (this.usesPg()) {
      const user = this.mainEnv("DB_USERNAME");
      const main = this.mainEnv("DB_DATABASE");
      this.pg(["dropdb", "-U", user, "--if-exists", this.db(n)]);
      this.pg(["dropdb", "-U", user, "--if-exists", this.testDb(n)]);
      this.pg(["createdb", "-U", user, this.db(n)]);
      this.pg(["sh", "-c", `pg_dump -U '${user}' '${main}' | psql -q -U '${user}' '${this.db(n)}'`], "quiet");
      this.pg(["createdb", "-U", user, this.testDb(n)]);
    } else {
      process.stderr.write("agflow: DB_CONNECTION is not pgsql; the worktree shares the main database.\n");
    }
    const mainEnv = join(this.conf.root, ".env");
    if (existsSync(mainEnv)) {
      const dbName = this.usesPg() ? this.db(n) : this.mainEnv("DB_DATABASE");
      const env = readFileSync(mainEnv, "utf8")
        .replace(/^DB_DATABASE=.*$/m, `DB_DATABASE=${dbName}`)
        .replace(/^APP_URL=.*$/m, `APP_URL=${this.siteUrl(n)}`);
      writeFileSync(join(dir, ".env"), env);
    }
    if (this.step("install", n, dir, [], "inherit") !== 0) return false;
    if (this.step("build", n, dir, [], "quiet") !== 0) return false;
    return exec(["forge", "link", join(dir, "public"), this.site(n)], { cwd: this.conf.root, env: this.env, io: "quiet" }) === 0;
  }

  teardown(n: string): boolean {
    const projects = this.projectsDir();
    if (!projects) return false;
    // A tunnel left behind would point at a deleted site and keep its DNS record: take it off first. A failure
    // there does not stop the rest; `forge tunnel dns prune` cleans what is left.
    if (this.published(n) && !this.unpublish(n)) {
      process.stderr.write(`agflow: could not take ${this.site(n)} off the tunnel; run: forge tunnel rm ${this.site(n)} (or forge tunnel dns prune)\n`);
    }
    rmSync(join(projects, "sites", this.site(n)), { force: true });
    if (this.usesPg()) {
      const user = this.mainEnv("DB_USERNAME");
      if (this.pg(["dropdb", "-U", user, "--if-exists", this.db(n)]) !== 0) return false;
      if (this.pg(["dropdb", "-U", user, "--if-exists", this.testDb(n)]) !== 0) return false;
    }
    return true;
  }

  override afterSync(dir: string, changed: string[], rebuild: boolean): AfterSync {
    return { ...super.afterSync(dir, changed, rebuild), site: this.mainSiteUrl() };
  }

  migrate(dir: string, allowLoss: boolean): Migrated {
    if (!existsSync(join(dir, "artisan"))) return { ok: true };
    const status = this.capture(dir, ["php", "artisan", "migrate:status", "--pending", "--no-interaction", "--no-ansi"]);
    if (status.code !== 0) {
      process.stderr.write(status.text);
      return { ok: false, stop: "migrate" };
    }
    // "  2026_12_22_120000_add_country ........ Pending"
    const pending = [...status.text.matchAll(/^\s*(\S+)[\s.]+Pending\s*$/gm)].map((m) => m[1]!);
    if (!pending.length) return { ok: true };
    if (!this.localDatabase()) return { ok: true, left: pending.length };
    if (!allowLoss) {
      const risky = pending.filter((name) => {
        const file = join(dir, "database/migrations", `${name}.php`);
        // A package's own migration is not in that folder: it cannot be read here, so the user decides.
        return !existsSync(file) || deletesData(readFileSync(file, "utf8"));
      });
      if (risky.length) return { ok: false, stop: "data", risky };
    }
    // Without --force, Laravel itself refuses when the app is in production.
    if (this.execIn(BaseStack.MAIN, dir, ["php", "artisan", "migrate", "--no-interaction"], "inherit") !== 0) return { ok: false, stop: "migrate" };
    return { ok: true, ran: pending.length };
  }

  /** Whether the main .env points at a database of this machine: only that one is migrated. */
  private localDatabase(): boolean {
    if (!["local", "development", "dev"].includes(this.mainEnv("APP_ENV"))) return false;
    const url = this.mainEnv("DB_URL") || this.mainEnv("DATABASE_URL");
    if (this.mainEnv("DB_CONNECTION") === "sqlite" && !url) return true;
    let host = this.mainEnv("DB_HOST");
    if (url) {
      try {
        host = new URL(url).hostname;
      } catch {
        return false;
      }
    }
    // A container's name has no dots.
    return host === "" || host === "127.0.0.1" || host === "::1" || host === "host.docker.internal" || /^[\w-]+$/.test(host);
  }

  private capture(dir: string, argv: string[]): { code: number; text: string } {
    const tmp = mkdtempSync(join(tmpdir(), "agflow-"));
    try {
      const log = join(tmp, "out");
      const code = this.execIn(BaseStack.MAIN, dir, argv, { log });
      return { code, text: readFileSync(log, "utf8") };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  mainSiteUrl(): string {
    return `https://${this.conf.values.SITE_NAME || basename(this.conf.root)}.${this.domain}`;
  }

  siteUrl(n: string): string {
    return `https://${this.site(n)}.${this.domain}`;
  }

  /** DevForge serves the worktree's folder as it is: nothing to start. */
  start(): boolean {
    return true;
  }

  publicUrl(n: string): string | undefined {
    const pattern = this.conf.values.TUNNEL_HOST?.trim();
    return pattern ? `https://${pattern.replaceAll("<n>", n)}` : undefined;
  }

  published(n: string): boolean {
    const res = spawnSync("forge", ["tunnel", "status", "--json"], { cwd: this.conf.root, env: this.env, encoding: "utf8", timeout: 30_000 });
    if (res.status !== 0) return false;
    try {
      const sites = (JSON.parse(res.stdout) as { sites?: { name?: string }[] }).sites ?? [];
      return sites.some((site) => site.name === this.site(n));
    } catch {
      return false;
    }
  }

  publish(n: string): boolean {
    const url = this.publicUrl(n);
    if (!url) {
      process.stderr.write('agflow: no public address for worktrees: set "tunnelHost" in .agflow.json, e.g. "mysite-t<n>.example.com".\n');
      return false;
    }
    return exec(["forge", "tunnel", "add", this.site(n), new URL(url).host, "--protect"], { cwd: this.conf.root, env: this.env, io: "inherit" }) === 0;
  }

  unpublish(n: string): boolean {
    return exec(["forge", "tunnel", "rm", this.site(n)], { cwd: this.conf.root, env: this.env, io: "inherit" }) === 0;
  }

  describe(n: string): void {
    if (this.usesPg()) console.log(`DBs:     ${this.db(n)} and ${this.testDb(n)} (tests)`);
  }

  checkPlanOf(file: string): CheckKind[] {
    const checks: CheckKind[] = [];
    if (file.endsWith(".php")) checks.push("test", "format");
    if (file.startsWith("resources/views/")) checks.push("test", "build");
    else if (/^(app|bootstrap|config|database|routes|tests)\//.test(file) || /^composer\./.test(file) || file === "phpunit.xml") {
      checks.push("test");
    } else if (
      file.startsWith("resources/") ||
      /^(vite|tailwind|postcss)\.config\./.test(file) ||
      ["package.json", "pnpm-lock.yaml", "package-lock.json"].includes(file)
    ) {
      checks.push("build");
    }
    if (file.endsWith(".sh")) checks.push("bash");
    return checks;
  }
}
