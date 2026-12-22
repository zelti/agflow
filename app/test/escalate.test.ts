import { describe, expect, test } from "bun:test";
import { escalationPlanner, needsUser, parseBoardSummary, workerOutcome } from "../src/daemon/escalate.ts";
import type { QuotaSnapshot, SessionInfo } from "../src/shared/types.ts";

const BOARD = [
  "Available:",
  "  #3\tFree",
  "In progress:",
  "  #7\tTaken\t[claude-ab12-t7] updated 2026-12-21",
  "Blocked:",
  "  #9\tWaiting",
  "In develop, not published:",
  "  #5\tMerged",
  "Open PRs:",
  "  #12\tFix\tfeat/7-x → develop\tCI: SUCCESS",
].join("\n");

describe("where a worker left its ticket", () => {
  test("crew ticket board: blocked and merged tickets", () => {
    expect(parseBoardSummary(BOARD)).toEqual({ blocked: [9], ready: [5] });
  });

  test("done, blocked, PR open, or stuck", async () => {
    const probe = (pr?: string) => ({ board: async () => parseBoardSummary(BOARD), openPr: async () => pr });
    expect(await workerOutcome(5, probe())).toBe("done");
    expect(await workerOutcome(9, probe())).toBe("blocked");
    expect(await workerOutcome(7, probe("https://x/pull/12"))).toBe("pr-open");
    expect(await workerOutcome(7, probe())).toBe("stuck");
  });
});

describe("the planner called in", () => {
  const full = (pool: QuotaSnapshot["pool"], left = 0.9): QuotaSnapshot =>
    ({ pool, fiveHourRemaining: left, weeklyRemaining: left, source: "agy-usage", readAt: new Date().toISOString() }) as QuotaSnapshot;
  const worker = (pool: SessionInfo["choice"]["pool"], agent: SessionInfo["choice"]["agent"], model: string) =>
    ({ id: "w1", ticket: 7, choice: { agent, model, pool } }) as SessionInfo;

  test("comes from the other company, at the high level", () => {
    const quota = [full("agy:gemini"), full("agy:claude"), full("claude-code")];
    const forGemini = escalationPlanner(worker("agy:gemini", "agy", "gemini-4-hydrogen-medium"), undefined, quota, []);
    expect(forGemini?.choice.pool).not.toBe("agy:gemini");
    expect(forGemini?.level).toBe(2);
    const forClaude = escalationPlanner(worker("claude-code", "claude", "sonnet"), undefined, quota, []);
    expect(forClaude?.choice.pool).toBe("agy:gemini");
  });

  test("falls back to the same company when the other one is in reserve", () => {
    const quota = [full("agy:gemini"), full("agy:claude", 0.05), full("claude-code", 0.05)];
    const planner = escalationPlanner(worker("agy:gemini", "agy", "gemini-4-hydrogen-medium"), undefined, quota, []);
    expect(planner?.choice.pool).toBe("agy:gemini");
  });
});

test("a planner that says only the user can help stops the escalation", () => {
  expect(needsUser("NEEDS USER: give the worker access to forge.\n\nWhat went wrong: ...")).toBe(true);
  expect(needsUser("**NEEDS USER:** pick a provider")).toBe(true);
  expect(needsUser("What went wrong: the tests fail.\nNext steps: ...")).toBe(false);
});
