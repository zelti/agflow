import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { loadConf } from "../src/kit/conf.ts";
import { stackFor } from "../src/kit/stacks/index.ts";
import type { GoDevForgeStack } from "../src/kit/stacks/go-phpdevforge.ts";
import { deletesData, type LaravelDevForgeStack } from "../src/kit/stacks/laravel-phpdevforge.ts";
import type { NodeStack } from "../src/kit/stacks/node.ts";

const PATH = process.env.PATH;
afterEach(() => {
  process.env.PATH = PATH;
});

function project(conf: string): string {
  const root = mkdtempSync(join(tmpdir(), "agflow-stack-"));
  writeFileSync(join(root, ".agflow.conf"), conf);
  return root;
}

describe("node", () => {
  test("defaults from package.json, and every step's command can be replaced from the conf", () => {
    const root = project("ADAPTER=node\nNODE_PM=pnpm\n");
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "x", build: "y" }, devDependencies: { prettier: "1" } }));
    const stack = stackFor(loadConf(root)) as NodeStack;
    expect(stack.command("install", root)).toBe("pnpm install --frozen-lockfile --silent");
    expect(stack.command("test", root)).toBe("pnpm run test");
    expect(stack.command("formatCheck", root)).toBe("npx --no-install prettier --check --ignore-unknown");
    expect(stack.siteUrl("4")).toBe("http://localhost:3004");

    const custom = stackFor(loadConf(project('ADAPTER=node\nTEST_CMD="make test"\nBUILD_CMD=\n'))) as NodeStack;
    expect(custom.command("test", root)).toBe("make test");
    expect(custom.command("build", root)).toBeUndefined();
  });

  test("tests run in the worktree with its PORT and the extra args", () => {
    const root = project("ADAPTER=node\nTEST_CMD='echo \"$PORT\" >out.txt; echo'\n");
    const stack = stackFor(loadConf(root));
    expect(stack.test("5", root, ["a b"], { log: join(root, "log") })).toBe(0);
    expect(readFileSync(join(root, "out.txt"), "utf8")).toBe("3005\n");
    expect(readFileSync(join(root, "log"), "utf8")).toBe("a b\n");
  });

  test("check plan, as the bash adapter had it", () => {
    const stack = stackFor(loadConf(project("ADAPTER=node\n")));
    expect([...stack.checkPlan(["a.sh", "package.json", "src/x.test.ts", "src/x.ts", "a.css", "README.md", "LICENSE"])]).toEqual([
      ["a.sh", ["bash"]],
      ["package.json", ["test", "build"]],
      ["src/x.test.ts", ["test", "format"]],
      ["src/x.ts", ["test", "build", "format"]],
      ["a.css", ["build", "format"]],
      ["README.md", ["format"]],
      ["LICENSE", []],
    ]);
  });
});

// Fake forge: logs its argv; `forge run --go -C <dir> <cmd…>` runs the command in <dir>; `forge app …`
// exits with appExit.
function fakeForge(root: string, appExit = 0): string {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "forge"),
    `#!/bin/sh\necho "$*" >>"${join(root, "forge.log")}"\n[ "$1" = app ] && exit ${appExit}\n[ "$1 $2 $3" = "run --go -C" ] || exit 9\ncd "$4" || exit 8\nshift 4\nexec "$@"\n`,
  );
  chmodSync(join(bin, "forge"), 0o755);
  process.env.PATH = `${bin}:${PATH}`;
  return bin;
}

