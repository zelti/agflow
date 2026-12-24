// The panel's file editor: a project's text files (its .env too) opened, changed and saved from the phone.
// Behind the terminal's passkey grant, because a file can hold keys. Nothing outside the project's folder and
// nothing in .git is reachable, and what the files say is never logged nor cached.

import { createHash, randomBytes } from "node:crypto";
import { chmod, link, lstat, open, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { Project } from "../shared/types";
import type { TerminalAccess } from "./terminal.ts";

export const MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 2000;

/** An answer the panel explains in its own words (files.<code>). */
export class FileError extends Error {
  constructor(
    readonly code: "outside" | "git" | "missing" | "exists" | "folder" | "big" | "binary" | "changed" | "name",
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(code);
  }
}

export interface FileEntry {
  name: string;
  dir: boolean;
  size?: number;
}
export interface FileText {
  text: string;
  /** What to send back when saving: the save is refused when the file is no longer this one. */
  hash: string;
  /** Mixed line endings: a text field would rewrite them all, so it only shows the file. */
  readOnly?: boolean;
}

const hashOf = (data: Uint8Array) => createHash("sha256").update(data).digest("base64url");
const missing = (e: unknown) => ["ENOENT", "ENOTDIR"].includes((e as { code?: string }).code ?? "");

/** The real place of a path inside the project, symlinks followed. */
async function inside(root: string, path: string): Promise<string> {
  const real = await realpath(path).catch((e: unknown) => {
    throw missing(e) ? new FileError("missing", 404) : e;
  });
  const rel = relative(root, real);
  if (rel === ".." || rel.startsWith(`..${sep}`)) throw new FileError("outside");
  if (rel.split(sep).some((part) => part.toLowerCase() === ".git")) throw new FileError("git");
  return real;
}

/** The path as asked for: relative, with no way up. */
function clean(path: string): string {
  const parts = path.split("/").filter((p) => p && p !== ".");
  if (path.startsWith("/") || path.includes("\0") || parts.includes("..")) throw new FileError("outside");
  return parts.join("/");
}

export async function listFolder(project: string, path: string): Promise<{ entries: FileEntry[]; more: boolean }> {
  const root = await realpath(project);
  const dir = await inside(root, join(root, clean(path)));
  if (!(await stat(dir)).isDirectory()) throw new FileError("missing", 404);
  const names = (await readdir(dir)).filter((name) => name.toLowerCase() !== ".git");
  const found = await Promise.all(
    names.slice(0, MAX_ENTRIES).map(async (name): Promise<FileEntry | undefined> => {
      // Links that lead out of the project, broken ones, sockets and pipes are left out.
      const info = await inside(root, join(dir, name)).then((real) => stat(real)).catch(() => undefined);
      if (info?.isDirectory()) return { name, dir: true };
      return info?.isFile() ? { name, dir: false, size: info.size } : undefined;
    }),
  );
  const entries = found.filter((e) => e !== undefined).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  return { entries, more: names.length > MAX_ENTRIES };
}

const LONE_LF = /(?<!\r)\n/;
const LONE_CR = /\r(?!\n)/;

async function readBytes(file: string): Promise<Buffer> {
  const info = await stat(file);
  if (info.isDirectory()) throw new FileError("folder");
  if (!info.isFile()) throw new FileError("binary");
  if (info.size > MAX_BYTES) throw new FileError("big");
  return readFile(file);
}

function decode(data: Uint8Array): string {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    if (!text.includes("\0")) return text;
  } catch {
    // Not UTF-8: saving it as text would break it.
  }
  throw new FileError("binary");
}

export async function readText(project: string, path: string): Promise<FileText> {
  const root = await realpath(project);
  const data = await readBytes(await inside(root, join(root, clean(path))));
  const text = decode(data);
  const mixed = LONE_CR.test(text) || (text.includes("\r\n") && LONE_LF.test(text));
  return { text: text.replace(/\r\n/g, "\n"), hash: hashOf(data), ...(mixed ? { readOnly: true } : {}) };
}

/**
 * Saves the text whole or not at all, keeping the file's permissions and line endings. `base` is the hash it was
 * read with; without it the file must not exist yet.
 */
