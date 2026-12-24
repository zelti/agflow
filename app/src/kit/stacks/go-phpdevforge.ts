// Go modules run by PHP DevForge's Go container (godev, DevForge 0.6.0+), no database. Go is not needed
// on the host: every command runs as `forge run --go -C <worktree> …`. The container sees one folder,
// forge's GO_PROJECTS_DIR (`forge go on <folder>`), at the same absolute path, so the project must live
// inside it; forge refuses a worktree outside it, and says so when Go is off.
//
// Each worktree gets its own port, GO_BASE_PORT + <n> (8100 + n by default), as PORT in the environment
// of every command run in it (and in the worktree's .env when the project has a git-ignored one).
//
// setup starts the worktree's program as a forge app, `<SITE_NAME>-t<n>`, served at
// https://<SITE_NAME>-t<n>.<FORGE_DOMAIN>: `forge app start <name> --type go --port <port> -C <worktree>
// [--main <GO_MAIN>]`. forge keeps those options with the app, so a later `forge app start <name>`
// rebuilds and restarts it after a code change (and leaves the old one serving when the build fails).
// A project that is not a server (or has several cmd/ and no GO_MAIN) only gets a warning: the
// worktree is still made. teardown removes the app (`forge app rm`, exit 0 when there is none).
//
// The main folder (develop) gets its own app too, `<SITE_NAME>` on GO_BASE_PORT + 0, served at
// https://<SITE_NAME>.<FORGE_DOMAIN>: `crew sync` starts or rebuilds it after pulling (afterSync), unless
// the conf sets DEVELOP_SITE=false ("developSite": false, for a project that is not a server).
//
// Conf keys: GO_BASE_PORT=8100, DEVELOP_SITE, GO_MAIN (the main package, e.g. ./cmd/app; forge's default is ., or
// the only ./cmd/*), FORGE_DOMAIN=phpforge.dev, and the step commands (base.ts).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { CheckKind, Output } from "../stack.ts";
import type { AfterSync } from "../../shared/sync.ts";
import { BaseStack, exec, type Io, type Step } from "./base.ts";

// gofmt -l lists the files that need formatting but exits 0, so the check fails when it lists any.
// The changed files are appended after the trailing "gofmt" ($0 of the inner shell).
const GOFMT_CHECK = `sh -c 'out=$(gofmt -l "$@") || exit 1; [ -z "$out" ] || { printf "Needs gofmt:\\n%s\\n" "$out"; exit 1; }' gofmt`;

export class GoDevForgeStack extends BaseStack {
  readonly name = "go-phpdevforge";
  protected readonly depFiles = /(^|\/)go\.(mod|sum)$/;

  port(n: string): string {
    const base = Number(this.conf.values.GO_BASE_PORT || "8100");
    return /^\d+$/.test(n) ? String(base + Number(n)) : `<${base}+n>`;
  }

  /** The worktree's forge app, which is also its site's name. */
  app(n: string): string {
    return `${this.conf.values.SITE_NAME || basename(this.conf.root)}-t${n}`;
  }

  /** `forge app start` for the worktree (or, as n "0", the main folder), with every option, so it can be rerun as is. */
  appStart(n: string, dir: string): string[] {
    const main = this.conf.values.GO_MAIN?.trim();
    const name = n === BaseStack.MAIN ? this.developApp() : this.app(n);
    return ["forge", "app", "start", name, "--type", "go", "--port", this.port(n), "-C", dir, ...(main ? ["--main", main] : [])];
  }

  /** The main folder's forge app: the develop site. */
  developApp(): string {
    return this.conf.values.SITE_NAME || basename(this.conf.root);
  }

  /** Whether the project keeps a develop site (DEVELOP_SITE not false). */
  hasDevelopSite(): boolean {
    return !/^(false|0|no|off)$/i.test(this.conf.values.DEVELOP_SITE?.trim() ?? "");
  }

  /** Install and build, then rebuild and restart the develop site. */
  override afterSync(dir: string, changed: string[], rebuild: boolean): AfterSync {
    const built = super.afterSync(dir, changed, rebuild);
    const site = this.mainSiteUrl();
    if (!built.ok || !site) return built;
    if (exec(this.appStart(BaseStack.MAIN, dir), { cwd: this.conf.root, env: this.env, io: "inherit" }) !== 0) {
      process.stderr.write(
        `agflow: the develop site (forge app ${this.developApp()}) did not start. A project that is not a server can turn it off with "developSite": false in .agflow.json.\n`,
      );
      return { ok: false, stop: "site", site };
    }
    return { ok: true, site };
  }

