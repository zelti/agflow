import { expect, test } from "bun:test";
import { AGENTS } from "../src/shared/agents.ts";
import { ROLE_POLICIES } from "../src/shared/roles.ts";
import { AGENT_KINDS, POOLS, ROLES } from "../src/shared/types.ts";
import { allDrivers, driverFor } from "../src/daemon/agents/index.ts";

test("every agent kind has its data and a driver built on it", () => {
  for (const kind of AGENT_KINDS) {
    const driver = driverFor(kind);
    expect(driver.kind).toBe(kind);
    expect(AGENTS[kind].kind).toBe(kind);
    expect(driver.label).toBe(AGENTS[kind].label);
  }
  expect(allDrivers().map((d) => d.kind).sort()).toEqual([...AGENT_KINDS].sort());
});

test("each agent's models spend one of its own pools, and every pool belongs to one agent", () => {
  for (const agent of Object.values(AGENTS)) {
    expect(agent.models.map((m) => m.id)).toContain(agent.defaultModel);
    for (const model of agent.models) expect(agent.pools).toContain(agent.poolOf(model.id));
  }
  for (const pool of POOLS) expect(Object.values(AGENTS).filter((a) => a.pools.includes(pool))).toHaveLength(1);
});

test("each pool is read by its agent: polled or pushed", () => {
  for (const driver of allDrivers()) expect(Boolean(driver.readQuota) || Boolean(driver.quotaFromNotification)).toBe(true);
});

test("read-only and writing sessions get different ACP modes", () => {
  for (const driver of allDrivers()) expect(driver.modeFor(true)).not.toBe(driver.modeFor(false));
});

test("role policies are consistent", () => {
  expect(Object.keys(ROLE_POLICIES).sort()).toEqual([...ROLES].sort());
  for (const [role, rules] of Object.entries(ROLE_POLICIES)) {
    if (rules.worktree) expect(rules.ticket).toBe(true);
    if (rules.savesPlan) expect(rules.writes).toBe(false);
    if (rules.allowChangesAs) {
      expect(rules.writes).toBe(false);
      expect(ROLE_POLICIES[rules.allowChangesAs].writes).toBe(true);
      expect(rules.allowChangesAs).not.toBe(role);
    }
  }
});

test("the agent's resume command names its conversation", () => {
  expect(AGENTS.agy.resumeCommand("/p", "abc")).toBe("cd /p && agy --conversation abc");
  expect(AGENTS.claude.resumeCommand("/p", "abc")).toBe("cd /p && claude --resume abc");
});
