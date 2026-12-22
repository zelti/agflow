import { describe, expect, test } from "bun:test";
import { AGENTS } from "../src/shared/agents.ts";
import { AGENT_KINDS } from "../src/shared/types.ts";
import { MODEL_PRESETS, presetBody } from "../web/src/models.ts";

describe("web MODEL_PRESETS", () => {
  test("starts with empty default option and builds presets from AGENTS", () => {
    expect(MODEL_PRESETS[0]).toEqual({ value: "", label: "" });

    const expected = AGENT_KINDS.flatMap((kind) =>
      AGENTS[kind].models.map((m) => ({
        value: `${kind}:${m.id}`,
        agent: kind,
        model: m.id,
        label: `${AGENTS[kind].label} · ${m.label}`,
      })),
    );
    expect(MODEL_PRESETS.slice(1)).toEqual(expected);
  });

  test("presetBody returns agent and model for valid presets and {} for empty or unknown", () => {
    expect(presetBody("")).toEqual({});
    expect(presetBody("unknown:model")).toEqual({});
    expect(presetBody("agy:gemini-4-neon-medium")).toEqual({
      agent: "agy",
      model: "gemini-4-neon-medium",
    });
    expect(presetBody("claude:opus")).toEqual({
      agent: "claude",
      model: "opus",
    });
  });
});
