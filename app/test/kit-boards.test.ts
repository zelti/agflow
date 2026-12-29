import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boardFor } from "../src/kit/boards/index.ts";
import { loadConf } from "../src/kit/conf.ts";
import { checkSession, KitError, sessionAuto } from "../src/kit/session.ts";
import { runTicket } from "../src/kit/ticket.ts";

const PATH = process.env.PATH;
afterEach(() => {
  process.env.PATH = PATH;
});

function project(conf: string): string {
  const root = mkdtempSync(join(tmpdir(), "agflow-board-"));
  writeFileSync(join(root, ".agflow.conf"), conf);
  return root;
}

/** A fake gh: answers `issue list` with ISSUES, logs every call. */
function fakeGh(issues: unknown[]): string {
  const bin = mkdtempSync(join(tmpdir(), "agflow-gh-"));
  const log = join(bin, "log");
  writeFileSync(join(bin, "issues.json"), JSON.stringify(issues));
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\necho "$*" >> "${log}"\ncase "$1 $2" in\n  "issue list") cat "${bin}/issues.json" ;;\n  "issue view") echo '{"labels":[{"name":"agente:claude-ab12-t7"}]}' ;;\nesac\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}:${PATH}`;
  return log;
}

const ISSUES = [
  { number: 9, title: "Blocked one", labels: [{ name: "bloqueado" }], updatedAt: "2026-12-20T10:00:00Z" },
  { number: 7, title: "Taken", labels: [{ name: "agente:claude-ab12-t7" }, { name: "in-progress" }], updatedAt: "2026-12-21T10:00:00Z" },
  { number: 3, title: "Free", labels: [], updatedAt: "2026-12-19T10:00:00Z" },
  { number: 5, title: "Merged", labels: [{ name: "en-develop" }], updatedAt: "2026-12-18T10:00:00Z" },
];
const SPANISH = 'REPO=o/r\nBOARD=github-issues\nLABEL_AGENT_PREFIX="agente:"\nLABEL_BLOCKED=bloqueado\nLABEL_READY=en-develop\n';

describe("github-issues board", () => {
  test("available, owner and the summary read labels as the bash board did", () => {
    fakeGh(ISSUES);
    const board = boardFor(loadConf(project(SPANISH)));
    expect(board.available()).toEqual(["#3\tFree"]);
    expect(board.owner("7")).toBe("claude-ab12-t7");
    expect(board.summary()).toEqual([
      "Available:",
      "  #3\tFree",
      "In progress:",
      "  #7\tTaken\t[claude-ab12-t7] updated 2026-12-21",
      "Blocked:",
      "  #9\tBlocked one",
      "In develop, not published:",
      "  #5\tMerged",
    ]);
  });

  test("block adds the label and comments the question", () => {
    const log = fakeGh(ISSUES);
    boardFor(loadConf(project(SPANISH))).block("3", "¿Qué color?");
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("issue edit 3 --repo o/r --add-label bloqueado");
    expect(calls).toContain("issue comment 3 --repo o/r --body **Blocked, waiting for the user:** ¿Qué color?");
  });
});

describe("ticket edit", () => {
  const quiet = (args: string[], conf: ReturnType<typeof loadConf>) => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      return runTicket(args, conf);
    } finally {
      log.mockRestore();
    }
  };

  test("replaces only what is given, on both boards", () => {
    const conf = loadConf(project("BOARD=local\n"));
    const board = boardFor(conf);
    board.create("First", "old body");
    const ticket = () => JSON.parse(readFileSync(join(conf.root, ".agflow", "board", "board.json"), "utf8")).tickets["1"];
    expect(quiet(["edit", "1", "--title", "Phone field"], conf)).toBe(0);
    expect(ticket()).toMatchObject({ title: "Phone field", body: "old body", state: "todo" });
    quiet(["edit", "1", "--body", "Depends on #2\n\n--title is not an option here"], conf);
    expect(ticket()).toMatchObject({ title: "Phone field", body: "Depends on #2\n\n--title is not an option here" });

    const log = fakeGh([]);
    const github = loadConf(project(SPANISH));
    quiet(["edit", "84", "--title", "Phone field"], github);
    quiet(["edit", "84", "--title", "T", "--body", "B"], github);
    expect(readFileSync(log, "utf8")).toBe("issue edit 84 --repo o/r --title Phone field\nissue edit 84 --repo o/r --title T --body B\n");
  });

  test("an empty text, an unknown option or a missing ticket changes nothing", () => {
    const conf = loadConf(project("BOARD=local\n"));
    boardFor(conf).create("First", "body");
    const before = readFileSync(join(conf.root, ".agflow", "board", "board.json"), "utf8");
    for (const args of [["1"], ["1", "--body"], ["1", "--title", "New", "--body", " "], ["1", "New title"], ["9", "--title", "x"]]) {
      expect(() => quiet(["edit", ...args], conf)).toThrow(KitError);
    }
    expect(readFileSync(join(conf.root, ".agflow", "board", "board.json"), "utf8")).toBe(before);
  });
});

describe("local board and sessions", () => {
  test("new, take, done and the summary", () => {
    const conf = loadConf(project("BOARD=local\n"));
    const board = boardFor(conf);
    expect(board.create("First", "body")).toBe("1");
    expect(board.create("Second", "")).toBe("2");
    board.take("1", "claude-ab12-t1", "feat/1-x");
    expect(() => board.take("1", "other", "feat/1-y")).toThrow("already taken by: claude-ab12-t1");
    expect(board.available()).toEqual(["#2\tSecond"]);
    board.done("1", "claude-ab12-t1");
    expect(board.pending()).toEqual(["#1\tFirst"]);
    expect(board.summary().slice(-2)).toEqual(["In develop, not published:", "  #1\tFirst"]);
  });

  test("session names: automatic, normalized, validated", () => {
    const conf = loadConf(project("BOARD=local\n"));
    expect(sessionAuto(conf, "12", { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "FD71-aa" })).toBe("claude-fd71-t12");
    expect(checkSession(conf, "My Tab", "3", {})).toBe("my-tab");
    expect(() => checkSession(conf, "bad!", "3", {})).toThrow(KitError);
  });
});