export async function writeText(project: string, path: string, text: string, base?: string): Promise<{ hash: string }> {
  const root = await realpath(project);
  const wanted = clean(path);
  const name = basename(wanted);
  if (!name || name.length > 200 || name.toLowerCase() === ".git") throw new FileError("name");
  const dir = await inside(root, join(root, dirname(wanted)));

  if (base === undefined) {
    const file = join(dir, name);
    if (await lstat(file).catch(() => undefined)) throw new FileError("exists", 409);
    const data = encode(text);
    // A new .env is for the user's eyes only; another file is as any program would leave it.
    const temp = await writeTemp(dir, data, /^\.env/i.test(name) ? 0o600 : 0o644);
    try {
      await link(temp, file); // unlike a rename, refuses to step on a file made meanwhile
    } catch (e) {
      throw (e as { code?: string }).code === "EEXIST" ? new FileError("exists", 409) : e;
    } finally {
      await unlink(temp);
    }
    return { hash: hashOf(data) };
  }

  const file = await inside(root, join(dir, name));
  const before = await readBytes(file);
  if (hashOf(before) !== base) throw new FileError("changed", 409);
  const old = decode(before);
  const crlf = old.includes("\r\n") && !LONE_LF.test(old);
  const data = encode(crlf ? text.replace(/\r?\n/g, "\r\n") : text);
  const info = await stat(file);
  if (info.uid !== process.getuid?.() || info.gid !== process.getgid?.() || info.nlink > 1) {
    // Someone else's file, or one with several names: a new file in its place would change that.
    await writeFile(file, data);
  } else {
    const temp = await writeTemp(dirname(file), data, info.mode & 0o7777);
    try {
      if (hashOf(await readFile(file)) !== base) throw new FileError("changed", 409);
      await rename(temp, file);
    } catch (e) {
      await unlink(temp).catch(() => {});
      throw e;
    }
  }
  return { hash: hashOf(data) };
}

function encode(text: string): Buffer {
  const data = Buffer.from(text, "utf8");
  if (data.length > MAX_BYTES) throw new FileError("big");
  if (text.includes("\0")) throw new FileError("binary");
  return data;
}

async function writeTemp(dir: string, data: Buffer, mode: number): Promise<string> {
  const temp = join(dir, `.agflow-${randomBytes(6).toString("hex")}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    await chmod(temp, mode);
  } catch (e) {
    await handle.close().catch(() => {});
    await unlink(temp).catch(() => {});
    throw e;
  }
  return temp;
}

const Path = z.string().max(4096);
const ReadBody = z.object({ path: Path });
const WriteBody = z.object({ path: Path, text: z.string().max(MAX_BYTES), base: z.string().max(64).optional() });

/** /api/files: every call is a POST, so paths stay out of URLs and the login's CSRF check covers them. */
export function fileRoutes(access: TerminalAccess, find: (name: string) => Promise<Project | undefined>, session: (c: Context) => string): Hono {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    if (!access.unlocked(session(c))) return c.json({ error: "locked" }, 423);
    await next();
  });
  app.onError((e, c) => {
    c.header("cache-control", "no-store");
    if (e instanceof FileError) return c.json({ error: e.code }, e.status);
    // Not the zod or file system message: it may quote what was sent.
    return c.json({ error: (e as { code?: string }).code ?? "failed" }, 400);
  });
  const pathOf = async (c: Context) => {
    const project = await find(c.req.param("project") ?? "");
    if (!project) throw new FileError("missing", 404);
    return project.path;
  };
  app.post("/:project/list", async (c) => c.json(await listFolder(await pathOf(c), ReadBody.parse(await c.req.json()).path)));
  app.post("/:project/read", async (c) => c.json(await readText(await pathOf(c), ReadBody.parse(await c.req.json()).path)));
  app.post("/:project/write", async (c) => {
    const { path, text, base } = WriteBody.parse(await c.req.json());
    const saved = await writeText(await pathOf(c), path, text, base);
    console.log(`agflow: a file of ${c.req.param("project")} was saved from the panel`);
    return c.json(saved);
  });
  return app;
}
