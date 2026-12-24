import { expect, test } from "bun:test";
import { splitTicketText, ticketDetail } from "../src/shared/ticket-text.ts";

const PLAN = "## Plan\n\n1. Do it\n\n## Estimate\n\n```yaml\nsize: M\nrisk: medium\n```";

test("local board: the request, the plan and the other comments apart", () => {
  const body = `Qué: X\n\n---\n\nListo cuando: Y\n\n--- 2026-12-24T15:21:19\n${PLAN}\n\n--- 2026-12-24T15:30:52\nMerged into develop.`;
  const got = ticketDetail({ number: 5, title: "T", state: "in-develop", body });
  expect(got.request).toBe("Qué: X\n\n---\n\nListo cuando: Y");
  expect(got.plan).toBe("## Plan\n\n1. Do it");
  expect(got.estimate).toMatchObject({ size: "M", risk: "medium" });
  expect(got.notes).toEqual([{ at: "2026-12-24T15:30:52", text: "Merged into develop." }]);
  // The plan agflow saved wins, and an older one on the board stays among the comments.
  const saved = ticketDetail({ number: 5, title: "T", state: "todo", body }, "Another plan");
  expect(saved.plan).toBe("Another plan");
  expect(saved.notes).toHaveLength(2);
});

test("GitHub: comments keep their author and lose gh's marks", () => {
  const note = (who: string, text: string) => `author:\t${who}\nassociation:\towner\nedited:\tfalse\nstatus:\tnone\n--\n${text}\n--\n`;
  const body = `Asks for X\n\n--- comments\n${note("ana", PLAN)}${note("luis", "Done\n\n--\n\nin abc")}`.trimEnd();
  expect(splitTicketText(body)).toEqual({ request: "Asks for X", notes: [{ author: "ana", text: PLAN }, { author: "luis", text: "Done\n\n--\n\nin abc" }] });
  expect(ticketDetail({ number: 1, title: "T", state: "open", body }).notes).toHaveLength(1);
});

test("a ticket with nothing written", () => {
  expect(ticketDetail({ number: 1, title: "T", state: "todo" })).toEqual({ number: 1, title: "T", state: "todo", request: "", notes: [] });
});
