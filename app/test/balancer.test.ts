import { expect, test } from "bun:test";
import { levelOf, parseEstimate, parsePick, standing, suggest, type Estimate } from "../src/shared/balancer.ts";
import type { Pool, QuotaSnapshot } from "../src/shared/types.ts";

const NOW = new Date("2026-12-22T12:00:00Z");
const q = (pool: Pool, five: number, week = 1, resets?: string): QuotaSnapshot => ({
  pool, fiveHourRemaining: five, weeklyRemaining: week, readAt: NOW.toISOString(), source: "agy-usage",
  ...(resets ? { fiveHourResetsAt: resets } : {}),
});
const est = (over: Partial<Estimate> = {}): Estimate => ({ size: "M", risk: "medium", areas: [], sensitive: false, ...over });

test("reads the estimate block of a plan, in English or Spanish, with comments and manual picks", () => {
  const plan = `**Plan**\n- Approach: x\n\n## Estimación\n\n\`\`\`yaml\nsize: L              # S | M | L | XL\nrisk: high\nareas: [backend, "db"]\nfiles: 4\nsensitive: sí\nwork: agy:gemini/gemini-4-neon-medium\nplan: claude-code/opus:high\n\`\`\`\n`;
  expect(parseEstimate(plan)).toEqual({
    size: "L", risk: "high", areas: ["backend", "db"], files: 4, sensitive: true,
    work: { agent: "agy", model: "gemini-4-neon-medium" },
    plan: { agent: "claude", model: "opus", effort: "high" },
  });
  expect(parseEstimate("## Estimate\n```\nsize: s\n```")?.size).toBe("S");
  expect(parseEstimate("no block here")).toBeUndefined();
  expect(parseEstimate("## Estimate\n```yaml\nsize: huge\n```")).toBeUndefined();
  // The last block wins (a plan revised later on the ticket).
  expect(parseEstimate("## Estimate\n```yaml\nsize: S\n```\n## Estimate\n```yaml\nsize: XL\n```")?.size).toBe("XL");
});

test("manual picks name an agent or one of its pools", () => {
  expect(parsePick("agy/gemini-4-hydrogen-medium")).toEqual({ agent: "agy", model: "gemini-4-hydrogen-medium" });
  expect(parsePick("claude/sonnet")).toEqual({ agent: "claude", model: "sonnet" });
  expect(parsePick("codex/gpt")).toBeUndefined();
});

test("rules can only raise the level", () => {
  expect(levelOf(est({ size: "S" })).level).toBe(0);
  expect(levelOf(est({ size: "S", areas: ["migrations"] })).level).toBe(2);
  expect(levelOf(est({ size: "S", files: 12 })).level).toBe(2);
  expect(levelOf(est({ size: "M", sensitive: true })).level).toBe(2);
  expect(levelOf(est({ size: "M", risk: "high" })).level).toBe(3);
  expect(levelOf(est({ size: "XL", areas: ["auth"] })).level).toBe(3);
  expect(levelOf(est({ size: "S", areas: ["auth"] })).reasons).toContain("touches auth");
});

test("availability is the lower window, unless the 5-hour one resets soon", () => {
  expect(standing("agy:gemini", [q("agy:gemini", 0.5, 0.8)], NOW)).toEqual({ pool: "agy:gemini", available: 0.5, band: "ok" });
  expect(standing("agy:gemini", [q("agy:gemini", 0.1, 0.8, "2026-12-22T12:30:00Z")], NOW).available).toBe(0.8);
  expect(standing("agy:gemini", [q("agy:gemini", 0.2)], NOW).band).toBe("low");
  expect(standing("agy:gemini", [q("agy:gemini", 0.1)], NOW).band).toBe("reserve");
  expect(standing("claude-code", [], NOW).band).toBe("unknown");
});

test("suggests the pool with the most quota left among those with a model for the level", () => {
  const quota = [q("agy:gemini", 0.9), q("agy:claude", 0.6), q("claude-code", 0.5)];
  const s = suggest({ role: "worker", estimate: est({ size: "M" }), quota, now: NOW })!;
  expect(s.choice).toEqual({ agent: "agy", pool: "agy:gemini", model: "gemini-4-hydrogen-high" });
  expect(s.line).toBe("M → Antigravity · Hydrogen high (agy:gemini 90% · agy:claude 60% · claude-code 50%)");
  expect(s.manual).toBe(false);
});

test("keeps pools under 15% in reserve and avoids low ones", () => {
  const quota = [q("agy:gemini", 0.1), q("agy:claude", 0.2), q("claude-code", 0.6)];
  const s = suggest({ role: "worker", estimate: est({ size: "S" }), quota, now: NOW })!;
  expect(s.choice.pool).toBe("claude-code");
  expect(s.reasons).toContain("agy:gemini kept in reserve");
  expect(suggest({ role: "worker", estimate: est(), quota: [q("agy:gemini", 0.1), q("agy:claude", 0.05), q("claude-code", 0.1)], now: NOW })).toBeUndefined();
});

