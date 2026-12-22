import { describe, expect, test } from "bun:test";
import { MODEL_GROUPS, MODEL_PRESETS, presetBody, presetShort, presetValue } from "../web/src/models.ts";

describe("web MODEL_PRESETS", () => {
  test("starts with the empty default and offers each model at each of its levels", () => {
    expect(MODEL_PRESETS[0]).toEqual({ value: "" });
    const values = MODEL_PRESETS.map((p) => p.value);
    // Antigravity: the level is in the model id.
    expect(values).toContain("agy:gemini-4-hydrogen-high");
    expect(values).toContain("agy:gemini-helium-xhigh");
    expect(values).toContain("agy:claude-sonnet-5-5-low");
    expect(values).toContain("agy:gemini-pro-orchestrator-neon");
    // Claude Code: the level is the effort.
    expect(values).toContain("claude:sonnet:high");
    expect(values).toContain("claude:haiku");
    expect(new Set(values).size).toBe(values.length);
  });

  test("groups by the quota pool each preset spends", () => {
    expect(MODEL_GROUPS.map((g) => g.pool)).toEqual(["agy:gemini", "agy:claude", "claude-code"]);
    expect(MODEL_GROUPS.find((g) => g.pool === "agy:claude")!.presets.every((p) => p.model?.startsWith("claude-"))).toBe(true);
    const sonnetHigh = MODEL_PRESETS.find((p) => p.value === "claude:sonnet:high")!;
    expect(presetShort(sonnetHigh, (level) => level)).toBe("Sonnet · high");
  });

  test("presetBody gives agent, model and effort; presetValue finds a saved choice", () => {
    expect(presetBody("")).toEqual({});
    expect(presetBody("unknown:model")).toEqual({});
    expect(presetBody("agy:gemini-4-neon-high")).toEqual({ agent: "agy", model: "gemini-4-neon-high" });
    expect(presetBody("claude:opus:low")).toEqual({ agent: "claude", model: "opus", effort: "low" });
    expect(presetValue("claude", "sonnet", "high")).toBe("claude:sonnet:high");
    expect(presetValue("agy", "claude-opus-5-5-medium")).toBe("agy:claude-opus-5-5-medium");
    expect(presetValue(undefined, "x")).toBe("");
  });
});
