import type { AgentKind } from "./types.ts";

/** Model presets offered when starting a session. An empty value keeps the daemon's configured default. */
export const MODEL_PRESETS: { value: string; agent?: AgentKind; model?: string; label: string }[] = [
  { value: "", label: "" },
  { value: "agy:gemini-4-hydrogen-medium", agent: "agy", model: "gemini-4-hydrogen-medium", label: "Antigravity · Hydrogen" },
  { value: "agy:gemini-4-neon-medium", agent: "agy", model: "gemini-4-neon-medium", label: "Antigravity · Neon" },
  { value: "agy:claude-opus-5-5-medium", agent: "agy", model: "claude-opus-5-5-medium", label: "Antigravity · Opus" },
  { value: "claude:sonnet", agent: "claude", model: "sonnet", label: "Claude Code · Sonnet" },
  { value: "claude:opus", agent: "claude", model: "opus", label: "Claude Code · Opus" },
  { value: "claude:haiku", agent: "claude", model: "haiku", label: "Claude Code · Haiku" },
];

export function presetBody(value: string): { agent?: AgentKind; model?: string } {
  const preset = MODEL_PRESETS.find((p) => p.value === value);
  return preset?.agent && preset.model ? { agent: preset.agent, model: preset.model } : {};
}
