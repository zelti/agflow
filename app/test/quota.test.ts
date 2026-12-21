import { describe, expect, test } from "bun:test";
import { AgyQuotaReader, fromClaudeQuotaUpdate } from "../src/daemon/quota";

// Real fixture captured from `agy usage --json` (agy 1.6.1).
const REAL_AGY_USAGE_JSON = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\tWeekly Limit Remaining\t81%\t2026-12-25T04:02:22Z\nGemini Models\tFive Hour Limit Remaining\t75%\t2026-12-21T01:23:54Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t\n",
  duration_seconds: 0,
  num_turns: 0,
  usage: {
    input_tokens: 0,
    output_tokens: 0,
    thinking_tokens: 0,
    cache_read_tokens: 0,
    total_tokens: 0,
  },
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          description: "Models within this group: Gemini Neon, Gemini Carbon, Gemini Helium, Gemini Hydrogen",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.8111048936843872,
              reset_time: "2026-12-25T04:02:22Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.7542499303817749,
              reset_time: "2026-12-21T01:23:54Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
            },
          ],
        },
      ],
    },
  },
});

const FIXED_NOW = () => new Date("2026-12-20T21:00:00.000Z");

describe("AgyQuotaReader", () => {
  test("parses real agy usage --json into agy:gemini and agy:claude snapshots", async () => {
    const reader = new AgyQuotaReader({
      run: async () => REAL_AGY_USAGE_JSON,
      now: FIXED_NOW,
    });

    const snapshots = await reader.readAgy();
    expect(snapshots).toEqual([
      {
        pool: "agy:gemini",
        fiveHourRemaining: 0.7542499303817749,
        weeklyRemaining: 0.8111048936843872,
        fiveHourResetsAt: "2026-12-21T01:23:54Z",
        weeklyResetsAt: "2026-12-25T04:02:22Z",
        readAt: "2026-12-20T21:00:00.000Z",
        source: "agy-usage",
      },
      {
        pool: "agy:claude",
        fiveHourRemaining: 1,
        weeklyRemaining: 1,
        readAt: "2026-12-20T21:00:00.000Z",
        source: "agy-usage",
      },
    ]);
  });

  test("rejects malformed JSON and non-SUCCESS statuses", async () => {
    const badJson = new AgyQuotaReader({ run: async () => "not-json" });
    await expect(badJson.readAgy()).rejects.toThrow("Invalid JSON");

    const failedStatus = new AgyQuotaReader({
      run: async () => JSON.stringify({ status: "ERROR", command: { name: "usage", data: { groups: [] } } }),
    });
    await expect(failedStatus.readAgy()).rejects.toThrow('status "ERROR"');
  });
});

describe("fromClaudeQuotaUpdate", () => {
  test("converts quota/status_update payload from claude-agent-acp 0.118.1", () => {
    const payload = {
      pools: [
        {
          poolId: "plan",
          label: "Plan usage",
          meters: [
            {
              meterId: "five_hour",
              label: "5-hour limit",
              usedPercent: 15,
              window: "PT5H",
              resetsAt: "2026-12-21T00:50:00.000Z",
              status: "ok",
            },
            {
              meterId: "seven_day",
              label: "Weekly limit",
              usedPercent: 14.5,
              window: "P7D",
              resetsAt: "2026-12-25T20:00:00.000Z",
              status: "ok",
            },
          ],
        },
      ],
    };

    const snap = fromClaudeQuotaUpdate(payload, FIXED_NOW);
    expect(snap).toEqual({
      pool: "claude-code",
      fiveHourRemaining: 0.85,
      weeklyRemaining: 0.855,
      fiveHourResetsAt: "2026-12-21T00:50:00.000Z",
      weeklyResetsAt: "2026-12-25T20:00:00.000Z",
      readAt: "2026-12-20T21:00:00.000Z",
      source: "claude-acp",
    });
  });

  test("handles exceeded meter without usedPercent and clamps out-of-range percentages", () => {
    const payload = {
      pools: [
        {
          poolId: "plan",
          meters: [
            { meterId: "five_hour", status: "exceeded", resetsAt: "2026-12-21T01:00:00.000Z" },
            { meterId: "seven_day", usedPercent: 105 },
          ],
        },
      ],
    };

    const snap = fromClaudeQuotaUpdate(payload, FIXED_NOW);
    expect(snap).toEqual({
      pool: "claude-code",
      fiveHourRemaining: 0,
      weeklyRemaining: 0,
      fiveHourResetsAt: "2026-12-21T01:00:00.000Z",
      readAt: "2026-12-20T21:00:00.000Z",
      source: "claude-acp",
    });
  });

  test("returns undefined for invalid, empty, or partial payloads", () => {
    expect(fromClaudeQuotaUpdate(null, FIXED_NOW)).toBeUndefined();
    expect(fromClaudeQuotaUpdate({ pools: [] }, FIXED_NOW)).toBeUndefined();
    expect(
      fromClaudeQuotaUpdate(
        { pools: [{ poolId: "extra_usage", meters: [{ meterId: "monthly_cap", usedPercent: 10 }] }] },
        FIXED_NOW,
      ),
    ).toBeUndefined();
    expect(
      fromClaudeQuotaUpdate(
        { pools: [{ poolId: "plan", meters: [{ meterId: "five_hour", usedPercent: 20 }] }] },
        FIXED_NOW,
      ),
    ).toBeUndefined();
  });
});
