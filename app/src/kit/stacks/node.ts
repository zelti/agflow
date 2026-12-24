// Node.js with pnpm, npm or yarn, no database. Each worktree gets its own port,
// NODE_BASE_PORT + <n> (3000 + n by default): PORT in the worktree's .env (copied from the main .env
// when there is one) and in the environment of every command run in it, so
// `crew wt run <n> pnpm run dev` serves the worktree on its own port.
//
// Conf keys: NODE_BASE_PORT=3000, NODE_PM (forces pnpm|npm|yarn; detected from the lockfile
// otherwise), NODE_TEST_SCRIPT=test, NODE_BUILD_SCRIPT=build, and the step commands (base.ts).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckKind, Output } from "../stack.ts";
import { BaseStack, exec, type Io, type Step } from "./base.ts";

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function pkg(dir: string): PackageJson | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as PackageJson;
  } catch {
    return undefined;
  }
}

const onPath = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" }).status === 0;

export class NodeStack extends BaseStack {
  readonly name = "node";
  protected readonly depFiles = /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/;

  private key(name: string, fallback: string): string {
    return this.conf.values[name] || fallback;
  }

  port(n: string): string {
    const base = Number(this.key("NODE_BASE_PORT", "3000"));
    return /^\d+$/.test(n) ? String(base + Number(n)) : `<${base}+n>`;
  }

  pm(dir: string): string {
    if (this.conf.values.NODE_PM) return this.conf.values.NODE_PM;
    if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
    if (existsSync(join(dir, "yarn.lock"))) return "yarn";
    if (existsSync(join(dir, "package-lock.json"))) return "npm";
    return onPath("pnpm") ? "pnpm" : "npm";
  }

  protected defaultCommand(step: Step, dir: string): string | undefined {
    const p = pkg(dir);
    const pm = this.pm(dir);
    const testScript = this.key("NODE_TEST_SCRIPT", "test");
    const buildScript = this.key("NODE_BUILD_SCRIPT", "build");
    switch (step) {
      case "install": {
        if (!p || !(Object.keys(p.dependencies ?? {}).length || Object.keys(p.devDependencies ?? {}).length)) return undefined;
        if (pm === "npm") return existsSync(join(dir, "package-lock.json")) ? "npm ci --silent" : "npm install --silent";
        return `${pm} install --frozen-lockfile --silent`;
      }
      case "build":
        return p?.scripts?.[buildScript] !== undefined ? `${pm} run ${buildScript}` : undefined;
      case "test":
        return p?.scripts?.[testScript] !== undefined ? `${pm} run ${testScript}` : undefined;
      case "formatCheck":
        return p?.dependencies?.prettier || p?.devDependencies?.prettier
          ? "npx --no-install prettier --check --ignore-unknown"
          : undefined;
      case "formatFix":
        return this.conf.values.AF_FORMAT_FIX || "npx prettier --write .";
    }
  }

  protected execIn(n: string, dir: string, argv: string[], io: Io): number {
    if (!existsSync(dir)) {
      process.stderr.write(`No worktree at ${dir}\n`);
      return 1;
    }
    return exec(argv, { cwd: dir, env: { ...this.env, PORT: this.port(n) }, io });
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
      const line = `No '${this.key("NODE_TEST_SCRIPT", "test")}' script in package.json; nothing to test.\n`;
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

  describe(n: string, dir: string): void {
    console.log(`Port:    ${this.port(n)} (start the dev server with: .agflow/crew wt run ${n} ${this.pm(dir)} run dev)`);
  }

  checkPlanOf(file: string): CheckKind[] {
    const base = file.split("/").pop() ?? file;
    if (file.endsWith(".sh")) return ["bash"];
    if (["package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock"].includes(file)) return ["test", "build"];
    if (/\.(test|spec)\./.test(base) || /^(test|tests|__tests__)\//.test(file)) return ["test", "format"];
    if (/\.(js|mjs|cjs|jsx|ts|tsx|vue|svelte)$/.test(file)) return ["test", "build", "format"];
    if (/\.(css|scss|html)$/.test(file) || file.startsWith("public/") || /^vite\.config\./.test(file) || /^tsconfig.*\.json$/.test(file)) {
      return ["build", "format"];
    }
    if (/\.(json|md|yml|yaml)$/.test(file)) return ["format"];
    return [];
  }
}