test("spares Claude Code on big tickets while Antigravity's Claude is fine", () => {
  const quota = [q("agy:gemini", 0.05), q("agy:claude", 0.4), q("claude-code", 0.95)];
  expect(suggest({ role: "worker", estimate: est({ size: "L" }), quota, now: NOW })!.choice.pool).toBe("agy:claude");
  expect(suggest({ role: "worker", estimate: est({ size: "S" }), quota, now: NOW })!.choice.pool).toBe("claude-code");
});

test("excluded models and pools are never suggested", () => {
  const quota = [q("agy:gemini", 0.9), q("agy:claude", 0.6), q("claude-code", 0.5)];
  const s = suggest({ role: "worker", estimate: est(), quota, excluded: ["agy:gemini"], now: NOW })!;
  expect(s.choice.pool).toBe("agy:claude");
});

test("a pick on the ticket wins; the planner works one level up, capped at high", () => {
  const quota = [q("agy:gemini", 0.9), q("agy:claude", 0.9), q("claude-code", 0.9)];
  const manual = suggest({ role: "worker", estimate: est({ work: { agent: "claude", model: "opus" } }), quota, now: NOW })!;
  expect(manual).toMatchObject({ manual: true, choice: { agent: "claude", model: "opus", pool: "claude-code" } });
  const plan = suggest({ role: "planner", estimate: est({ size: "XL" }), quota, now: NOW })!;
  expect(plan.level).toBe(2);
  const before = suggest({ role: "planner", quota, now: NOW })!;
  expect(before.reasons[0]).toBe("no estimate yet: normal level");
});

test("Antigravity's big tickets go to its Orchestrator, small ones stay on Hydrogen", async () => {
  const { WORK_TABLE } = await import("../src/shared/balancer.ts");
  const { modelLabel } = await import("../src/shared/agents.ts");
  expect(WORK_TABLE[0]["agy:gemini"].model).toBe("gemini-4-hydrogen-medium");
  expect(WORK_TABLE[2]["agy:gemini"].model).toBe("gemini-pro-orchestrator-neon");
  expect(WORK_TABLE[3]["agy:gemini"].model).toBe("gemini-pro-orchestrator");
  expect(modelLabel("gemini-pro-orchestrator")).toBe("Orchestrator Carbon");
  expect(modelLabel("gemini-pro-orchestrator-neon")).toBe("Orchestrator Neon");
});

test("an Antigravity session in a worktree also gets the main checkout and the kit", async () => {
  const { workspaceDirs } = await import("../src/daemon/agents/agy.ts");
  const dirs = workspaceDirs("/p/proj/.worktrees/t59");
  expect(dirs[0]).toBe("/p/proj");
  expect(dirs).toHaveLength(2);
  expect(workspaceDirs("/p/proj")).toHaveLength(1);
});

test("a planned ticket is built one level lower, except high risk or sensitive; a stuck worker's floor holds", () => {
  const quota = [q("agy:gemini", 0.9), q("agy:claude", 0.3), q("claude-code", 0.3)];
  const l = est({ size: "L", risk: "medium", areas: ["backend", "db", "frontend"], files: 15 });
  expect(suggest({ role: "worker", estimate: l, quota, now: NOW })!.choice.model).toBe("gemini-pro-orchestrator-neon");
  const planned = suggest({ role: "worker", estimate: l, quota, now: NOW, hasPlan: true })!;
  expect(planned.choice.model).toBe("gemini-4-hydrogen-high");
  expect(planned.reasons).toContain("planned: one level lower to build");
  expect(suggest({ role: "worker", estimate: est({ size: "M" }), quota, now: NOW, hasPlan: true })!.choice.model).toBe("gemini-4-hydrogen-medium");
  expect(suggest({ role: "worker", estimate: est({ size: "S" }), quota, now: NOW, hasPlan: true })!.level).toBe(0);
  expect(suggest({ role: "worker", estimate: { ...l, risk: "high" }, quota, now: NOW, hasPlan: true })!.level).toBe(3);
  expect(suggest({ role: "worker", estimate: { ...l, sensitive: true }, quota, now: NOW, hasPlan: true })!.level).toBe(2);
  expect(suggest({ role: "worker", estimate: l, quota, now: NOW, hasPlan: true, minLevel: 2 })!.level).toBe(2);
  // The planner does not change.
  expect(suggest({ role: "planner", estimate: l, quota, now: NOW, hasPlan: true })!.level).toBe(2);
});
