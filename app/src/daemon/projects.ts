import { confValuesFromJson, withCurrentKeys } from "../shared/conf-json.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { ProjectRegistry } from "../shared/contracts";
import { kitConf } from "../shared/kit";
import { configDir } from "../shared/paths";
import type { Project } from "../shared/types";

z.config({ jitless: true });

const execFileAsync = promisify(execFile);

const ProjectSchema = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  board: z.string().min(1),
  stack: z.string().min(1).optional(),
});

const ProjectsFileSchema = z.array(ProjectSchema);

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

/** The conf's KEY=value pairs, from .agflow.json or from a bash-style .agflow.conf (never executed). */
export function readConfText(path: string, content: string): Record<string, string> {
  return path.endsWith(".json") ? confValuesFromJson(content) : withCurrentKeys(parseAgentsFlowConf(content));
}

/**
 * Parses a shell-style KEY=value file (.agflow.conf) without executing it.
 * Supports single quotes, double quotes, bash-escaped unquoted values (`printf %q`),
 * optional `export ` prefixes, and `#` comments.
 */
export function parseAgentsFlowConf(content: string): Record<string, string> {
  const result: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const line = trimmed.startsWith("export ") ? trimmed.slice(7).trimStart() : trimmed;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    const rawValue = line.slice(eqIndex + 1).trim();
    result[key] = parseConfValue(rawValue);
  }

  return result;
}

function parseConfValue(raw: string): string {
  if (!raw) return "";

  if (raw.startsWith("'")) {
    const end = raw.indexOf("'", 1);
    return end === -1 ? raw.slice(1) : raw.slice(1, end);
  }

  if (raw.startsWith('"')) {
    let out = "";
    for (let i = 1; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === "\\" && i + 1 < raw.length) {
        const next = raw[i + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          out += next;
          i++;
          continue;
        }
      }
      if (ch === '"') break;
      out += ch;
    }
    return out;
  }

  // Unquoted value: strip unescaped inline `#` comment and unescape backslash escapes (`printf %q`).
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      out += raw[i + 1];
      i++;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1] ?? ""))) {
      break;
    }
    out += ch;
  }
  return out.trimEnd();
}

async function resolveMainCheckout(inputPath: string): Promise<string> {
  const absPath = resolve(inputPath);
  try {
    const info = await stat(absPath);
    if (!info.isDirectory()) {
      throw new Error(`Not a directory: ${absPath}`);
    }
  } catch (err) {
    if (isErrnoException(err) && err.code === "ENOENT") {
      throw new Error(`Directory does not exist: ${absPath}`);
    }
    throw err;
  }

  try {
    const { stdout } = await execFileAsync(
      "git",
      ["-C", absPath, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8" },
    );
    const commonDir = stdout.trim();
    if (!commonDir) {
      throw new Error(`Could not resolve git repository root for ${absPath}`);
    }
    return dirname(commonDir);
  } catch (err) {
    const detail =
      err instanceof Error && "stderr" in err && typeof err.stderr === "string" && err.stderr.trim()
        ? err.stderr.trim()
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(`Not inside a git repository (${absPath}): ${detail}`);
  }
}

export class FileProjectRegistry implements ProjectRegistry {
  private readonly customFilePath?: string;

  constructor(filePath?: string) {
    this.customFilePath = filePath;
  }

  private getFilePath(): string {
    return this.customFilePath ?? join(configDir(), "projects.json");
  }

  async list(): Promise<Project[]> {
    const filePath = this.getFilePath();
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (err) {
      if (isErrnoException(err) && err.code === "ENOENT") {
        return [];
      }
      throw err;
    }

    const parsed: unknown = JSON.parse(raw);
    return ProjectsFileSchema.parse(parsed);
  }

  async get(name: string): Promise<Project | undefined> {
    const projects = await this.list();
    return projects.find((p) => p.name === name);
  }

  async add(path: string, name?: string): Promise<Project> {
    const mainCheckout = await resolveMainCheckout(path);
    const confPath = kitConf(mainCheckout);

    let confText: string;
    try {
      confText = await readFile(confPath, "utf8");
    } catch (err) {
      if (isErrnoException(err) && err.code === "ENOENT") {
        throw new Error(`Missing .agflow.json (or .agflow.conf) in ${mainCheckout}`);
      }
      throw err;
    }

    const conf = readConfText(confPath, confText);
    const board = conf["BOARD"]?.trim() || "local";
    // install.sh writes STACK_ADAPTER (ADAPTER before 2.14); accept STACK=... as fallback if present.
    const stack = conf["STACK_ADAPTER"]?.trim() || conf["STACK"]?.trim() || undefined;

    const projectName = (name ?? basename(mainCheckout)).trim();
    if (!projectName || projectName.includes("/") || projectName.includes("\\")) {
      throw new Error(`Invalid project name: "${projectName}"`);
    }

    const projects = await this.list();
    if (projects.some((p) => p.name === projectName)) {
      throw new Error(`Project name already exists: "${projectName}"`);
    }
    if (projects.some((p) => p.path === mainCheckout)) {
      throw new Error(`Project path already registered: ${mainCheckout}`);
    }

    const project: Project = stack
      ? { name: projectName, path: mainCheckout, board, stack }
      : { name: projectName, path: mainCheckout, board };

    await this.save([...projects, project]);
    return project;
  }

  async remove(name: string): Promise<void> {
    const projects = await this.list();
    const next = projects.filter((p) => p.name !== name);
    if (next.length === projects.length) {
      throw new Error(`Project not found: "${name}"`);
    }
    await this.save(next);
  }

  private async save(projects: Project[]): Promise<void> {
    const filePath = this.getFilePath();
    const dir = dirname(filePath);
    await mkdir(dir, { recursive: true });

    const tmpPath = join(dir, `.projects.${process.pid}.${randomUUID()}.tmp`);
    try {
      await writeFile(tmpPath, `${JSON.stringify(projects, null, 2)}\n`, "utf8");
      await rename(tmpPath, filePath);
    } catch (err) {
      await unlink(tmpPath).catch(() => {});
      throw err;
    }
  }
}
