import { beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { fileRoutes, listFolder, MAX_BYTES, readText, writeText } from "../src/daemon/files.ts";
import type { TerminalAccess } from "../src/daemon/terminal.ts";

let base: string;
let root: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "agflow-files-"));
  root = join(base, "project");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git", "config"), "[remote]");
  writeFileSync(join(root, ".env"), "A=1\n", { mode: 0o600 });
  writeFileSync(join(root, "src", "main.go"), "package main\n");
  writeFileSync(join(base, "outside.txt"), "private");
});

describe("reading", () => {
  test("folders first, hidden files shown, .git and links that lead out left out", async () => {
    symlinkSync(join(base, "outside.txt"), join(root, "link-out"));
    symlinkSync(join(root, "nowhere"), join(root, "broken"));
    symlinkSync(join(root, ".env"), join(root, "link-in"));
    expect((await listFolder(root, "")).entries).toEqual([
      { name: "src", dir: true },
      { name: ".env", dir: false, size: 4 },
      { name: "link-in", dir: false, size: 4 },
    ]);
    expect((await listFolder(root, "src")).entries.map((e) => e.name)).toEqual(["main.go"]);
  });

  test("nothing outside the project nor in .git, whatever the path says", async () => {
    symlinkSync(base, join(root, "up"));
    symlinkSync(join(root, ".git"), join(root, "innocent"));
    for (const path of ["../outside.txt", "/etc/passwd", "src/../../outside.txt", "up/outside.txt", "a\0b"]) await expect(readText(root, path)).rejects.toThrow("outside");
    for (const path of [".git/config", "innocent/config", "./.git/config"]) await expect(readText(root, path)).rejects.toThrow("git");
    await expect(listFolder(root, "up")).rejects.toThrow("outside");
    for (const path of ["up/new.txt", "../new.txt"]) await expect(writeText(root, path, "x")).rejects.toThrow("outside");
    for (const path of [".git/hook", "innocent/hook", ".git"]) await expect(writeText(root, path, "x")).rejects.toThrow(/git|name/);
    expect(existsSync(join(base, "new.txt"))).toBe(false);
  });

  test("only text of a reasonable size", async () => {
    writeFileSync(join(root, "logo.png"), Buffer.from([0x89, 0x50, 0xff, 0x00]));
    writeFileSync(join(root, "nul.txt"), "a\0b");
    writeFileSync(join(root, "big.log"), "x".repeat(MAX_BYTES + 1));
    await expect(readText(root, "logo.png")).rejects.toThrow("binary");
    await expect(readText(root, "nul.txt")).rejects.toThrow("binary");
    await expect(readText(root, "big.log")).rejects.toThrow("big");
    await expect(readText(root, "src")).rejects.toThrow("folder");
    await expect(readText(root, "nope")).rejects.toThrow("missing");
  });
});

describe("saving", () => {
  test("keeps the permissions, leaves no temporary file, and gives the hash for the next save", async () => {
    chmodSync(join(root, "src", "main.go"), 0o755);
    const read = await readText(root, "src/main.go");
    const saved = await writeText(root, "src/main.go", "package x\n", read.hash);
    await writeText(root, "src/main.go", "package y", saved.hash);
    expect(readFileSync(join(root, "src", "main.go"), "utf8")).toBe("package y");
    expect(statSync(join(root, "src", "main.go")).mode & 0o777).toBe(0o755);
    expect(readdirSync(join(root, "src"))).toEqual(["main.go"]);
  });

  test("refuses when the file changed on the PC since it was read", async () => {
    const { hash } = await readText(root, ".env");
    writeFileSync(join(root, ".env"), "A=2\n");
    await expect(writeText(root, ".env", "A=3\n", hash)).rejects.toThrow("changed");
    expect(readFileSync(join(root, ".env"), "utf8")).toBe("A=2\n");
  });

  test("Windows line endings stay; mixed ones only show", async () => {
    writeFileSync(join(root, "win.ini"), "a\r\nb\r\n");
    const win = await readText(root, "win.ini");
    expect(win).toMatchObject({ text: "a\nb\n" });
    expect(win.readOnly).toBeUndefined();
    await writeText(root, "win.ini", "a\nc\n", win.hash);
    expect(readFileSync(join(root, "win.ini"), "utf8")).toBe("a\r\nc\r\n");
    writeFileSync(join(root, "mixed"), "a\r\nb\n");
    expect((await readText(root, "mixed")).readOnly).toBe(true);
  });

  test("a byte order mark and a missing last line break survive", async () => {
    writeFileSync(join(root, "bom"), "\uFEFFa");
    const bom = await readText(root, "bom");
    await writeText(root, "bom", bom.text, bom.hash);
    expect(readFileSync(join(root, "bom"))).toEqual(Buffer.from("\uFEFFa"));
  });

  test("a new file: never over another; a new .env is private", async () => {
    await writeText(root, ".env.local", "KEY=x\n");
    expect(statSync(join(root, ".env.local")).mode & 0o777).toBe(0o600);
    await writeText(root, "src/new.go", "");
    expect(statSync(join(root, "src", "new.go")).mode & 0o777).toBe(0o644);
    expect(readdirSync(root).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    await expect(writeText(root, ".env", "")).rejects.toThrow("exists");
    symlinkSync(join(base, "made-outside"), join(root, "dangling"));
    await expect(writeText(root, "dangling", "x")).rejects.toThrow("exists");
    expect(existsSync(join(base, "made-outside"))).toBe(false);
  });

  test("a link inside the project and a file with two names stay so", async () => {
    symlinkSync(".env", join(root, "alias"));
    await writeText(root, "alias", "A=5\n", (await readText(root, "alias")).hash);
    linkSync(join(root, ".env"), join(root, "twin"));
    await writeText(root, "twin", "A=6\n", (await readText(root, "twin")).hash);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe("A=6\n");
    expect(readFileSync(join(root, "alias"), "utf8")).toBe("A=6\n");
  });
});

test("the routes need the passkey's grant, are never cached, and errors do not repeat what was sent", async () => {
  let open = false;
  const app = new Hono().route(
    "/files",
    fileRoutes({ unlocked: () => open } as unknown as TerminalAccess, async (name) => (name === "p" ? { name, path: root, board: "local" } : undefined), () => "s"),
  );
  const post = (path: string, body: unknown) => app.request(`/files/${path}`, { method: "POST", body: JSON.stringify(body) });
  for (const call of ["list", "read", "write"]) expect((await post(`p/${call}`, { path: ".env", text: "x" })).status).toBe(423);
  open = true;
  const read = await post("p/read", { path: ".env" });
  expect(read.headers.get("cache-control")).toBe("no-store");
  const { hash } = (await read.json()) as { hash: string };
  expect((await post("p/write", { path: ".env", text: "A=9\n", base: hash })).status).toBe(200);
  const stale = await post("p/write", { path: ".env", text: "SECRET", base: hash });
  expect([stale.status, await stale.json()]).toEqual([409, { error: "changed" }]);
  expect(stale.headers.get("cache-control")).toBe("no-store");
  const bad = await post("p/write", { path: ".env", text: ["SECRET"], base: hash });
  expect(bad.status).toBe(400);
  expect(await bad.text()).not.toContain("SECRET");
  expect((await post("other/read", { path: ".env" })).status).toBe(404);
});
