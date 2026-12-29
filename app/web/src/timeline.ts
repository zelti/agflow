import type { Pool, Role, SessionEvent, SessionState, StoredEvent } from "./types.ts";

export type Item =
  | { kind: "user"; key: string; text: string; images?: string[] }
  | Duet
  | { kind: "agent"; key: string; text: string }
  | { kind: "thought"; key: string; text: string }
  | { kind: "tool"; key: string; title: string; toolKind?: string; status?: string }
  | { kind: "permission"; key: string; requestId: string; title: string; outcome?: string }
  | { kind: "turn"; key: string; stopReason: string }
  | { kind: "role"; key: string; role: string }
  | { kind: "child"; key: string; sessionId: string; role: Role; ticket?: number; what: "plan-saved" | "turn-end" | "closed" | "failed" }
  | { kind: "paused"; key: string; reason: "quota" | "brake"; detail: string; pool: Pool; resetsAt?: string }
  | { kind: "your-review"; key: string; pr: string; site?: string; review: "approved" | "changes-left" | "none" }
  | { kind: "error"; key: string; message: string };

/** A question for two models: what each one said, folded over the final answer. */
export interface Duet {
  kind: "duet";
  key: string;
  a: string;
  b: string;
  /** 1: both answer without seeing each other; later: b reviews a's answer. */
  round: number;
  /** A ticket's plan: a writes it, b reviews it, and a corrects it. */
  plan: boolean;
  /** The plan went on the ticket. */
  saved: boolean;
  state: "thinking" | "final" | "agreed" | "alone-a" | "alone-b" | "stopped" | "decide";
  /** What the first one did before the final answer (its text and steps). */
  mine: Item[];
  mineDone: boolean;
  theirs?: string;
}

/** Folds the event stream into what the user reads: streamed chunks joined, tool updates merged. */
export class Timeline {
  items: Item[] = [];
  state: SessionState | undefined;
  /** The tickets the session created, in order. */
  created: { ticket: number; after?: number[] }[] = [];
  private duet: Duet | undefined;
  private tools = new Map<string, Extract<Item, { kind: "tool" }>>();
  private permissions = new Map<string, Extract<Item, { kind: "permission" }>>();

  add(stored: StoredEvent): void {
    const event: SessionEvent = stored.event;
    const key = String(stored.seq);
    // While two models are on a question, what the first one says is its draft, not the answer.
    const drafting = this.duet?.state === "thinking" && !this.duet.mineDone && this.duet.round === 1 ? this.duet : undefined;
    const into = drafting?.mine ?? this.items;
    const last = into.at(-1);
    switch (event.type) {
      case "user":
        this.items.push({ kind: "user", key, text: event.text, ...(event.images ? { images: event.images } : {}) });
        break;
      case "duet":
        this.addDuet(event, key);
        break;
      case "agent-text":
        if (last?.kind === "agent") last.text += event.text;
        else into.push({ kind: "agent", key, text: event.text });
        break;
      case "agent-thought":
        if (last?.kind === "thought") last.text += event.text;
        else into.push({ kind: "thought", key, text: event.text });
        break;
      case "tool": {
        const known = this.tools.get(event.toolCallId);
        if (known) {
          if (event.title) known.title = event.title;
          if (event.kind) known.toolKind = event.kind;
          if (event.status) known.status = event.status;
        } else {
          const item: Extract<Item, { kind: "tool" }> = { kind: "tool", key, title: event.title, ...(event.kind ? { toolKind: event.kind } : {}), ...(event.status ? { status: event.status } : {}) };
          this.tools.set(event.toolCallId, item);
          into.push(item);
        }
        break;
      }
      case "permission": {
        const item: Extract<Item, { kind: "permission" }> = { kind: "permission", key, requestId: event.requestId, title: event.title };
        this.permissions.set(event.requestId, item);
        this.items.push(item);
        break;
      }
      case "permission-resolved": {
        const item = this.permissions.get(event.requestId);
        if (item) item.outcome = event.outcome;
        break;
      }
      case "child":
        this.items.push({ kind: "child", key, sessionId: event.sessionId, role: event.role, ...(event.ticket ? { ticket: event.ticket } : {}), what: event.what });
        break;
      case "role":
        this.items.push({ kind: "role", key, role: event.role });
        break;
      case "turn-end":
        if (drafting) drafting.mineDone = true;
        else this.items.push({ kind: "turn", key, stopReason: event.stopReason });
        break;
      case "state":
        this.state = event.state;
        break;
      case "error":
        into.push({ kind: "error", key, message: event.message });
        break;
      case "your-review":
        this.items.push({ kind: "your-review", key, pr: event.pr, review: event.review, ...(event.site ? { site: event.site } : {}) });
        break;
      case "paused":
        this.items.push({ kind: "paused", key, reason: event.reason, detail: event.detail, pool: event.pool, ...(event.resetsAt ? { resetsAt: event.resetsAt } : {}) });
        break;
      case "ticket-created":
        if (!this.created.some((c) => c.ticket === event.ticket)) this.created.push({ ticket: event.ticket, ...(event.after ? { after: event.after } : {}) });
        break;
      case "quota":
        break;
    }
  }