  protected defaultCommand(step: Step, dir: string): string | undefined {
    const mod = existsSync(join(dir, "go.mod"));
    switch (step) {
      case "install":
        return mod ? "go mod download" : undefined;
      case "build":
        return mod ? "go build ./..." : undefined;
      case "test":
        // Extra args go to go test (flags may follow the package pattern).
        return mod ? "go vet ./... && go test ./..." : undefined;
      case "formatCheck":
        return GOFMT_CHECK;
      case "formatFix":
        return "gofmt -w .";
    }
  }

  protected execIn(n: string, dir: string, argv: string[], io: Io): number {
    if (!existsSync(dir)) {
      process.stderr.write(`No worktree at ${dir}\n`);
      return 1;
    }
    // docker exec passes no host environment, so PORT goes in through env(1) inside the container.
    return exec(["forge", "run", "--go", "-C", dir, "env", `PORT=${this.port(n)}`, ...argv], { cwd: this.conf.root, env: this.env, io });
  }

  setup(n: string, dir: string): boolean {
    // Only when the project has its own (git-ignored) .env; otherwise PORT comes from the environment.
    const mainEnv = join(this.conf.root, ".env");
    if (existsSync(mainEnv) && spawnSync("git", ["-C", dir, "check-ignore", "-q", ".env"]).status === 0) {
      const lines = readFileSync(mainEnv, "utf8").split("\n").filter((l) => l && !l.startsWith("PORT="));
      writeFileSync(join(dir, ".env"), `${[...lines, `PORT=${this.port(n)}`].join("\n")}\n`);
    }
    if (this.step("install", n, dir, [], "inherit") !== 0) return false;
    if (this.step("build", n, dir, [], "quiet") !== 0) return false;
    if (exec(this.appStart(n, dir), { cwd: this.conf.root, env: this.env, io: "inherit" }) !== 0) {
      process.stderr.write(
        `agflow: the worktree's program did not start as a forge app, so it has no site (a program that is not a server, or several cmd/ and no "goMain" in .agflow.json?). Start it by hand: ${this.appStart(n, dir).join(" ")}\n`,
      );
    }
    return true;
  }

  override test(n: string, dir: string, args: string[], out: Output = "inherit"): number {
    if (!this.command("test", dir)) {
      const line = "No go.mod in the worktree; nothing to test.\n";
      if (out === "inherit") process.stdout.write(line);
      return 0;
    }
    return super.test(n, dir, args, out);
  }

  start(n: string, dir: string): boolean {
    if (this.step("build", n, dir, [], "inherit") !== 0) return false;
    return exec(this.appStart(n, dir), { cwd: this.conf.root, env: this.env, io: "inherit" }) === 0;
  }

  teardown(n: string): boolean {
    return exec(["forge", "app", "rm", this.app(n)], { cwd: this.conf.root, env: this.env, io: "inherit" }) === 0;
  }

  mainSiteUrl(): string | undefined {
    return this.hasDevelopSite() ? `https://${this.developApp()}.${this.conf.values.FORGE_DOMAIN || "phpforge.dev"}` : undefined;
  }

  siteUrl(n: string): string {
    return `https://${this.app(n)}.${this.conf.values.FORGE_DOMAIN || "phpforge.dev"}`;
  }

  describe(n: string, dir: string): void {
    console.log(`Port:    ${this.port(n)} (PORT in the environment of .agflow/crew wt run ${n} …, which runs in DevForge's Go container)`);
    console.log(`App:     ${this.app(n)} (forge app; after changing code: .agflow/crew wt setup ${n}, or ${this.appStart(n, dir).join(" ")})`);
    console.log(`Logs:    forge app logs ${this.app(n)}`);
  }

  checkPlanOf(file: string): CheckKind[] {
    if (file.endsWith(".sh")) return ["bash"];
    if (file === "go.mod" || file === "go.sum") return ["test", "build"];
    if (file.endsWith("_test.go")) return ["test", "format"];
    if (/(^|\/)testdata\//.test(file)) return ["test"];
    if (file.endsWith(".go")) return ["test", "build", "format"];
    // Files that are usually go:embed'ed into the binary (templates, static assets, SQL).
    if (/\.(html|tmpl|gohtml|css|js|sql)$/.test(file)) return ["test", "build"];
    return [];
  }
}