describe("go-phpdevforge", () => {
  test("defaults need a go.mod, and every step's command can be replaced from the conf", () => {
    const root = project("ADAPTER=go-phpdevforge\n");
    const stack = stackFor(loadConf(root)) as GoDevForgeStack;
    expect(stack.command("test", root)).toBeUndefined();
    writeFileSync(join(root, "go.mod"), "module example.com/x\n\ngo 1.22\n");
    expect(stack.command("install", root)).toBe("go mod download");
    expect(stack.command("build", root)).toBe("go build ./...");
    expect(stack.command("test", root)).toBe("go vet ./... && go test ./...");
    expect(stack.formatFix).toBe("gofmt -w .");
    expect(stack.siteUrl("4")).toBe(`https://${basename(root)}-t4.phpforge.dev`);
    expect(stack.siteUrl("<n>")).toBe(`https://${basename(root)}-t<n>.phpforge.dev`);

    const custom = stackFor(loadConf(project('ADAPTER=go-phpdevforge\nGO_BASE_PORT=9000\nTEST_CMD="make test"\nBUILD_CMD=\n'))) as GoDevForgeStack;
    expect(custom.command("test", root)).toBe("make test");
    expect(custom.command("build", root)).toBeUndefined();
    expect(custom.port("2")).toBe("9002");
  });

  test("tests run through forge run --go in the worktree, with its PORT and the extra args", () => {
    const root = project("ADAPTER=go-phpdevforge\nTEST_CMD='echo \"$PORT\" >out.txt; echo'\n");
    fakeForge(root);
    const stack = stackFor(loadConf(root), process.env);
    expect(stack.test("5", root, ["-run", "X"], { log: join(root, "log") })).toBe(0);
    expect(readFileSync(join(root, "out.txt"), "utf8")).toBe("8105\n");
    expect(readFileSync(join(root, "log"), "utf8")).toBe("-run X\n");
    expect(readFileSync(join(root, "forge.log"), "utf8")).toStartWith(`run --go -C ${root} env PORT=8105 sh -c `);
  });

  test("setup starts the worktree's forge app, a failed start only warns, and teardown removes it", () => {
    const root = project('ADAPTER=go-phpdevforge\nSITE_NAME=shop\nGO_MAIN=./cmd/web\nINSTALL_CMD=true\nBUILD_CMD=true\n');
    fakeForge(root);
    const stack = stackFor(loadConf(root), process.env);
    expect(stack.setup("3", root)).toBe(true);
    expect(stack.teardown("3", root)).toBe(true);
    const calls = readFileSync(join(root, "forge.log"), "utf8").split("\n").filter((l) => l.startsWith("app "));
    expect(calls).toEqual([`app start shop-t3 --type go --port 8103 -C ${root} --main ./cmd/web`, "app rm shop-t3"]);
    expect(stack.siteUrl!("3")).toBe("https://shop-t3.phpforge.dev");

    const failing = project("ADAPTER=go-phpdevforge\nINSTALL_CMD=true\nBUILD_CMD=true\n");
    fakeForge(failing, 1);
    expect(stackFor(loadConf(failing), process.env).setup("1", failing)).toBe(true);
    expect(readFileSync(join(failing, "forge.log"), "utf8")).toContain(`app start ${basename(failing)}-t1 --type go --port 8101 -C ${failing}\n`);
  });

  test("after a sync: install only when go.mod or go.sum changed, build, then the develop site", () => {
    const root = project("ADAPTER=go-phpdevforge\nSITE_NAME=shop\nINSTALL_CMD='echo i >>steps'\nBUILD_CMD='echo b >>steps'\n");
    fakeForge(root);
    const stack = stackFor(loadConf(root), process.env);
    expect(stack.afterSync!(root, ["main.go"], false)).toEqual({ ok: true, site: "https://shop.phpforge.dev" });
    expect(stack.afterSync!(root, ["go.sum"], false).ok).toBe(true);
    expect(stack.mainSiteUrl!()).toBe("https://shop.phpforge.dev");
    expect(readFileSync(join(root, "steps"), "utf8")).toBe("b\ni\nb\n");
    const apps = readFileSync(join(root, "forge.log"), "utf8").split("\n").filter((l) => l.startsWith("app "));
    expect(apps).toEqual([`app start shop --type go --port 8100 -C ${root}`, `app start shop --type go --port 8100 -C ${root}`]);

    const failing = project("ADAPTER=go-phpdevforge\nSITE_NAME=shop\nINSTALL_CMD=true\nBUILD_CMD=true\n");
    fakeForge(failing, 1);
    expect(stackFor(loadConf(failing), process.env).afterSync!(failing, [], true)).toEqual({ ok: false, stop: "site", site: "https://shop.phpforge.dev" });
    // A failed build stops before the site; a project that is not a server has no develop site.
    const broken = project("ADAPTER=go-phpdevforge\nINSTALL_CMD=true\nBUILD_CMD=false\n");
    fakeForge(broken);
    expect(stackFor(loadConf(broken), process.env).afterSync!(broken, [], true)).toEqual({ ok: false, stop: "build" });
    const off = project("ADAPTER=go-phpdevforge\nDEVELOP_SITE=false\nINSTALL_CMD=true\nBUILD_CMD=true\n");
    fakeForge(off);
    expect(stackFor(loadConf(off), process.env).afterSync!(off, [], true)).toEqual({ ok: true });
    expect(stackFor(loadConf(off), process.env).mainSiteUrl!()).toBeUndefined();
    expect(readFileSync(join(broken, "forge.log"), "utf8") + readFileSync(join(off, "forge.log"), "utf8")).not.toContain("app start");
  });

  test("the format check fails only on files gofmt lists", () => {
    const root = project("ADAPTER=go-phpdevforge\n");
    const bin = fakeForge(root);
    // Fake gofmt -l: lists the files whose name contains "bad".
    writeFileSync(join(bin, "gofmt"), '#!/bin/sh\nshift\nfor f in "$@"; do case "$f" in *bad*) echo "$f";; esac; done\n');
    chmodSync(join(bin, "gofmt"), 0o755);
    const stack = stackFor(loadConf(root), process.env);
    const log = { log: join(root, "log") };
    expect(stack.formatCheck!("1", root, ["a.go", "b.go"], log)).toBe(true);
    expect(stack.formatCheck!("1", root, ["a.go", "bad.go"], log)).toBe(false);
    expect(readFileSync(join(root, "log"), "utf8")).toContain("bad.go");
  });

  test("check plan", () => {
    const stack = stackFor(loadConf(project("ADAPTER=go-phpdevforge\n")));
    expect(
      [...stack.checkPlan(["a.sh", "go.mod", "go.sum", "internal/x_test.go", "internal/x.go", "internal/testdata/in.json", "web/templates/a.html", "README.md", "Dockerfile"])],
    ).toEqual([
      ["a.sh", ["bash"]],
      ["go.mod", ["test", "build"]],
      ["go.sum", ["test", "build"]],
      ["internal/x_test.go", ["test", "format"]],
      ["internal/x.go", ["test", "build", "format"]],
      ["internal/testdata/in.json", ["test"]],
      ["web/templates/a.html", ["test", "build"]],
      ["README.md", []],
      ["Dockerfile", []],
    ]);
  });
});

