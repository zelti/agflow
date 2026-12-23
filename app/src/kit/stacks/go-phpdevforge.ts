// Go modules run by PHP DevForge's Go container (godev, DevForge 0.5.5+), no database. Go is not needed
// on the host: every command runs as `forge run --go -C <worktree> …`. The container sees one folder,
// forge's GO_PROJECTS_DIR (`forge go on <folder>`), at the same absolute path, so the project must live
// inside it; forge refuses a worktree outside it, and says so when Go is off.
//
// Each worktree gets its own port, GO_BASE_PORT + <n> (8100 + n by default), as PORT in the environment
// of every command run in it (and in the worktree's .env when the project has a git-ignored one). The
// container publishes no ports yet, so the program is not reachable from the browser until DevForge
// ships `forge app` and `forge proxy`.
//
// Conf keys: GO_BASE_PORT=8100, and the step commands (base.ts).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckKind, Output } from "../stack.ts";
import { BaseStack, exec, type Io, type Step } from "./base.ts";

// gofmt -l lists the files that need formatting but exits 0, so the check fails when it lists any.
// The changed files are appended after the trailing "gofmt" ($0 of the inner shell).
const GOFMT_CHECK = `sh -c 'out=$(gofmt -l "$@") || exit 1; [ -z "$out" ] || { printf "Needs gofmt:\\n%s\\n" "$out"; exit 1; }' gofmt`;

export class GoDevForgeStack extends BaseStack {
  readonly name = "go-phpdevforge";

  port(n: string): string {
    const base = Number(this.conf.values.GO_BASE_PORT || "8100");
    return /^\d+$/.test(n) ? String(base + Number(n)) : `<${base}+n>`;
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
    return this.step("build", n, dir, [], "quiet") === 0;
  }

  override test(n: string, dir: string, args: string[], out: Output = "inherit"): number {
    if (!this.command("test", dir)) {
      const line = "No go.mod in the worktree; nothing to test.\n";
      if (out === "inherit") process.stdout.write(line);
      return 0;
    }
    return super.test(n, dir, args, out);
  }

  teardown(): boolean {
    return true; // nothing outside the worktree folder
  }

  siteUrl(n: string): string {
    return `http://localhost:${this.port(n)}`;
  }

  describe(n: string): void {
    console.log(`Port:    ${this.port(n)} (PORT in the environment of .agflow/crew wt run ${n} …, which runs in DevForge's Go container)`);
    console.log("Browser: not yet: DevForge's Go container publishes no ports until forge app/proxy ship");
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
