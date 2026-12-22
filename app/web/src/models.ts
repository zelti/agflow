import { AGENTS, AGENT_KINDS, atLevel, type AgentKind, type ModelLevel, type Pool } from "./types.ts";

export interface ModelPreset {
  value: string;
  agent?: AgentKind;
  model?: string;
  effort?: string;
  /** The quota pool it spends, e.g. "agy:gemini": the picker groups by it. */
  pool?: Pool;
  /** The model's name, e.g. "Hydrogen", and its level when it has levels. */
  name?: string;
  level?: ModelLevel;
}

/** "Hydrogen · alto": the level word comes from the panel's language, read when shown. */
export function presetShort(p: ModelPreset, word: (level: ModelLevel) => string): string {
  return p.level ? `${p.name} · ${word(p.level)}` : (p.name ?? "");
}

/** Model presets offered when starting a session: each model at each of its levels. An empty value keeps the default. */
export const MODEL_PRESETS: ModelPreset[] = [
  { value: "" },
  ...AGENT_KINDS.flatMap((kind) => {
    const agent = AGENTS[kind];
    return agent.models.flatMap((option): ModelPreset[] => {
      const levels = option.levels ?? [];
      const plain = { agent: kind, model: option.id, pool: agent.poolOf(option.id) };
      if (!levels.length) return [{ ...plain, value: `${kind}:${option.id}`, name: option.label }];
      return levels.map((level) => {
        const { model, effort } = atLevel(option, level);
        return { ...plain, model, ...(effort ? { effort } : {}), value: `${kind}:${model}${effort ? `:${effort}` : ""}`, name: option.label, level };
      });
    });
  }),
];

/** The presets grouped by the quota pool they spend, for <optgroup>s. */
export const MODEL_GROUPS: { pool: Pool; presets: ModelPreset[] }[] = [];
for (const preset of MODEL_PRESETS) {
  if (!preset.pool) continue;
  const group = MODEL_GROUPS.find((g) => g.pool === preset.pool) ?? MODEL_GROUPS[MODEL_GROUPS.push({ pool: preset.pool, presets: [] }) - 1]!;
  group.presets.push(preset);
}

/** "agy:claude", "claude-opus-5-5-high" → its preset value, to show a saved choice in a picker. */
export function presetValue(agent: string | undefined, model: string | undefined, effort?: string): string {
  if (!agent || !model) return "";
  const exact = MODEL_PRESETS.find((p) => p.agent === agent && p.model === model && (p.effort ?? "") === (effort ?? ""));
  return exact?.value ?? MODEL_PRESETS.find((p) => p.agent === agent && p.model === model)?.value ?? "";
}

export function presetBody(value: string): { agent?: AgentKind; model?: string; effort?: string } {
  const preset = MODEL_PRESETS.find((p) => p.value === value);
  return preset?.agent && preset.model ? { agent: preset.agent, model: preset.model, ...(preset.effort ? { effort: preset.effort } : {}) } : {};
}