describe("laravel-phpdevforge", () => {
  /** Fake forge and docker that log their arguments. */
  function fakes(projects: string): string {
    const bin = mkdtempSync(join(tmpdir(), "agflow-forge-"));
    const log = join(bin, "log");
    writeFileSync(join(bin, "forge"), `#!/bin/sh\necho "forge $*" >> ${log}\n[ "$1" = status ] && echo '{"projects_dir":"${projects}"}'\nexit 0\n`);
    writeFileSync(join(bin, "docker"), `#!/bin/sh\necho "docker $*" >> ${log}\n`);
    chmodSync(join(bin, "forge"), 0o755);
    chmodSync(join(bin, "docker"), 0o755);
    process.env.PATH = `${bin}:${PATH}`;
    return log;
  }

  test("tests run in the container against the worktree's test database", () => {
    const projects = mkdtempSync(join(tmpdir(), "agflow-projects-"));
    const root = join(projects, "shop");
    mkdirSync(join(root, ".worktrees", "t3"), { recursive: true });
    writeFileSync(join(root, ".agflow.conf"), "ADAPTER=laravel-phpdevforge\nSITE_NAME=shop\n");
    writeFileSync(join(root, ".env"), "DB_CONNECTION=pgsql\nDB_DATABASE=shop\nDB_USERNAME=u\n");
    const log = fakes(projects);
    const stack = stackFor(loadConf(root)) as LaravelDevForgeStack;
    expect(stack.test("3", join(root, ".worktrees", "t3"), ["--filter", "Foo"])).toBe(0);
    expect(readFileSync(log, "utf8")).toContain(
      'forge run -C shop/.worktrees/t3 env DB_DATABASE=shop_t3_test sh -c php artisan test --compact "$@" agflow --filter Foo',
    );
    expect(stack.siteUrl("3")).toBe("https://shop-t3.phpforge.dev");
    expect(stack.command("install", root)).toBe("composer install -q --no-interaction");
    expect(stack.teardown("3")).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("docker exec postgres18dev dropdb -U u --if-exists shop_t3_test");
  });

  test("a worktree's site goes on the tunnel behind the password, and teardown takes it off", () => {
    const projects = mkdtempSync(join(tmpdir(), "agflow-projects-"));
    const root = join(projects, "shop");
    mkdirSync(join(root, ".worktrees", "t3"), { recursive: true });
    writeFileSync(join(root, ".agflow.conf"), "ADAPTER=laravel-phpdevforge\nSITE_NAME=shop\nTUNNEL_HOST='shop-t<n>.example.com'\n");
    const log = fakes(projects);
    // forge tunnel status lists shop-t3 once it was added.
    const bin = log.replace(/\/log$/, "");
    writeFileSync(
      join(bin, "forge"),
      `#!/bin/sh\necho "forge $*" >> ${log}\n[ "$1" = status ] && echo '{"projects_dir":"${projects}"}'\n` +
        `if [ "$1 $2" = "tunnel status" ]; then grep -q "tunnel add shop-t3" ${log} && echo '{"sites":[{"name":"shop-t3"}]}' || echo '{"sites":[]}'; fi\nexit 0\n`,
    );
    const stack = stackFor(loadConf(root)) as LaravelDevForgeStack;
    expect(stack.publicUrl("3")).toBe("https://shop-t3.example.com");
    expect(stack.published("3")).toBe(false);
    expect(stack.publish("3")).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("forge tunnel add shop-t3 shop-t3.example.com --protect");
    expect(stack.published("3")).toBe(true);
    expect(stack.teardown("3")).toBe(true);
    expect(readFileSync(log, "utf8")).toContain("forge tunnel rm shop-t3");
  });

  test("without tunnelHost there is no public address, and teardown leaves the tunnel alone", () => {
    const stack = stackFor(loadConf(project("ADAPTER=laravel-phpdevforge\n"))) as LaravelDevForgeStack;
    expect(stack.publicUrl("3")).toBeUndefined();
    expect(stack.publish("3")).toBe(false);
  });

  test("check plan, as the bash adapter had it", () => {
    const stack = stackFor(loadConf(project("ADAPTER=laravel-phpdevforge\n")));
    expect([...stack.checkPlan(["app/User.php", "resources/views/a.blade.php", "resources/js/app.js", "deploy.sh", "README.md"])]).toEqual([
      ["app/User.php", ["test", "format", "test"]],
      ["resources/views/a.blade.php", ["test", "format", "test", "build"]],
      ["resources/js/app.js", ["build"]],
      ["deploy.sh", ["bash"]],
      ["README.md", []],
    ]);
  });
});

