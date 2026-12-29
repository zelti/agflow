// crew ticket: tickets on the board (kit 2.4: in TypeScript; was core/ticket.sh).

import { boardFor } from "./boards/index.ts";
import type { KitConf } from "./conf.ts";
import { prCreate, prSummary } from "./host.ts";
import { checkNumber, checkSession, KitError, sessionAuto, sessionId, sessionKind } from "./session.ts";
import { create, remove } from "./worktree.ts";

export const TICKET_USAGE = `Tickets on the board (the board adapter decides where they live).

<session> names the agent session. Give the name the user chose (e.g. their terminal tab's) or
leave it out: flow then uses <agent>-<4 chars of the session id>-t<n>, e.g. claude-fd71-t12.

  crew ticket whoami [<n>]                the automatic session name (for ticket <n>)
  crew ticket available                  open tickets nobody took
  crew ticket mine <session>             open tickets taken by that session
  crew ticket show <n>                   title, state and body of a ticket
  crew ticket take <n> [<session>] <branch>  claim it, move it to In Progress, create .worktrees/t<n>
  crew ticket release <n> [<session>]    back to Todo (only your own tickets)
  crew ticket done <n> [<session>]       after the merge into the integration branch: mark it in-develop
  crew ticket finish <n>                 delete the worktree, its site, its databases and local branch
  crew ticket block <n> "<question>"     comment the question and mark the ticket blocked
  crew ticket unblock <n>                remove the blocked mark once the user answered
  crew ticket comment <n> "<text>"       comment on a ticket
  crew ticket pending                    tickets in the integration branch, not yet published
  crew ticket board                      summary: available, in progress, blocked, in-develop, open PRs
  crew ticket publish                    ONLY when the user asked to deploy: open the release PR
  crew ticket published                  after the release PR is merged: close the published tickets
  crew ticket new [--number] "<title>" "<body>"  create a ticket; --number prints only its number
  crew ticket edit <n> [--title "<title>"] [--body "<body>"]  replace its title, its body or both`;

const need = (value: string | undefined, what: string): string => {
  if (!value) throw new KitError(what);
  return value;
};

