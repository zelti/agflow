// agflow settings: default agent and model per role, and models the user never wants.
// Stored in configDir()/config.json; every key is optional and falls back to the defaults below.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { configDir } from "../shared/paths.ts";
import type { AgentKind, ModelChoice, Pool, Role } from "../shared/types.ts";

z.config({ jitless: true });

const Choice = z.object({
  agent: z.enum(["agy", "claude"]),
  model: z.string().min(1),
  effort: z.string().optional(),
});
type ChoiceInput = z.infer<typeof Choice>;

const Config = z.object({
  roles: z.partialRecord(z.enum(["chat", "free", "coordinator", "planner", "worker"]), Choice).optional(),
  /** Model ids or pools that are never used, e.g. "gemini-4-carbon-medium" or "claude-code". */
  excluded: z.array(z.string()).optional(),
});
export type AgflowConfig = z.infer<typeof Config>;

/** Defaults agreed with the user (notes/diseno-panel.md, section 4). */
export const DEFAULT_ROLES: Record<Role, ChoiceInput> = {
  chat: { agent: "agy", model: "gemini-4-neon-medium" },
  free: { agent: "agy", model: "gemini-4-neon-medium" },
  coordinator: { agent: "agy", model: "gemini-4-hydrogen-medium" },
  planner: { agent: "agy", model: "claude-opus-5-5-medium" },
  worker: { agent: "agy", model: "gemini-4-hydrogen-medium" },
};

export function configPath(): string {
  return join(configDir(), "config.json");
}

export function loadConfig(path = configPath()): AgflowConfig {
  if (!existsSync(path)) return {};
  const parsed = Config.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) throw new Error(`invalid ${path}: ${parsed.error.message}`);
  return parsed.data;
}

/** The pool a model spends: Claude models inside Antigravity use Antigravity's own Claude quota. */
export function poolOf(agent: AgentKind, model: string): Pool {
  if (agent === "claude") return "claude-code";
  return model.startsWith("claude-") ? "agy:claude" : "agy:gemini";
}

/**
 * The model for a role: explicit flags win, then config.json, then the defaults.
 * Fails if the result is excluded, so an excluded model is never used by accident.
 */
export function chooseModel(
  role: Role,
  config: AgflowConfig,
  override: { agent?: AgentKind; model?: string; effort?: string } = {},
): ModelChoice {
  const base = config.roles?.[role] ?? DEFAULT_ROLES[role];
  const agent = override.agent ?? base.agent;
  // A different agent than the configured one has a different model list: do not carry the model over.
  const model = override.model ?? (agent === base.agent ? base.model : DEFAULT_MODEL[agent]);
  const effort = override.effort ?? (agent === base.agent ? base.effort : undefined);
  const pool = poolOf(agent, model);
  const excluded = new Set(config.excluded ?? []);
  if (excluded.has(model) || excluded.has(pool)) {
    throw new Error(`${model} (${pool}) is excluded in ${configPath()}; pick another with --model`);
  }
  return { agent, pool, model, ...(effort ? { effort } : {}) };
}

const DEFAULT_MODEL: Record<AgentKind, string> = {
  agy: "gemini-4-hydrogen-medium",
  claude: "sonnet",
};