describe("laravel migrations in crew sync", () => {
  const ADD = "<?php return new class { public function up() { $table->string('a'); $table->dropIndex('i'); }\n public function down() { Schema::dropIfExists('t'); } };";
  const DROP = "<?php return new class { public function up() { $table->dropColumn('a'); }\n public function down() {} };";

  /** A project whose `forge run -C <dir> php artisan …` lists these as pending and logs what it runs. */
  const app = (env: string, pending: Record<string, string>) => {
    const root = project("ADAPTER=laravel-phpdevforge\nSITE_NAME=shop\n");
    const dir = join(root, "shop");
    mkdirSync(join(dir, "database/migrations"), { recursive: true });
    writeFileSync(join(dir, "artisan"), "");
    writeFileSync(join(root, ".env"), env);
    for (const [name, code] of Object.entries(pending)) if (code) writeFileSync(join(dir, "database/migrations", `${name}.php`), code);
    const list = Object.keys(pending).map((n) => `  ${n} ........ Pending  `).join("\n") || "   INFO  No pending migrations.  ";
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(root, "list"), `\n  Migration name ... Batch / Status  \n${list}\n`);
    writeFileSync(
      join(bin, "forge"),
      `#!/bin/sh\n[ "$1" = status ] && echo '{"projects_dir":"${root}"}' && exit\necho "$*" >>"${root}/forge.log"\ncase "$*" in *migrate:status*) cat "${root}/list";; esac\n`,
    );
    chmodSync(join(bin, "forge"), 0o755);
    process.env.PATH = `${bin}:${PATH}`;
    const stack = stackFor(loadConf(root)) as LaravelDevForgeStack;
    return { run: (loss = false) => stack.migrate(dir, loss), ran: () => /artisan migrate --no-interaction/.test(readFileSync(join(root, "forge.log"), "utf8")) };
  };
  const LOCAL = "APP_ENV=local\nDB_CONNECTION=pgsql\nDB_HOST=postgres18dev\n";

  test("runs what is pending on a local database", () => {
    const some = app(LOCAL, { "2026_01_01_000000_add_a": ADD, "2026_01_02_000000_add_b": ADD });
    expect(some.run()).toEqual({ ok: true, ran: 2 });
    expect(some.ran()).toBe(true);
    const none = app(LOCAL, {});
    expect(none.run()).toEqual({ ok: true });
    expect(none.ran()).toBe(false);
  });

  test("runs none when one deletes data or cannot be read, until the user agrees", () => {
    const it = app(LOCAL, { add_a: ADD, drop_a: DROP, from_a_package: "" });
    expect(it.run()).toEqual({ ok: false, stop: "data", risky: ["drop_a", "from_a_package"] });
    expect(it.ran()).toBe(false);
    expect(it.run(true)).toEqual({ ok: true, ran: 3 });
    expect(it.ran()).toBe(true);
  });

  test("never migrates a database that is not local, not even when told to", () => {
    for (const env of [
      "APP_ENV=production\nDB_CONNECTION=pgsql\nDB_HOST=127.0.0.1\n",
      "APP_ENV=local\nDB_CONNECTION=pgsql\nDB_HOST=db.example.com\n",
      "APP_ENV=local\nDB_CONNECTION=sqlite\nDB_URL=pgsql://u:p@db.example.com/x\n",
      "",
    ]) {
      const it = app(env, { add_a: ADD });
      expect(it.run(true)).toEqual({ ok: true, left: 1 });
      expect(it.ran()).toBe(false);
    }
  });

  test("what deletes data", () => {
    const up = (code: string) => deletesData(`<?php class A { public function up(): void { ${code} } public function down(): void { Schema::drop('t'); } }`);
    for (const code of ["Schema::dropIfExists('a');", "$table->dropSoftDeletes();", "$table->dropConstrainedForeignId('a');", "DB::table('a')->where('b', 1)->delete();", "User::truncate();", "DB::statement('ALTER TABLE a DROP COLUMN b');", "DB::statement('alter table a drop b');"]) expect([code, up(code)]).toEqual([code, true]);
    for (const code of ["Schema::create('a', fn () => 1);", "$table->dropForeign(['a']);", "$table->dropUnique('a');", "$table->foreignId('a')->cascadeOnDelete();", "$table->softDeletes();", "DB::statement('alter table a drop constraint b');", "\n// Schema::drop('a');\n"]) expect([code, up(code)]).toEqual([code, false]);
    expect(deletesData("<?php class A { public function down() { } private function clean() { DB::table('a')->delete(); } }")).toBe(true);
  });
});
