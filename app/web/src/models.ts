import { AGENTS, AGENT_KINDS, type AgentKind } from "./types.ts";

/** Model presets offered when starting a session. An empty value keeps the daemon's configured default. */
export const MODEL_PRESETS: { value: string; agent?: AgentKind; model?: string; label: string }[] = [
  { value: "", label: "" },
  ...AGENT_KINDS.flatMap((kind) => {
    const agent = AGENTS[kind];
    return agent.models.map((model) => ({
      value: `${kind}:${model.id}`,
      agent: kind,
      model: model.id,
      label: `${agent.label} · ${model.label}`,
    }));
  }),
];

export function presetBody(value: string): { agent?: AgentKind; model?: string } {
  const preset = MODEL_PRESETS.find((p) => p.value === value);
  return preset?.agent && preset.model ? { agent: preset.agent, model: preset.model } : {};
}
