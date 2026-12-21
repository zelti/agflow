import { expect, test } from "bun:test";
import { chooseModel, poolOf } from "../src/daemon/config.ts";

test("pools follow the agent and the model family", () => {
  expect(poolOf("agy", "gemini-4-hydrogen-medium")).toBe("agy:gemini");
  expect(poolOf("agy", "claude-opus-5-5-medium")).toBe("agy:claude");
  expect(poolOf("claude", "opus")).toBe("claude-code");
});

test("defaults, config and flags, in that order of strength", () => {
  expect(chooseModel("coordinator", {})).toEqual({ agent: "agy", pool: "agy:gemini", model: "gemini-4-hydrogen-medium" });
  expect(chooseModel("planner", {}).pool).toBe("agy:claude");
  const config = { roles: { worker: { agent: "claude" as const, model: "sonnet", effort: "high" } } };
  expect(chooseModel("worker", config)).toEqual({ agent: "claude", pool: "claude-code", model: "sonnet", effort: "high" });
  expect(chooseModel("worker", config, { model: "opus" }).model).toBe("opus");
  // Switching agent does not carry the other agent's model over.
  expect(chooseModel("worker", config, { agent: "agy" })).toEqual({ agent: "agy", pool: "agy:gemini", model: "gemini-4-hydrogen-medium" });
});

test("excluded models and pools are never chosen", () => {
  expect(() => chooseModel("planner", { excluded: ["agy:claude"] })).toThrow(/excluded/);
  expect(() => chooseModel("worker", { excluded: ["gemini-4-hydrogen-medium"] })).toThrow(/excluded/);
});