const numbersOf = (lines: string[]) => lines.map((l) => /^#(\d+)/.exec(l)?.[1]).filter((n): n is string => !!n);

const print = (lines: string[]) => {
  if (lines.length) console.log(lines.join("\n"));
};

/** Runs `crew ticket <args…>`; returns the exit code. Errors are KitError (printed by the caller). */
export function runTicket(args: string[], conf: KitConf, env: NodeJS.ProcessEnv = process.env): number {
  const [cmd, ...rest] = args;
  const board = () => boardFor(conf);
  switch (cmd) {
    case "whoami": {
      if (rest[0]) {
        const name = sessionAuto(conf, checkNumber(rest[0]), env);
        if (!name) throw new KitError("Can't tell which session this is (no agent or session id in the environment).");
        console.log(name);
      } else {
        const kind = sessionKind(conf, env);
        const id = sessionId(conf, env);
        if (!kind || !id) throw new KitError("Can't tell which session this is (no agent or session id in the environment).");
        console.log(`${kind}-${id}-t<n>`);
      }
      return 0;
    }
    case "available":
      print(board().available());
      return 0;
    case "mine":
      print(board().mine(checkSession(conf, need(rest[0], "Missing the session name"), undefined, env)));
      return 0;
    case "show":
      board().show(checkNumber(rest[0]));
      return 0;
    case "take": {
      const n = checkNumber(rest[0]);
      let session: string;
      let branch: string;
      if (rest.length >= 3) {
        session = checkSession(conf, rest[1], n, env);
        branch = rest[2]!;
      } else {
        session = checkSession(conf, "", n, env);
        branch = need(rest[1], `Missing branch, e.g. feat/${n}-short-description`);
      }
      const b = board();
      const owner = b.owner(n);
      if (owner && owner !== session) throw new KitError(`Ticket #${n} is already taken by: ${owner}. Pick another one.`);
      b.take(n, session, branch);
      console.log(`Ticket #${n} taken by ${session} and moved to In Progress.`);
      console.log(`Session: ${session} (tell the user, so they can name their terminal tab the same).`);
      return create(conf, n, branch, env);
    }
    case "release": {
      const n = checkNumber(rest[0]);
      const session = checkSession(conf, rest[1], n, env);
      const b = board();
      if (b.owner(n) !== session) throw new KitError(`Ticket #${n} does not belong to ${session}; not releasing it.`);
      b.release(n, session);
      console.log(`Ticket #${n} is back in Todo.`);
      return 0;
    }
    case "done": {
      const n = checkNumber(rest[0]);
      board().done(n, checkSession(conf, rest[1], n, env));
      console.log(`Ticket #${n} marked ${conf.get("LABEL_READY")}. It is published when the user asks to deploy.`);
      return 0;
    }
    case "finish":
      return remove(conf, checkNumber(rest[0]), env);
    case "block": {
      const n = checkNumber(rest[0]);
      board().block(n, need(rest[1], "Missing the question for the user"));
      console.log(`Ticket #${n} marked ${conf.get("LABEL_BLOCKED")}. Ask the user the same question.`);
      return 0;
    }
    case "unblock": {
      const n = checkNumber(rest[0]);
      board().unblock(n);
      console.log(`Ticket #${n} is no longer ${conf.get("LABEL_BLOCKED")}.`);
      return 0;
    }
    case "comment": {
      const n = checkNumber(rest[0]);
      board().comment(n, need(rest[1], "Missing the comment text"));
      return 0;
    }
    case "pending":
      print(board().pending());
      return 0;
    case "board":
      print([...board().summary(), ...prSummary(conf.get("REPO"))]);
      return 0;
    case "publish": {
      const integration = conf.get("INTEGRATION_BRANCH");
      const release = conf.get("RELEASE_BRANCH");
      if (!conf.get("REPO")) {
        throw new KitError(`No REPO in the project's conf: merge ${integration} into ${release} by hand, then run 'crew ticket published'.`);
      }
      const b = board();
      const numbers = numbersOf(b.pending());
      let refs = "No tickets marked.";
      if (numbers.length === 0) {
        process.stderr.write(`agflow: No ticket is marked ${conf.get("LABEL_READY")}. Make sure ${integration} has changes before publishing.\n`);
      } else {
        refs = b.releaseRefs(numbers).join("\n");
      }
      prCreate(conf.get("REPO"), release, integration, `Publish ${integration} to ${release}`, `Deploy requested by the user.\n\n${refs}`);
      return 0;
    }
    case "published": {
      const b = board();
      const numbers = numbersOf(b.pending());
      if (numbers.length) b.released(numbers);
      console.log(`Published tickets closed: ${numbers.join(" ") || "none"}.`);
      return 0;
    }
    case "new": {
      const onlyNumber = rest[0] === "--number";
      const [title, body] = onlyNumber ? rest.slice(1) : rest;
      const n = board().create(need(title, "Missing the title"), body ?? "");
      console.log(onlyNumber ? n : `Created ticket #${n}: ${title}`);
      return 0;
    }
    case "edit": {
      const n = checkNumber(rest[0]);
      const change: { title?: string; body?: string } = {};
      for (let i = 1; i < rest.length; i += 2) {
        const flag = rest[i];
        if (flag !== "--title" && flag !== "--body") throw new KitError(`Unknown option: ${flag}. Use --title "<title>" and --body "<body>".`);
        const what = flag === "--title" ? "title" : "body";
        const text = rest[i + 1];
        // Never emptied by mistake (an unset variable, a missing quote).
        if (!text?.trim()) throw new KitError(`Missing the new ${what}`);
        change[what] = text;
      }
      if (!change.title && !change.body) throw new KitError("Nothing to change: give --title, --body or both");
      board().rewrite(n, change);
      console.log(`Ticket #${n}: ${Object.keys(change).join(" and ")} replaced.`);
      return 0;
    }
    case "help":
    case "-h":
    case "--help":
      console.log(TICKET_USAGE);
      return 0;
    default:
      console.log(TICKET_USAGE);
      return 1;
  }
}
