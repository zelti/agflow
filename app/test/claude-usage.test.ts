import { describe, expect, test } from "bun:test";
import { ClaudeUsageReader, parseClaudeUsage, parseUsageReset } from "../src/daemon/quota.ts";

// What `claude -p /usage` printed on 2026-12-22 (Claude Code 2.1.355).
const SAMPLE = `You are currently using your subscription to power your Claude Code usage

Current session: 33% used · 2h 7m of 5h · resets Dec 22, 10:40am (America/Santiago)
Current week (all models): 37% used · day 4 of 7 · resets Dec 25, 5pm (America/Santiago)

What's contributing to your usage?
Last 24h · 963 requests · 4 sessions
  81%  Check which models your subagents use`;

const NOW = new Date("2026-12-22T11:00:00Z"); // 08:00 in Santiago (UTC-3 in December)

describe("claude -p /usage", () => {
  test("reads both windows and their resets", () => {
    expect(parseClaudeUsage(SAMPLE, NOW)).toEqual({
      pool: "claude-code",
      fiveHourRemaining: 0.67,
      weeklyRemaining: 0.63,
      fiveHourResetsAt: "2026-12-22T13:40:00.000Z",
      weeklyResetsAt: "2026-12-25T20:00:00.000Z",
      readAt: NOW.toISOString(),
      source: "claude-usage",
    });
  });

  test("a reset without a date is the next such time; one in January is next year", () => {
    expect(parseUsageReset("7am (America/Santiago)", NOW)).toBe("2026-12-23T10:00:00.000Z");
    expect(parseUsageReset("Jan 2, 9:30pm (America/Santiago)", NOW)).toBe("2027-01-03T00:30:00.000Z");
  });

  test("an unknown format gives no reading, not a wrong one", async () => {
    expect(parseClaudeUsage("Usage is not available for API key accounts.", NOW)).toBeUndefined();
    const reader = new ClaudeUsageReader({ run: async () => "something else", now: () => NOW });
    await expect(reader.read()).rejects.toThrow("format may have changed");
  });

  test("no Claude Code installed: no reading and no error", async () => {
    const reader = new ClaudeUsageReader({ run: async () => undefined as unknown as string });
    expect(await reader.read()).toEqual([]);
  });
});
