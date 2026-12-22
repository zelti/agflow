import { AGENTS, AGENT_KINDS, type AgentKind } from "./types.ts";
import { UNFIT_TO_BUILD } from "../../src/shared/balancer.ts";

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

/** Presets that can build a ticket: Antigravity's Claude runs its commands in a sandbox (no network), so not those. */
export const BUILD_PRESETS = MODEL_PRESETS.filter(
  (p) => p.value && p.agent && p.model && !UNFIT_TO_BUILD.includes(AGENTS[p.agent].poolOf(p.model)),
);

export function presetBody(value: string): { agent?: AgentKind; model?: string } {
  const preset = MODEL_PRESETS.find((p) => p.value === value);
  return preset?.agent && preset.model ? { agent: preset.agent, model: preset.model } : {};
}