  private addDuet(event: Extract<SessionEvent, { type: "duet" }>, key: string): void {
    if (event.what === "start") {
      this.items.push({ kind: "duet", key, a: event.a, b: event.b, round: event.round, plan: !!event.plan, saved: false, state: "thinking", mine: [], mineDone: event.round > 1 });
      // Read back from the list, so later changes are seen by the page.
      this.duet = this.items.at(-1) as Duet;
      return;
    }
    if (!this.duet) return;
    if (event.what === "other") this.duet.theirs = event.text;
    else if (event.what === "saved") {
      this.duet.saved = true;
      if (this.duet.state === "decide") this.duet.state = "final";
    }
    else this.duet.state = event.what === "alone" ? `alone-${event.who}` : event.what;
  }
}

/** Agent text split into prose and fenced code blocks. */
export function blocks(text: string): { code: boolean; text: string; boxed?: boolean }[] {
  // split with a capture group: prose, fence language, code, prose, fence language, code, ...
  const parts = text.split(/^```([^\n]*)\n?/m);
  const out: { code: boolean; text: string; boxed?: boolean }[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const prose = parts[i]!.trim();
    if (prose) out.push({ code: false, text: prose });
    if (i + 1 >= parts.length) break;
    const lang = parts[i + 1]!.trim().toLowerCase();
    // The code runs to the next fence: it is the next prose slot, so skip one more.
    const code = (parts[i + 2] ?? "").replace(/\n$/, "");
    i += 2;
    if (!code) continue;
    // A markdown fence (often a ticket or PR body the agent shows) reads better formatted, in a box.
    out.push(lang === "markdown" || lang === "md" ? { code: false, text: code.trim(), boxed: true } : { code: true, text: code });
  }
  return out;
}

/** One line of prose: a heading, a list item (bulleted or numbered, with its indent), a quote, or plain text. */
export interface Line {
  kind: "heading" | "bullet" | "number" | "quote" | "text";
  text: string;
  /** Heading level 1-6, or the list item's nesting (0 = top). */
  level: number;
  /** A numbered item's number, as written. */
  mark?: string;
}

/** The block-level markdown agents use: # headings, - / * / 1. lists, > quotes; other lines stay as text. */
export function lines(text: string): Line[] {
  const out: Line[] = [];
  for (const raw of text.split("\n")) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw);
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(raw);
    const number = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(raw);
    const quote = /^>\s?(.*)$/.exec(raw);
    if (heading) out.push({ kind: "heading", level: heading[1]!.length, text: heading[2]! });
    else if (bullet) out.push({ kind: "bullet", level: Math.floor(bullet[1]!.length / 2), text: bullet[2]! });
    else if (number) out.push({ kind: "number", level: Math.floor(number[1]!.length / 2), mark: number[2]!, text: number[3]! });
    else if (quote) out.push({ kind: "quote", level: 0, text: quote[1]! });
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) continue;
    else {
      const last = out.at(-1);
      // A paragraph's lines join; a blank line starts a new one.
      if (raw.trim() && last?.kind === "text" && last.text) last.text += `\n${raw}`;
      else out.push({ kind: "text", level: 0, text: raw.trim() });
    }
  }
  return out.filter((line, i, all) => line.text || (i > 0 && all[i - 1]!.text));
}

/** Prose split into plain runs and `inline code`. */
export interface InlineRun {
  kind: "text" | "code" | "bold" | "link";
  text: string;
  /** Only for links the browser can open (http/https); file:// and relative links show as plain text. */
  href?: string;
}

/** The inline markdown agents use: `code`, **bold** and [label](url). Everything else stays as text. */
export function inline(text: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) runs.push({ kind: "text", text: text.slice(last, at) });
    if (match[1] !== undefined) runs.push({ kind: "code", text: match[1] });
    else if (match[2] !== undefined) runs.push({ kind: "bold", text: match[2] });
    else if (match[3] !== undefined) {
      const url = match[4] ?? "";
      runs.push(/^https?:\/\//.test(url) ? { kind: "link", text: match[3], href: url } : { kind: "code", text: match[3] });
    }
    last = at + match[0].length;
  }
  if (last < text.length) runs.push({ kind: "text", text: text.slice(last) });
  return runs;
}

/** A command split so that a long quoted argument written in markdown can show formatted. */
export interface CommandPart {
  text: string;
  markdown?: boolean;
}

const MARKDOWN_HINT = /^\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s)|\*\*[^*\n]+\*\*/m;

/** Finds the quoted arguments ('…' or "…") of a shell command; a long multi-line one with markdown becomes its own part. */
export function commandParts(command: string): CommandPart[] {
  const parts: CommandPart[] = [];
  let plain = "";
  let i = 0;
  while (i < command.length) {
    const quote = command[i];
    if (quote !== "'" && quote !== '"') {
      plain += command[i++];
      continue;
    }
    // The quoted argument, up to its closing quote (a double-quoted one may escape quotes with a backslash).
    let j = i + 1;
    let value = "";
    while (j < command.length && command[j] !== quote) {
      if (quote === '"' && command[j] === "\\" && j + 1 < command.length) {
        value += command[j + 1];
        j += 2;
      } else value += command[j++];
    }
    const raw = command.slice(i, Math.min(j + 1, command.length));
    i = j + 1;
    if (value.length > 80 && value.includes("\n") && MARKDOWN_HINT.test(value)) {
      if (plain) parts.push({ text: plain });
      plain = "";
      parts.push({ text: value.trim(), markdown: true });
    } else plain += raw;
  }
  if (plain.trim()) parts.push({ text: plain });
  return parts.length ? parts : [{ text: command }];
}

/** A tool title without the kind word the agent often repeats ("Read sum.js" under kind read). */
export function toolTitle(title: string, kind?: string): string {
  if (!kind) return title;
  const stripped = title.replace(new RegExp(`^${kind}\\s+`, "i"), "");
  return stripped || title;
}
