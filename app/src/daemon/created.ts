// The tickets a session created, read from what its `crew ticket new` commands printed: each agent reports a command's
// output in its own shape, and the panel offers to plan them when a coordinator is done.

import { parseDeps } from "./autopilot.ts";
import type { Json } from "./acp.ts";

const NEW_TICKET = /\bcrew["']? ticket new\b/;

/** A finished command's output: Claude Code gives the text itself, Antigravity an object with it. */
export function outputOf(rawOutput: Json | undefined): string {
  if (typeof rawOutput === "string") return rawOutput;
  const output = rawOutput && typeof rawOutput === "object" && !Array.isArray(rawOutput) ? rawOutput.output : undefined;
  return typeof output === "string" ? output : "";
}

/** The tickets a command created, and the ones each depends on ("Depends on #n" in its body, when it created only one). */
export function createdTickets(command: string, output: string): { ticket: number; after?: number[] }[] {
  if (!NEW_TICKET.test(command)) return [];
  // --number prints only the number; without it, "Created ticket #7: <title>".
  const line = command.includes("--number") ? /^(?:Created ticket #)?(\d+)(?::.*)?$/ : /^Created ticket #(\d+):/;
  const tickets = new Set(output.split(/\r?\n/).flatMap((l) => line.exec(l.trim())?.[1] ?? []).map(Number));
  const after = tickets.size === 1 ? parseDeps(command.replace(/["']/g, "\n")) : [];
  return [...tickets].map((ticket) => ({ ticket, ...(after.length ? { after } : {}) }));
}
