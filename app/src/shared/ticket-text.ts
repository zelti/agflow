// What `crew ticket show` prints after the ticket's header, taken apart: what the ticket asks for, and the comments
// on it (the plan is usually one of them). Pure; both boards' formats.

import { parseEstimate, type Estimate } from "./balancer.ts";

export interface TicketNote {
  /** When it was written (local board only). */
  at?: string;
  /** Who wrote it (GitHub only). */
  author?: string;
  text: string;
}

/** A ticket with all that is written on it, for the user to judge the plan or the finished work. */
export interface TicketDetail {
  number: number;
  title: string;
  state: string;
  request: string;
  plan?: string;
  estimate?: Estimate;
  /** The other comments, oldest first. */
  notes: TicketNote[];
}

const LOCAL_NOTE = /^--- (\d{4}-\d\d-\d\dT[\d:.]+Z?)$/m;
const GITHUB_NOTE = /^author:\t(.*)\nassociation:\t.*\nedited:\t.*\nstatus:\t.*\n--$/m;

export function splitTicketText(body: string): { request: string; notes: TicketNote[] } {
  const [issue, comments] = body.split(/^--- comments$/m, 2);
  const github = comments !== undefined;
  // split() with one group: text, mark, text, mark, text…
  const [first = "", ...rest] = (github ? comments : body).split(github ? GITHUB_NOTE : LOCAL_NOTE);
  const notes: TicketNote[] = [];
  for (let i = 0; i + 1 < rest.length; i += 2) {
    const text = rest[i + 1]!.trim();
    if (github) notes.push({ author: rest[i]!, text: text.replace(/\n?^--$\s*$(?![\s\S])/m, "").trim() });
    else notes.push({ at: rest[i]!, text });
  }
  return { request: (github ? issue! : first).trim(), notes: notes.filter((n) => n.text) };
}

/** Puts the ticket together; `saved` is the plan agflow keeps, else the last comment with an estimate is the plan. */
export function ticketDetail(ticket: { number: number; title: string; state: string; body?: string }, saved?: string): TicketDetail {
  const { request, notes } = splitTicketText(ticket.body ?? "");
  const full = saved?.trim() || notes.filter((n) => parseEstimate(n.text)).at(-1)?.text;
  const estimate = full ? parseEstimate(full) : undefined;
  // The estimate block is for the balancer: the panel shows it as a line.
  const plan = estimate ? full!.replace(/^#{2,3}\s*(?:estimate|estimaci[oó]n)\s*$\s*```[\s\S]*?```/im, "").trim() : full;
  return {
    number: ticket.number,
    title: ticket.title,
    state: ticket.state,
    request,
    ...(plan ? { plan } : {}),
    ...(estimate ? { estimate } : {}),
    notes: notes.filter((n) => !full || !n.text.includes(full)),
  };
}
