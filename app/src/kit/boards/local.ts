// A JSON file shared by every session on this machine: .agflow/board/board.json in the main
// folder (git-ignored), so every worktree sees the same file. Each change holds a lock, which
// makes `take` atomic. Good for solo or offline projects: nobody else sees the tickets.
//
// States: todo → in-progress → in-develop → done. Labels: blocked.

import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KitConf } from "../conf.ts";
import { KitError } from "../session.ts";
import type { Board, TicketLines } from "./board.ts";

interface Ticket {
  title: string;
  body: string;
  state: "todo" | "in-progress" | "in-develop" | "done";
  owner: string;
  labels: string[];
  created: string;
  updated: string;
  comments: { at: string; text: string }[];
}

interface BoardFile {
  next: number;
  tickets: Record<string, Ticket>;
}

/** Local time as the bash kit wrote it: 2026-12-22T08:05:09. */
function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export class LocalBoard implements Board {
  private readonly dir: string;
  private readonly file: string;

  constructor(private readonly conf: KitConf) {
    this.dir = join(conf.root, ".agflow", "board");
    this.file = join(this.dir, "board.json");
  }

  describe(): string {
    return "local file board `.agflow/board/board.json` in the main folder (only this machine sees it; use `.agflow/crew ticket show <n>` to read a ticket)";
  }

  /** Runs fn on the board under an exclusive lock (a folder: mkdir is atomic); saves when asked. */
  private withBoard<T>(fn: (board: BoardFile, save: () => void) => T): T {
    mkdirSync(this.dir, { recursive: true });
    const lock = join(this.dir, "board.lock.d");
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        mkdirSync(lock);
        break;
      } catch {
        // A lock left by a killed process is taken over after 30 s.
        try {
          if (Date.now() - statSync(lock).mtimeMs > 30_000) rmdirSync(lock);
        } catch {}
        if (Date.now() > deadline) throw new KitError(`agflow: the local board is locked (${lock}); try again.`);
        Bun.sleepSync(25);
      }
    }
    try {
      const board: BoardFile = existsSync(this.file)
        ? (JSON.parse(readFileSync(this.file, "utf8")) as BoardFile)
        : { next: 1, tickets: {} };
      const save = () => {
        writeFileSync(`${this.file}.tmp`, JSON.stringify(board, null, 2));
        renameSync(`${this.file}.tmp`, this.file);
      };
      return fn(board, save);
    } finally {
      rmdirSync(lock);
    }
  }

  private static get(board: BoardFile, n: string): Ticket {
    const t = board.tickets[n];
    if (!t) throw new KitError(`Ticket #${n} does not exist on the local board.`);
    return t;
  }

  private static touch(t: Ticket, comment?: string): void {
    t.updated = stamp();
    if (comment) t.comments.push({ at: t.updated, text: comment });
  }

  private static ordered(board: BoardFile, pred: (t: Ticket) => boolean): [string, Ticket][] {
    return Object.entries(board.tickets)
      .sort(([a], [b]) => Number(a) - Number(b))
      .filter(([, t]) => pred(t));
  }

  private static readonly isAvailable = (t: Ticket) => t.state === "todo" && !t.owner && !t.labels.includes("blocked");
  private static line(n: string, t: Ticket): string {
    return `#${n}\t${t.title}`;
  }

  private lines(pred: (t: Ticket) => boolean): TicketLines {
    return this.withBoard((b) => LocalBoard.ordered(b, pred).map(([n, t]) => LocalBoard.line(n, t)));
  }

  available(): TicketLines {
    return this.lines(LocalBoard.isAvailable);
  }

  mine(session: string): TicketLines {
    return this.lines((t) => t.state !== "done" && t.owner === session);
  }

  owner(n: string): string {
    return this.withBoard((b) => LocalBoard.get(b, n).owner);
  }

  show(n: string): void {
    const t = this.withBoard((b) => LocalBoard.get(b, n));
    const out = [
      `#${n} ${t.title}`,
      `state: ${t.state}  owner: ${t.owner || "-"}  labels: ${t.labels.join(",") || "-"}  updated: ${t.updated}`,
      "",
      t.body || "(no description)",
      ...t.comments.map((c) => `\n--- ${c.at}\n${c.text}`),
    ];
    console.log(out.join("\n"));
  }

  take(n: string, session: string, branch: string): void {
    this.withBoard((b, save) => {
      const t = LocalBoard.get(b, n);
      if (t.owner && t.owner !== session) throw new KitError(`Ticket #${n} is already taken by: ${t.owner}. Pick another one.`);
      if (t.state === "done") throw new KitError(`Ticket #${n} is closed.`);
      t.owner = session;
      t.state = "in-progress";
      LocalBoard.touch(t, `Taken by ${session}. Branch: ${branch}.`);
      save();
    });
  }

  release(n: string, session: string): void {
    this.withBoard((b, save) => {
      const t = LocalBoard.get(b, n);
      t.owner = "";
      t.state = "todo";
      LocalBoard.touch(t, `${session} released it.`);
      save();
    });
  }

  done(n: string, session: string): void {
    const branch = this.conf.get("INTEGRATION_BRANCH");
    this.withBoard((b, save) => {
      const t = LocalBoard.get(b, n);
      t.state = "in-develop";
      LocalBoard.touch(t, `Merged into ${branch} by ${session}. Published when the user asks to deploy.`);
      save();
    });
  }

  pending(): TicketLines {
    return this.lines((t) => t.state === "in-develop");
  }

  /** Not "#n": on the host that would point at an issue or PR of its own. */
  prRef(n: string): string {
    return `Ticket ${n} (local board)`;
  }

  releaseRefs(numbers: string[]): string[] {
    return this.withBoard((b) => numbers.map((n) => `- #${n} ${LocalBoard.get(b, n).title} (local board)`));
  }

  released(numbers: string[]): void {
    const branch = this.conf.get("RELEASE_BRANCH");
    this.withBoard((b, save) => {
      for (const n of numbers) {
        const t = LocalBoard.get(b, n);
        t.state = "done";
        LocalBoard.touch(t, `Published to ${branch}.`);
      }
      save();
    });
  }

  create(title: string, body: string): string {
    return this.withBoard((b, save) => {
      const n = String(b.next);
      b.next += 1;
      const now = stamp();
      b.tickets[n] = { title, body, state: "todo", owner: "", labels: [], created: now, updated: now, comments: [] };
      save();
      return n;
    });
  }

  rewrite(n: string, { title, body }: { title?: string; body?: string }): void {
    this.withBoard((b, save) => {
      const t = LocalBoard.get(b, n);
      if (title) t.title = title;
      if (body) t.body = body;
      LocalBoard.touch(t);
      save();
    });
  }

  comment(n: string, text: string): void {
    this.withBoard((b, save) => {
      LocalBoard.touch(LocalBoard.get(b, n), text);
      save();
    });
  }

  block(n: string, question: string): void {
    this.withBoard((b, save) => {
      const t = LocalBoard.get(b, n);
      if (!t.labels.includes("blocked")) t.labels.push("blocked");
      LocalBoard.touch(t, `Blocked, waiting for the user: ${question}`);
      save();
    });
  }

  unblock(n: string): void {
    this.withBoard((b, save) => {
      const t = LocalBoard.get(b, n);
      t.labels = t.labels.filter((l) => l !== "blocked");
      LocalBoard.touch(t, "Unblocked.");
      save();
    });
  }

  summary(): string[] {
    const branch = this.conf.get("INTEGRATION_BRANCH");
    return this.withBoard((b) => {
      const ind = ([n, t]: [string, Ticket]) => `  ${LocalBoard.line(n, t)}`;
      return [
        "Available:",
        ...LocalBoard.ordered(b, LocalBoard.isAvailable).map(ind),
        "In progress:",
        ...LocalBoard.ordered(b, (t) => t.state === "in-progress").map(
          (e) => `${ind(e)}\t[${e[1].owner}] updated ${e[1].updated.slice(0, 10)}`,
        ),
        "Blocked:",
        ...LocalBoard.ordered(b, (t) => t.state !== "done" && t.labels.includes("blocked")).map(ind),
        `In ${branch}, not published:`,
        ...LocalBoard.ordered(b, (t) => t.state === "in-develop").map(ind),
      ];
    });
  }
}
