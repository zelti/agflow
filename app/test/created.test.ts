import { expect, test } from "bun:test";
import { createdTickets, outputOf } from "../src/daemon/created.ts";

test("the created tickets are read from what the command printed", () => {
  expect(createdTickets('.agflow/crew ticket new "A" "B"', "Created ticket #12: A\n")).toEqual([{ ticket: 12 }]);
  expect(createdTickets(".agflow/crew ticket new --number 'A' 'Depende de #3, #4\n\nQué: x'", "12\n")).toEqual([{ ticket: 12, after: [3, 4] }]);
  // Two in one command: whose dependency it is cannot be told.
  expect(createdTickets('.agflow/crew ticket new --number "A" "" && .agflow/crew ticket new --number "B" "Depends on #1"', "12\r\n13\r\n")).toEqual([{ ticket: 12 }, { ticket: 13 }]);
});

test("another command, a failed one or one with no output creates nothing", () => {
  expect(createdTickets(".agflow/crew ticket show 12", "12\n")).toEqual([]);
  expect(createdTickets('.agflow/crew ticket new "A" "B"', "12\n")).toEqual([]);
  expect(createdTickets('.agflow/crew ticket new --number "A" "B"', "Command exited with code 1.\n\nMissing the title\n")).toEqual([]);
  expect(outputOf(undefined)).toBe("");
  expect(outputOf({ exit_code: 0 })).toBe("");
});
