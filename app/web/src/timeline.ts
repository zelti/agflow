import type { Pool, Role, SessionEvent, SessionState, StoredEvent } from "./types.ts";

export type Item =
  | { kind: "user"; key: string; text: string }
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

/** Folds the event stream into what the user reads: streamed chunks joined, tool updates merged. */
export class Timeline {
  items: Item[] = [];
  state: SessionState | undefined;
  private tools = new Map<string, Extract<Item, { kind: "tool" }>>();
  private permissions = new Map<string, Extract<Item, { kind: "permission" }>>();

  add(stored: StoredEvent): void {
    const event: SessionEvent = stored.event;
    const key = String(stored.seq);
    const last = this.items.at(-1);
    switch (event.type) {
      case "user":
        this.items.push({ kind: "user", key, text: event.text });
        break;
      case "agent-text":
        if (last?.kind === "agent") last.text += event.text;
        else this.items.push({ kind: "agent", key, text: event.text });
        break;
      case "agent-thought":
        if (last?.kind === "thought") last.text += event.text;
        else this.items.push({ kind: "thought", key, text: event.text });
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
          this.items.push(item);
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
        this.items.push({ kind: "turn", key, stopReason: event.stopReason });
        break;
      case "state":
        this.state = event.state;
        break;
      case "error":
        this.items.push({ kind: "error", key, message: event.message });
        break;
      case "your-review":
        this.items.push({ kind: "your-review", key, pr: event.pr, review: event.review, ...(event.site ? { site: event.site } : {}) });
        break;
      case "paused":
        this.items.push({ kind: "paused", key, reason: event.reason, detail: event.detail, pool: event.pool, ...(event.resetsAt ? { resetsAt: event.resetsAt } : {}) });
        break;
      case "quota":
        break;
    }
  }
}

/** Agent text split into prose and fenced code blocks. */
export function blocks(text: string): { code: boolean; text: string }[] {
  const parts = text.split(/^```[^\n]*\n?/m);
  return parts.map((part, index) => ({ code: index % 2 === 1, text: index % 2 === 1 ? part.replace(/\n$/, "") : part.trim() })).filter((b) => b.text);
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

/** A tool title without the kind word the agent often repeats ("Read sum.js" under kind read). */
export function toolTitle(title: string, kind?: string): string {
  if (!kind) return title;
  const stripped = title.replace(new RegExp(`^${kind}\\s+`, "i"), "");
  return stripped || title;
}
