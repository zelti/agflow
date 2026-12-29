// A board adapter: where the tickets live. Kit 2.4 replaced boards/<name>.sh with these classes;
// the commands (kit/ticket.ts) only talk to this interface. See docs/boards.md.

/** One line per ticket, "#<n>\t<title>", oldest first. */
export type TicketLines = string[];

export interface Board {
  /** One line for the rules: where the tickets live and how to read one. */
  describe(): string;
  /** Open tickets nobody took and nobody blocked. */
  available(): TicketLines;
  /** Open tickets taken by that session. */
  mine(session: string): TicketLines;
  /** Who took the ticket ("" when nobody; several joined by ","). */
  owner(n: string): string;
  /** Prints the ticket: title, state, body and comments. */
  show(n: string): void;
  /** Claims it for the session and moves it to In Progress; fails if another session got it first. */
  take(n: string, session: string, branch: string): void;
  release(n: string, session: string): void;
  /** Merged into the integration branch: marked ready, published when the user asks to deploy. */
  done(n: string, session: string): void;
  /** Tickets in the integration branch, not yet published. */
  pending(): TicketLines;
  /** The line of a ticket's PR that ties it to the ticket. */
  prRef(n: string): string;
  /** Lines for the release PR's body, one per ticket. */
  releaseRefs(numbers: string[]): string[];
  /** After the release PR is merged: close them. */
  released(numbers: string[]): void;
  /** Creates a ticket and returns its number. */
  create(title: string, body: string): string;
  /** Replaces a ticket's title, body or both; what is not given stays as it was. */
  rewrite(n: string, change: { title?: string; body?: string }): void;
  comment(n: string, text: string): void;
  block(n: string, question: string): void;
  unblock(n: string): void;
  /** Available, in progress, blocked and ready-not-published, in one call. */
  summary(): string[];
}
