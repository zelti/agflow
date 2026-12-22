import { parseBoardSummary } from "./escalate.ts";
import { execFile } from "node:child_process";
import { kitCrew } from "../shared/kit";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Board, Ticket } from "../shared/contracts";
import type { Project } from "../shared/types";

const execFileAsync = promisify(execFile);

export type FlowTicketRunner = (project: Project, args: readonly string[]) => Promise<string>;

export interface FlowBoardOptions {
  /** Override `.agflow/crew ticket …` execution for tests. */
  runner?: FlowTicketRunner;
}

export interface ParsedTicketShow {
  ticket: Ticket;
  owner?: string;
}

/** Parses `crew ticket available` lines (`#<number>\t<title>`). */
export function parseAvailableOutput(stdout: string): Ticket[] {
  const tickets: Ticket[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^#(\d+)\t(.*)$/.exec(line);
    if (!match) continue;
    tickets.push({
      number: Number(match[1]),
      title: (match[2] ?? "").trim(),
      state: "todo",
    });
  }
  return tickets;
}

/**
 * Parses `crew ticket show <n>` output from either the `local` board adapter
 * or `gh issue view` (`github-issues` / `github-projects`).
 */
export function parseShowOutput(stdout: string, fallbackNumber: number): ParsedTicketShow {
  const lines = stdout.replace(/\r\n/g, "\n").split("\n");
  const firstLine = (lines[0] ?? "").trim();

  // Format 1: local board (`#12 Title` + `state: todo  owner: ...`)
  const localHeader = /^#(\d+)\s+(.*)$/.exec(firstLine);
  if (localHeader) {
    const number = Number(localHeader[1]);
    const title = (localHeader[2] ?? "").trim();
    const metaLine = lines[1] ?? "";
    const stateMatch = /\bstate:\s*(\S+)/.exec(metaLine);
    const ownerMatch = /\bowner:\s*(\S+)/.exec(metaLine);
    const state = stateMatch?.[1] ?? "unknown";
    const rawOwner = ownerMatch?.[1];
    const owner = rawOwner && rawOwner !== "-" ? rawOwner : undefined;

    // Body starts after the first blank line (line index 2).
    const bodyStart = lines.findIndex((line, idx) => idx >= 1 && line.trim() === "");
    const rawBody = bodyStart === -1 ? "" : lines.slice(bodyStart + 1).join("\n").trimEnd();
    const body = rawBody && rawBody !== "(no description)" ? rawBody : undefined;

    return {
      ticket: body !== undefined ? { number, title, state, body } : { number, title, state },
      owner,
    };
  }

  // Format 2: `gh issue view` (`title:\t...`, `state:\tOPEN`, `labels:\t...`, `--`, body)
  let title = "";
  let state = "unknown";
  let owner: string | undefined;
  let bodyStart = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "--") {
      bodyStart = i + 1;
      break;
    }
    const kv = /^([a-zA-Z0-9_-]+):\t(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]?.toLowerCase();
    const value = (kv[2] ?? "").trim();
    if (key === "title") title = value;
    else if (key === "state") state = value.toLowerCase();
    else if (key === "labels") {
      const agentLabel = value
        .split(",")
        .map((s) => s.trim())
        .find((s) => s.startsWith("agent:"));
      if (agentLabel) owner = agentLabel.slice("agent:".length);
    }
  }

  const rawBody = bodyStart === -1 ? "" : lines.slice(bodyStart).join("\n").trimEnd();
  const body = rawBody || undefined;
  return {
    ticket:
      body !== undefined
        ? { number: fallbackNumber, title, state, body }
        : { number: fallbackNumber, title, state },
    owner,
  };
}

/** Extracts the created (or existing) worktree path printed by `crew ticket take` (app/src/kit/worktree.ts). */
export function parseTakeWorktreePath(stdout: string, projectPath: string, ticket: number): string {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const folderMatch = /^Folder:\s*(.+)$/.exec(rawLine.trim());
    if (folderMatch?.[1]) {
      return folderMatch[1].trim();
    }
    const existsMatch = /^(\/.+?)\s+already exists\.$/.exec(rawLine.trim());
    if (existsMatch?.[1]) {
      return existsMatch[1].trim();
    }
  }
  return join(projectPath, ".worktrees", `t${ticket}`);
}

async function defaultRunner(project: Project, args: readonly string[]): Promise<string> {
  const flowBin = kitCrew(project.path);
  try {
    const { stdout } = await execFileAsync(flowBin, ["ticket", ...args], {
      cwd: project.path,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch (err) {
    const stderr =
      err instanceof Error && "stderr" in err && typeof err.stderr === "string" ? err.stderr.trim() : "";
    const stdout =
      err instanceof Error && "stdout" in err && typeof err.stdout === "string" ? err.stdout.trim() : "";
    const detail = stderr || stdout || (err instanceof Error ? err.message : String(err));
    const sub = args[0] ?? "";
    throw new Error(`crew ticket ${sub} failed: ${detail}`);
  }
}

export class FlowBoard implements Board {
  private readonly runner: FlowTicketRunner;
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(options: FlowBoardOptions = {}) {
    this.runner = options.runner ?? defaultRunner;
  }

  private enqueue<T>(project: Project, task: () => Promise<T>): Promise<T> {
    const key = project.path;
    const previous = this.queues.get(key) ?? Promise.resolve();
    const current = previous.then(task, task);
    const cleanup = current.then(
      () => {
        if (this.queues.get(key) === cleanup) {
          this.queues.delete(key);
        }
      },
      () => {
        if (this.queues.get(key) === cleanup) {
          this.queues.delete(key);
        }
      },
    );
    this.queues.set(key, cleanup);
    return current;
  }

  available(project: Project): Promise<Ticket[]> {
    return this.enqueue(project, async () => {
      const stdout = await this.runner(project, ["available"]);
      return parseAvailableOutput(stdout);
    });
  }

  show(project: Project, ticket: number): Promise<Ticket> {
    return this.enqueue(project, async () => {
      const stdout = await this.runner(project, ["show", String(ticket)]);
      return parseShowOutput(stdout, ticket).ticket;
    });
  }

  take(project: Project, ticket: number, session: string, branch: string): Promise<string> {
    return this.enqueue(project, async () => {
      const stdout = await this.runner(project, ["take", String(ticket), session, branch]);
      return parseTakeWorktreePath(stdout, project.path, ticket);
    });
  }

  release(project: Project, ticket: number): Promise<void> {
    return this.enqueue(project, async () => {
      // `core/ticket.sh release` requires the owning session name to verify ownership.
      const showStdout = await this.runner(project, ["show", String(ticket)]);
      const { owner } = parseShowOutput(showStdout, ticket);
      if (!owner) {
        throw new Error(`Ticket #${ticket} has no owner to release.`);
      }
      await this.runner(project, ["release", String(ticket), owner]);
    });
  }

  /** Blocked tickets and those merged into the integration branch, from `crew ticket board`. */
  summary(project: Project): Promise<{ blocked: number[]; ready: number[] }> {
    return this.enqueue(project, async () => parseBoardSummary(await this.runner(project, ["board"])));
  }

  comment(project: Project, ticket: number, text: string): Promise<void> {
    return this.enqueue(project, async () => {
      await this.runner(project, ["comment", String(ticket), text]);
    });
  }
}
